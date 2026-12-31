// push-appointment-alerts — avisos no celular da profissional (Web Push). Roda a cada minuto pelo pg_cron
// (segredo do Vault em x-cron-secret) e faz três coisas:
//   1) Aviso antes de cada atendimento (0048): push_claim_due_alerts reserva e devolve o que chegou na hora.
//   1b) Lembrete dos compromissos da agenda — bloqueios de horário com lembrete (0056):
//      push_claim_due_block_reminders. Um erro aqui (ou a 0056 ainda não aplicada) não derruba o aviso de atendimento.
//   1c) Aviso de WhatsApp desconectado/inativo para dono e admin (0058): push_claim_whatsapp_alerts. Um erro aqui
//      (ou a 0058 ainda não aplicada) também não derruba os outros avisos.
//   1d) Push das notificações do link (0068): marcação direta, pedido aguardando aprovação e remarcação
//      (company_notifications) reservados por push_claim_link_notifications; toque abre /notificacoes.
//      Um erro aqui (ou a 0068 ainda não aplicada) também não derruba os outros avisos.
//   2) Aviso semanal de clientes sumidas (0049): às segundas, push_claim_weekly_overdue devolve quem deve
//      receber; a função conta as sumidas da empresa (mesma regra de lib/hive/relationship.ts) e envia se
//      houver pelo menos uma. Aparelho que o serviço de push recusa (404/410) é removido.
// Segredos: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e, se quiser, VAPID_SUBJECT. Publicar SEM JWT (acesso pelo
// segredo do cron). Teste manual do aviso de sumidas: corpo {"forceOverdueMember":"<id do membro>"}.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
// A Apple exige um contato válido (mailto: ou https:) no token VAPID.
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "https://socia-beauty.lovable.app";
const TIME_ZONE = "America/Sao_Paulo";
const PAGE = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ fn: "push-appointment-alerts", ...o }));

type Sub = { id: string; endpoint: string; p256dh: string; auth_key: string };
type Alert = {
  alert_appointment_id: string; alert_start: string; alert_minutes: number;
  client_name: string; service_name: string; subs: Sub[] | null;
};
type BlockAlert = {
  alert_block_id: string; alert_remind_at: string; alert_start: string; alert_end: string;
  alert_all_day: boolean; alert_reason: string | null; alert_before: number; subs: Sub[] | null;
};
type WaAlert = {
  out_company_id: string; out_company_name: string; out_kind: "down" | "recovered";
  out_reason: "stale" | "error" | "logged_out"; out_down_minutes: number; subs: Sub[] | null;
};
type Recipient = { out_member_id: string; out_company_id: string; subs: Sub[] | null };
type LinkAlert = {
  out_notification_id: string; out_company_id: string;
  out_kind: "marcacao_link" | "pedido_aprovacao" | "remarcacao_link";
  out_title: string; out_body: string; subs: Sub[] | null;
};
type Payload = { title: string; body: string; url: string; tag: string };

// --- IGUAL a minutesLabel de lib/hive/push-alerts.ts (o teste compara os dois) ---------------
export function minutesLabel(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
// ----------------------------------------------------------------------------------------------

// --- IGUAL a overdueNotification de lib/hive/push-alerts.ts (o teste compara os dois) -----------
/** A sumida mais urgente, para o aviso semanal trazer a sugestão pronta. */
export type OverdueUrgent = {
  name: string;
  daysOverdue: number;
  slotLabel: string | null; // "qui, 18/12 às 14h", ou null sem buraco livre
};

/** Aviso semanal de clientes sumidas: quantas são e o que fazer. Sem a
 *  sumida mais urgente, o texto é o de antes (só a contagem). Com ela, o
 *  aviso traz a sugestão pronta: quem chamar e qual horário oferecer. */
export function overdueNotification(count: number, urgent?: OverdueUrgent | null) {
  const one = count === 1;
  const title = one ? "1 cliente sumida" : `${count} clientes sumidas`;
  if (urgent) {
    const first = urgent.name.trim().split(/\s+/)[0] || "Ela";
    const body = urgent.slotLabel
      ? `${first} está há ${urgent.daysOverdue} dias sem voltar — sugira ${urgent.slotLabel}.`
      : `${first} está há ${urgent.daysOverdue} dias sem voltar. Veja a sugestão na lista de sumidas.`;
    return { title, body, url: "/clientes?segmento=sumidas", tag: "overdue-clients" };
  }
  return {
    title,
    body: one
      ? "Dê uma olhada na lista e entre em contato com ela."
      : "Dê uma olhada na lista e entre em contato com elas.",
    url: "/clientes?segmento=sumidas",
    tag: "overdue-clients",
  };
}
// -------------------------------------------------------------------------------------------------

// --- IGUAIS a timeToMinutes / minutesToTime / resolveBusinessWindows de lib/hive/schedule.ts,
// --- busyInside / freeGaps / firstFreeGap de lib/hive/gaps.ts e urgencyDays / slotLabel de
// --- lib/hive/reactivation.ts (o teste compara) ---
export type GapWindow = { start: number; end: number };
export type HourRow = {
  weekday: number;
  professional_member_id: string | null;
  start_time: string;
  end_time: string;
};

export function timeToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export function minutesToTime(min: number): string {
  const h = Math.floor(min / 60).toString().padStart(2, "0");
  const m = (min % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

export function resolveBusinessWindows(rows: HourRow[], weekday: number, professionalId: string | null): GapWindow[] {
  const dayRows = rows.filter((r) => r.weekday === weekday);
  const own = professionalId !== null ? dayRows.filter((r) => r.professional_member_id === professionalId) : [];
  const use = own.length > 0 ? own : dayRows.filter((r) => r.professional_member_id === null);
  return use
    .map((r) => ({ start: timeToMinutes(r.start_time.slice(0, 5)), end: timeToMinutes(r.end_time.slice(0, 5)) }))
    .filter((w) => w.end > w.start)
    .sort((a, b) => a.start - b.start);
}

export function busyInside(w: GapWindow, occupied: GapWindow[]): GapWindow[] {
  const clipped = occupied
    .map((o) => ({ start: Math.max(o.start, w.start), end: Math.min(o.end, w.end) }))
    .filter((o) => o.end > o.start)
    .sort((a, b) => a.start - b.start);
  const merged: GapWindow[] = [];
  for (const o of clipped) {
    const last = merged[merged.length - 1];
    if (last && o.start <= last.end) last.end = Math.max(last.end, o.end);
    else merged.push({ ...o });
  }
  return merged;
}

export function freeGaps(windows: GapWindow[], appointments: GapWindow[], blocks: GapWindow[] = [], minGapMinutes = 60): GapWindow[] {
  const occupied = [...appointments, ...blocks];
  const out: GapWindow[] = [];
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const busy = busyInside(w, occupied);
    let cursor = w.start;
    const segments: GapWindow[] = [];
    for (const b of busy) {
      if (b.start > cursor) segments.push({ start: cursor, end: b.start });
      cursor = Math.max(cursor, b.end);
    }
    if (w.end > cursor) segments.push({ start: cursor, end: w.end });
    for (const seg of segments) {
      if (seg.end - seg.start < minGapMinutes) continue;
      const hasBefore = appointments.some((a) => a.end <= seg.start);
      const hasAfter = appointments.some((a) => a.start >= seg.end);
      if (hasBefore && hasAfter) out.push(seg);
    }
  }
  return out;
}

export function firstFreeGap(windows: GapWindow[], appointments: GapWindow[], blocks: GapWindow[] = [], minGapMinutes = 60): { start: number } | null {
  const first = freeGaps(windows, appointments, blocks, minGapMinutes)[0];
  return first ? { start: first.start } : null;
}

/** Dias além do retorno esperado (mesma conta de urgencyDays em reactivation.ts).
 *  Null sem histórico suficiente (< 2 visitas). */
export function clientUrgency(visitDates: string[], nowMs: number): number | null {
  const t = visitDates.map((d) => new Date(d).getTime()).sort((a, b) => a - b);
  if (t.length < 2) return null;
  const DAY = 86400000;
  const daysSince = Math.floor((nowMs - t[t.length - 1]) / DAY);
  let sum = 0;
  for (let i = 1; i < t.length; i++) sum += (t[i] - t[i - 1]) / DAY;
  const avg = Math.round(sum / (t.length - 1));
  return daysSince - avg;
}

/** Rótulo do horário sugerido (mesma conta de slotLabel em reactivation.ts). */
export function reactivationSlotLabel(dateStr: string, time: string): string {
  const d = new Date(`${dateStr}T12:00:00-03:00`);
  const wd = new Intl.DateTimeFormat("pt-BR", { timeZone: TIME_ZONE, weekday: "short" }).format(d).replace(".", "");
  const dm = new Intl.DateTimeFormat("pt-BR", { timeZone: TIME_ZONE, day: "2-digit", month: "2-digit" }).format(d);
  const [h, m] = time.split(":").map(Number);
  const hh = Number.isFinite(h) ? (m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`) : time;
  return `${wd}, ${dm} às ${hh}`;
}
// -------------------------------------------------------------------------------------------------

// --- IGUAL à regra "sumida" de computeClientRelationship (lib/hive/relationship.ts; o teste compara) ---
// Com 2+ visitas: passou de 1,5x o intervalo médio dela. Com 0 ou 1 visita: mais de 60 dias. Sem visita: não.
export function isOverdueClient(visitDates: string[], nowMs: number): boolean {
  const t = visitDates.map((d) => new Date(d).getTime()).sort((a, b) => a - b);
  if (t.length === 0) return false;
  const DAY = 86400000;
  const daysSince = Math.floor((nowMs - t[t.length - 1]) / DAY);
  if (t.length < 2) return daysSince > 60;
  let sum = 0;
  for (let i = 1; i < t.length; i++) sum += (t[i] - t[i - 1]) / DAY;
  const avg = Math.round(sum / (t.length - 1));
  return daysSince > avg * 1.5;
}
// -------------------------------------------------------------------------------------------------------

const clock = new Intl.DateTimeFormat("pt-BR", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false });

// --- Texto do lembrete de compromisso (0056). O teste tests/push-block-reminders.test.cjs executa ESTE trecho. ---
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const dayMonthFmt = new Intl.DateTimeFormat("pt-BR", { timeZone: TIME_ZONE, day: "2-digit", month: "2-digit" });

/** "Daqui a 30 min: Almoço" / "Agora: Reunião" / "Amanhã: Folga" / "Hoje: Folga", e quando é no corpo. */
export function blockReminderNotification(r: {
  id: string; start: string; end: string; allDay: boolean; reason: string | null; before: number;
}) {
  const cleaned = (r.reason ?? "").replace(/\s+/g, " ").trim();
  const label = cleaned ? (cleaned.length > 80 ? `${cleaned.slice(0, 79)}…` : cleaned) : r.allDay ? "Dia bloqueado" : "Horário bloqueado";
  const startMs = Date.parse(r.start);
  const endMs = Date.parse(r.end);
  const startDay = dayKeyFmt.format(new Date(startMs));
  let when: string;
  if (r.allDay) {
    const lastDay = dayKeyFmt.format(new Date(endMs - 1));
    when = lastDay === startDay ? "Dia todo" : `Dia todo · até ${dayMonthFmt.format(new Date(endMs - 1))}`;
  } else {
    when = `${clock.format(new Date(startMs))}–${clock.format(new Date(endMs))}`;
  }
  let lead: string;
  if (r.before < 0 || (r.allDay && r.before === 0)) lead = "Hoje";
  else if (r.before === 0) lead = "Agora";
  else if (r.before === 1440 || (r.allDay && r.before < 1440)) lead = "Amanhã";
  else lead = `Daqui a ${minutesLabel(r.before)}`;
  return { title: `${lead}: ${label}`, body: when, url: `/agenda?data=${startDay}`, tag: `block-${r.id}` };
}
// ---------------------------------------------------------------------------------------------------------------

// --- Texto do aviso de WhatsApp desconectado/inativo (0058). O teste tests/push-whatsapp-alerts.test.cjs executa ESTE trecho. ---
export function whatsappAlertNotification(a: { kind: "down" | "recovered"; reason: "stale" | "error" | "logged_out"; company: string; minutes: number; companyId: string }) {
  const company = (a.company ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || "Sua empresa";
  const base = { url: "/mais/configuracoes", tag: `whatsapp-${a.companyId}` };
  if (a.kind === "recovered") return { ...base, title: "WhatsApp reconectado", body: `${company}: voltou a funcionar.` };
  if (a.reason === "logged_out") return { ...base, title: "WhatsApp desconectado", body: `${company}: o aparelho foi removido do celular. Toque para ler o QR de novo.` };
  if (a.reason === "error") return { ...base, title: "WhatsApp com erro", body: `${company}: a conexão não voltou sozinha. Toque para reconectar.` };
  return { ...base, title: "WhatsApp inativo", body: `${company}: sem sinal do servidor há ${minutesLabel(Math.max(1, a.minutes))}. As mensagens automáticas podem não sair.` };
}
// ---------------------------------------------------------------------------------------------------------------------------

// --- Texto do push das notificações do link (0068). O teste tests/push-link-notifications.test.cjs executa ESTE trecho. ---
/** Mesmo título/corpo do sino (company_notifications); toque abre a tela de notificações. */
export function linkNotificationPayload(n: { id: string; title: string; body: string }) {
  const title = (n.title ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || "Nova notificação";
  const body = (n.body ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return { title, body, url: "/notificacoes", tag: `link-notification-${n.id}` };
}
// ---------------------------------------------------------------------------------------------------------------------------

/** Texto do aviso antes do atendimento: "Daqui a 30 min: Ana" / "Gel nas mãos às 14:30". */
export function buildPayload(a: Alert): Payload {
  return {
    title: `Daqui a ${minutesLabel(a.alert_minutes)}: ${a.client_name}`,
    body: `${a.service_name} às ${clock.format(new Date(a.alert_start))}`,
    url: "/agenda",
    tag: `appt-${a.alert_appointment_id}`,
  };
}

// Lê todas as linhas de uma consulta paginada (o PostgREST devolve no máximo 1000 por vez).
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    all.push(...(data ?? []));
    if (!data || data.length < PAGE) return all;
  }
}

type OverdueSummary = {
  count: number;
  urgent: { name: string; daysOverdue: number; slot: { dateStr: string; time: string } | null } | null;
};

/** Quantas clientes ATIVAS da empresa estão sumidas + a mais urgente com o
 *  primeiro buraco livre dos próximos 7 dias (mesma lista da aba "Sumidas"
 *  em Clientes; mesma regra de lib/hive/relationship.ts: sem visita, não
 *  conta; com 1 visita, 60 dias; com 2+, além do ritmo dela; e quem já tem
 *  atendimento marcado — hoje em diante, agendado/confirmado — não é
 *  sumida). A mais urgente é a que mais passou do ritmo; sem histórico
 *  suficiente (< 2 visitas), não há sugestão — só a contagem. */
async function overdueSummary(companyId: string): Promise<OverdueSummary> {
  const nowMs = Date.now();
  const clients = await fetchAll<{ id: string; name: string }>((a, b) =>
    admin.from("clients").select("id, name").eq("company_id", companyId).is("archived_at", null).order("id").range(a, b));
  const active = new Map(clients.map((c) => [c.id, c.name]));
  const visits = await fetchAll<{ client_id: string; scheduled_start: string }>((a, b) =>
    admin.from("appointments").select("client_id, scheduled_start").eq("company_id", companyId).eq("status", "concluido").order("id").range(a, b));
  const todayStr = dayKeyFmt.format(new Date(nowMs));
  const futureFrom = new Date(`${todayStr}T00:00:00-03:00`).toISOString();
  const future = await fetchAll<{ client_id: string }>((a, b) =>
    admin.from("appointments").select("client_id").eq("company_id", companyId)
      .in("status", ["agendado", "confirmado"]).gte("scheduled_start", futureFrom).order("id").range(a, b));
  const futureBooked = new Set(future.map((a) => a.client_id));
  const byClient = new Map<string, string[]>();
  for (const v of visits) {
    if (!active.has(v.client_id)) continue;
    const list = byClient.get(v.client_id);
    if (list) list.push(v.scheduled_start);
    else byClient.set(v.client_id, [v.scheduled_start]);
  }
  let count = 0;
  let urgent: { name: string; urgency: number; daysSince: number } | null = null;
  for (const [clientId, dates] of byClient) {
    if (futureBooked.has(clientId)) continue;
    if (!isOverdueClient(dates, nowMs)) continue;
    count++;
    const u = clientUrgency(dates, nowMs);
    if (u === null) continue;
    const daysSince = Math.floor((nowMs - Math.max(...dates.map((d) => new Date(d).getTime()))) / 86400000);
    if (!urgent || u > urgent.urgency) urgent = { name: active.get(clientId)!, urgency: u, daysSince };
  }
  if (!urgent) return { count, urgent: null };
  const slot = await firstFreeSlotThisWeek(companyId, nowMs);
  return { count, urgent: { name: urgent.name, daysOverdue: urgent.daysSince, slot } };
}

/** Primeiro buraco livre (>= 60 min, entre dois atendimentos do dia) nos
 *  próximos 7 dias, ou null. Mesma
 *  conta de lib/hive/gaps.ts (loadWeekGaps): janela de funcionamento,
 *  compromissos e bloqueios; hoje só conta o que ainda dá pra agendar. */
async function firstFreeSlotThisWeek(
  companyId: string,
  nowMs: number
): Promise<{ dateStr: string; time: string } | null> {
  const todayStr = dayKeyFmt.format(new Date(nowMs));
  const nowMinutes = (() => {
    const s = new Date(nowMs).toLocaleTimeString("en-GB", { timeZone: TIME_ZONE, hour12: false });
    const [h, m] = s.split(":").map(Number);
    return h * 60 + m;
  })();
  const todayNoon = new Date(`${todayStr}T12:00:00-03:00`);
  const from = new Date(todayNoon.getTime() - 12 * 3600000);
  const to = new Date(from.getTime() + 7 * 86400000);
  const [hours, appts, blocks] = await Promise.all([
    fetchAll<HourRow>((a, b) =>
      admin.from("business_hours").select("weekday, professional_member_id, start_time, end_time").eq("company_id", companyId).range(a, b)),
    fetchAll<{ scheduled_start: string; scheduled_end: string }>((a, b) =>
      admin.from("appointments").select("scheduled_start, scheduled_end").eq("company_id", companyId)
        .gte("scheduled_start", from.toISOString())
        .lt("scheduled_start", to.toISOString())
        .not("status", "in", "(cancelado,nao_compareceu)").order("id").range(a, b)),
    fetchAll<{ start_at: string; end_at: string }>((a, b) =>
      admin.from("blocked_times").select("start_at, end_at").eq("company_id", companyId)
        .lt("start_at", to.toISOString())
        .gt("end_at", from.toISOString()).order("id").range(a, b)),
  ]);
  for (let off = 0; off < 7; off++) {
    const day = new Date(Date.UTC(todayNoon.getUTCFullYear(), todayNoon.getUTCMonth(), todayNoon.getUTCDate() + off, 12));
    const dateStr = dayKeyFmt.format(day);
    const weekday = day.getUTCDay();
    let windows = resolveBusinessWindows(hours, weekday, null);
    if (off === 0) {
      windows = windows
        .map((w) => ({ start: Math.max(w.start, nowMinutes), end: w.end }))
        .filter((w) => w.end > w.start);
    }
    if (!windows.length) continue;
    const dayAppts: GapWindow[] = [];
    const dayBlocks: GapWindow[] = [];
    for (const a of appts) {
      if (dayKeyFmt.format(new Date(a.scheduled_start)) !== dateStr) continue;
      const s = timeToMinutes(new Date(a.scheduled_start).toLocaleTimeString("en-GB", { timeZone: TIME_ZONE, hour12: false }).slice(0, 5));
      const e = timeToMinutes(new Date(a.scheduled_end).toLocaleTimeString("en-GB", { timeZone: TIME_ZONE, hour12: false }).slice(0, 5));
      if (e > s) dayAppts.push({ start: s, end: e });
    }
    for (const b of blocks) {
      const bs = new Date(b.start_at);
      const be = new Date(b.end_at);
      const s =
        dayKeyFmt.format(bs) < dateStr
          ? 0
          : timeToMinutes(bs.toLocaleTimeString("en-GB", { timeZone: TIME_ZONE, hour12: false }).slice(0, 5));
      const e =
        dayKeyFmt.format(be) > dateStr
          ? 24 * 60
          : timeToMinutes(be.toLocaleTimeString("en-GB", { timeZone: TIME_ZONE, hour12: false }).slice(0, 5));
      if (e > s) dayBlocks.push({ start: s, end: e });
    }
    const gap = firstFreeGap(windows, dayAppts, dayBlocks, 60);
    if (gap) return { dateStr, time: minutesToTime(gap.start) };
  }
  return null;
}

type Stats = { sent: number; failed: number; dropped: number };

async function pushTo(subs: Sub[], payload: Payload, ttl: number, stats: Stats, dead: string[], ctx: Record<string, unknown>) {
  const body = JSON.stringify(payload);
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } }, body, { TTL: ttl, urgency: "high" });
      stats.sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { dead.push(s.id); stats.dropped++; }
      else { stats.failed++; log({ ...ctx, subscriptionId: s.id, status: code ?? null }); }
    }
  }));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Método não permitido.", { status: 405 });
  const { data: okSecret } = await admin.rpc("push_cron_secret_ok", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (okSecret !== true) return new Response("Não autorizado.", { status: 401 });
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
    log({ error: "VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY ausentes" });
    return new Response(JSON.stringify({ error: "chaves VAPID ausentes" }), { status: 500 });
  }
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

  const input = await req.json().catch(() => ({})) as { forceOverdueMember?: unknown };
  const force = typeof input.forceOverdueMember === "string" && UUID.test(input.forceOverdueMember) ? input.forceOverdueMember : null;

  const dead: string[] = [];

  // 1) Aviso antes do atendimento
  const { data, error } = await admin.rpc("push_claim_due_alerts");
  if (error) {
    log({ error: error.message });
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }
  const alerts = (data as Alert[]) ?? [];
  const appt = { alerts: alerts.length, sent: 0, failed: 0, dropped: 0 };
  for (const a of alerts) {
    // O aviso perde a validade quando o atendimento começa.
    const ttl = Math.max(60, Math.floor((Date.parse(a.alert_start) - Date.now()) / 1000));
    await pushTo(a.subs ?? [], buildPayload(a), ttl, appt, dead, { appointmentId: a.alert_appointment_id });
  }

  // 1b) Lembrete dos compromissos da agenda (0056). Um erro aqui não derruba o aviso de atendimento;
  //     "função não existe" (PGRST202) = a 0056 ainda não foi aplicada: segue sem lembrete e sem ruído no log.
  const blocks = { reminders: 0, sent: 0, failed: 0, dropped: 0, missing: false, error: false };
  try {
    const { data: bd, error: e3 } = await admin.rpc("push_claim_due_block_reminders");
    if (e3) {
      if (e3.code === "PGRST202") blocks.missing = true;
      else throw new Error(e3.message);
    } else {
      const due = (bd as BlockAlert[]) ?? [];
      blocks.reminders = due.length;
      for (const b of due) {
        const payload = blockReminderNotification({
          id: b.alert_block_id, start: b.alert_start, end: b.alert_end, allDay: b.alert_all_day, reason: b.alert_reason, before: b.alert_before,
        });
        // O lembrete vale até o compromisso terminar (no máximo 24 h).
        const ttl = Math.max(300, Math.min(86400, Math.floor((Date.parse(b.alert_end) - Date.now()) / 1000)));
        await pushTo(b.subs ?? [], payload, ttl, blocks, dead, { blockId: b.alert_block_id, kind: "block" });
      }
    }
  } catch (e) {
    blocks.error = true;
    log({ kind: "block", error: (e as Error).message });
  }

  // 1c) WhatsApp desconectado/inativo (0058). Erro aqui não derruba os outros avisos; PGRST202 = 0058 ainda não aplicada.
  const wa = { companies: 0, sent: 0, failed: 0, dropped: 0, missing: false, error: false };
  try {
    const { data: wd, error: e4 } = await admin.rpc("push_claim_whatsapp_alerts");
    if (e4) {
      if (e4.code === "PGRST202") wa.missing = true;
      else throw new Error(e4.message);
    } else {
      const items = (wd as WaAlert[]) ?? [];
      wa.companies = items.length;
      for (const w of items) {
        const payload = whatsappAlertNotification({
          kind: w.out_kind, reason: w.out_reason, company: w.out_company_name, minutes: w.out_down_minutes, companyId: w.out_company_id,
        });
        await pushTo(w.subs ?? [], payload, w.out_kind === "recovered" ? 3600 : 6 * 3600, wa, dead, { companyId: w.out_company_id, kind: `whatsapp-${w.out_kind}`, reason: w.out_reason });
      }
    }
  } catch (e) {
    wa.error = true;
    log({ kind: "whatsapp", error: (e as Error).message });
  }

  // 1d) Push das notificações do link (0068): marcação direta, pedido aguardando aprovação e remarcação.
  //     Erro aqui não derruba os outros avisos; PGRST202 = 0068 ainda não aplicada.
  const link = { notifications: 0, sent: 0, failed: 0, dropped: 0, missing: false, error: false };
  try {
    const { data: ld, error: e5 } = await admin.rpc("push_claim_link_notifications");
    if (e5) {
      if (e5.code === "PGRST202") link.missing = true;
      else throw new Error(e5.message);
    } else {
      const items = (ld as LinkAlert[]) ?? [];
      link.notifications = items.length;
      for (const n of items) {
        const payload = linkNotificationPayload({ id: n.out_notification_id, title: n.out_title, body: n.out_body });
        await pushTo(n.subs ?? [], payload, 12 * 3600, link, dead, { notificationId: n.out_notification_id, kind: n.out_kind });
      }
    }
  } catch (e) {
    link.error = true;
    log({ kind: "link-notification", error: (e as Error).message });
  }

  // 2) Aviso semanal de clientes sumidas (um erro aqui não derruba o aviso de atendimento)
  const overdue = { members: 0, sent: 0, failed: 0, dropped: 0, none: 0, error: false };
  try {
    const { data: recips, error: e2 } = await admin.rpc("push_claim_weekly_overdue", { p_force_member: force });
    if (e2) throw new Error(e2.message);
    const list = (recips as Recipient[]) ?? [];
    overdue.members = list.length;
    const summaries = new Map<string, OverdueSummary>();
    for (const r of list) {
      if (!summaries.has(r.out_company_id)) summaries.set(r.out_company_id, await overdueSummary(r.out_company_id));
      const s = summaries.get(r.out_company_id)!;
      if (s.count === 0) { overdue.none++; continue; }
      const urgent: OverdueUrgent | null = s.urgent
        ? {
            name: s.urgent.name,
            daysOverdue: s.urgent.daysOverdue,
            slotLabel: s.urgent.slot ? reactivationSlotLabel(s.urgent.slot.dateStr, s.urgent.slot.time) : null,
          }
        : null;
      await pushTo(r.subs ?? [], overdueNotification(s.count, urgent), 12 * 3600, overdue, dead, { memberId: r.out_member_id, kind: "overdue" });
    }
  } catch (e) {
    overdue.error = true;
    log({ kind: "overdue", error: (e as Error).message });
  }

  if (dead.length) await admin.rpc("push_drop_subscriptions", { p_ids: dead });
  if (appt.alerts || overdue.members || blocks.reminders || wa.companies || link.notifications) log({ ...appt, blocks, whatsapp: wa, link, overdue });
  return new Response(JSON.stringify({ ...appt, blocks, whatsapp: wa, link, overdue }), { status: 200, headers: { "Content-Type": "application/json" } });
});
