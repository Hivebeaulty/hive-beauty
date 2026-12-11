import type { SupabaseClient } from "@supabase/supabase-js";
import { startOfWeek, addDays as addDaysFns, startOfMonth, format } from "date-fns";

export type Professional = { id: string; name: string; role: string };

// Lê company_members (visível a toda a equipe) + os nomes via RPC
// security-definer (ver migration 0005 — profiles não é aberta à equipe).
export async function getActiveProfessionals(
  supabase: SupabaseClient,
  companyId: string
): Promise<Professional[]> {
  const [{ data: members }, { data: names }] = await Promise.all([
    supabase.from("company_members").select("id, role, active").eq("company_id", companyId).eq("active", true),
    supabase.rpc("get_company_member_names", { p_company_id: companyId }),
  ]);

  const nameById = new Map<string, string>(
    ((names as { member_id: string; full_name: string }[]) ?? []).map((n) => [n.member_id, n.full_name])
  );

  return ((members as { id: string; role: string }[]) ?? [])
    .map((m) => ({ id: m.id, role: m.role, name: nameById.get(m.id) ?? "Profissional" }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

// ---------------------------------------------------------------------------
// Horários disponíveis — só um AVISO ANTECIPADO pra usuária. A autoridade
// final continua sendo a exclusion constraint no banco (no_overlap_per_professional);
// se duas pessoas tentarem o mesmo horário ao mesmo tempo, o banco decide.
// ---------------------------------------------------------------------------
const SLOT_STEP_MINUTES = 15;

function timeToMinutes(t: string) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}
export { timeToMinutes };
export function minutesToTime(min: number) {
  const h = Math.floor(min / 60)
    .toString()
    .padStart(2, "0");
  const m = (min % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

/** Arredonda minutos para o passo da grade (15 min), para o "clicar para criar". */
export function roundToQuarterHour(minutes: number) {
  return Math.round(minutes / 15) * 15;
}

// A causa mais provável de "nenhum horário aparece" não é um bug na conta
// de horários — é a empresa não ter nenhuma linha em business_hours ainda
// (não existe, hoje, nenhuma tela que grave essa tabela). Esse helper deixa
// a UI dizer a verdade ("empresa sem horário configurado") em vez de
// confundir com "esse dia está lotado".
export async function hasAnyBusinessHours(supabase: SupabaseClient, companyId: string): Promise<boolean> {
  const { count } = await supabase
    .from("business_hours")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId);
  return (count ?? 0) > 0;
}

export type SlotInfo = { time: string; occupied: boolean };

type SlotParams = {
  supabase: SupabaseClient;
  companyId: string;
  professionalId: string;
  dateStr: string; // yyyy-MM-dd
  durationMinutes: number;
  excludeAppointmentId?: string;
};

/**
 * Grade completa de horários do dia, dentro do expediente. `occupied` = já existe atendimento da
 * profissional nesse horário (com a opção "mais de uma cliente no mesmo horário" ligada, a tela deixa
 * escolher esses horários depois de perguntar). Bloqueios de agenda (blocked_times) nunca entram.
 */
export async function getSlotGrid(params: SlotParams): Promise<SlotInfo[]> {
  const { supabase, companyId, professionalId, dateStr, durationMinutes, excludeAppointmentId } = params;
  const weekday = new Date(`${dateStr}T00:00:00`).getDay();
  const dayStart = new Date(`${dateStr}T00:00:00`);
  const dayEnd = new Date(`${dateStr}T23:59:59`);

  const [{ data: hours }, { data: blocks }, { data: appts }] = await Promise.all([
    supabase
      .from("business_hours")
      .select("professional_member_id, start_time, end_time")
      .eq("company_id", companyId)
      .eq("weekday", weekday)
      .or(`professional_member_id.eq.${professionalId},professional_member_id.is.null`),
    supabase
      .from("blocked_times")
      .select("start_at, end_at, professional_member_id")
      .eq("company_id", companyId)
      .lt("start_at", dayEnd.toISOString())
      .gt("end_at", dayStart.toISOString())
      .or(`professional_member_id.eq.${professionalId},professional_member_id.is.null`),
    supabase
      .from("appointments")
      .select("id, scheduled_start, scheduled_end, status")
      .eq("company_id", companyId)
      .eq("professional_member_id", professionalId)
      .gte("scheduled_start", dayStart.toISOString())
      .lt("scheduled_start", dayEnd.toISOString())
      .not("status", "in", "(cancelado,nao_compareceu)"),
  ]);

  type HourRow = { professional_member_id: string | null; start_time: string; end_time: string };
  const hourRows = (hours as HourRow[]) ?? [];
  // Override da profissional tem prioridade sobre o horário padrão da empresa.
  const ownRows = hourRows.filter((h) => h.professional_member_id === professionalId);
  const windows = (ownRows.length > 0 ? ownRows : hourRows.filter((h) => h.professional_member_id === null)).map(
    (h) => ({ start: timeToMinutes(h.start_time.slice(0, 5)), end: timeToMinutes(h.end_time.slice(0, 5)) })
  );
  if (windows.length === 0) return [];

  const blockedRanges = ((blocks as { start_at: string; end_at: string }[]) ?? []).map((b) => ({
    start: new Date(b.start_at),
    end: new Date(b.end_at),
  }));
  const apptRanges = ((appts as { id: string; scheduled_start: string; scheduled_end: string }[]) ?? [])
    .filter((a) => a.id !== excludeAppointmentId)
    .map((a) => ({ start: new Date(a.scheduled_start), end: new Date(a.scheduled_end) }));

  const slots: SlotInfo[] = [];
  const now = new Date();
  const isToday = dateStr === format(now, "yyyy-MM-dd");

  for (const w of windows) {
    for (let start = w.start; start + durationMinutes <= w.end; start += SLOT_STEP_MINUTES) {
      const slotStart = new Date(`${dateStr}T${minutesToTime(start)}:00`);
      const slotEnd = new Date(slotStart.getTime() + durationMinutes * 60000);
      if (isToday && slotStart < now) continue;
      const blocked = blockedRanges.some((b) => slotStart < b.end && slotEnd > b.start);
      if (blocked) continue;
      const occupied = apptRanges.some((b) => slotStart < b.end && slotEnd > b.start);
      slots.push({ time: minutesToTime(start), occupied });
    }
  }
  return slots;
}

/** Só os horários LIVRES — o comportamento de sempre (aviso antecipado; o banco decide). */
export async function getAvailableSlots(params: SlotParams): Promise<string[]> {
  const grid = await getSlotGrid(params);
  return grid.filter((s) => !s.occupied).map((s) => s.time);
}

// ---------------------------------------------------------------------------
// Horário de funcionamento — o que a grade semanal mostra como fechado (A2).
// Mesma regra de prioridade do getSlotGrid: o horário próprio da profissional
// vale para ela; sem ele, vale o horário padrão da empresa.
// ---------------------------------------------------------------------------
export type BusinessHourRow = {
  weekday: number; // 0 = domingo ... 6 = sábado
  professional_member_id: string | null;
  start_time: string;
  end_time: string;
};
export type BusinessWindow = { start: number; end: number }; // minutos desde meia-noite

/** Janelas de funcionamento de um dia da semana, já resolvidas (override aplicado). */
export function resolveBusinessWindows(
  rows: BusinessHourRow[],
  weekday: number,
  professionalId: string | null
): BusinessWindow[] {
  const dayRows = rows.filter((r) => r.weekday === weekday);
  const own = professionalId !== null ? dayRows.filter((r) => r.professional_member_id === professionalId) : [];
  const use = own.length > 0 ? own : dayRows.filter((r) => r.professional_member_id === null);
  return use
    .map((r) => ({ start: timeToMinutes(r.start_time.slice(0, 5)), end: timeToMinutes(r.end_time.slice(0, 5)) }))
    .filter((w) => w.end > w.start)
    .sort((a, b) => a.start - b.start);
}

/** Trechos FECHADOS dentro da faixa exibida: o complemento das janelas de funcionamento. */
export function closedIntervals(windows: BusinessWindow[], rangeStart: number, rangeEnd: number): BusinessWindow[] {
  const out: BusinessWindow[] = [];
  let cursor = rangeStart;
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const s = Math.max(w.start, rangeStart);
    const e = Math.min(w.end, rangeEnd);
    if (e <= s) continue;
    if (s > cursor) out.push({ start: cursor, end: s });
    cursor = Math.max(cursor, e);
  }
  if (cursor < rangeEnd) out.push({ start: cursor, end: rangeEnd });
  return out;
}

/** Um minuto está dentro do funcionamento? (para o "clicar para criar" ignorar o fechado). */
export function isOpenAt(windows: BusinessWindow[], minutes: number): boolean {
  return windows.some((w) => minutes >= w.start && minutes < w.end);
}

/**
 * Horários livres para o agendamento online (Onda 1) — geometria pura, sem I/O.
 * A página pública recebe as janelas de funcionamento e os intervalos ocupados
 * (bloqueios + atendimentos) do dia via get_public_day e calcula aqui.
 * Um horário de início vale quando o serviço INTEIRO cabe numa janela e não
 * cruza nenhum intervalo ocupado. Passo de 15 min, igual à grade interna.
 */
export function computeFreeSlots(
  windows: BusinessWindow[],
  occupied: BusinessWindow[],
  durationMinutes: number
): string[] {
  const out: string[] = [];
  if (durationMinutes <= 0) return out;
  const busy = [...occupied].sort((a, b) => a.start - b.start);
  const overlaps = (start: number, end: number) => busy.some((b) => start < b.end && end > b.start);
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const first = Math.ceil(w.start / SLOT_STEP_MINUTES) * SLOT_STEP_MINUTES;
    for (let t = first; t + durationMinutes <= w.end; t += SLOT_STEP_MINUTES) {
      if (!overlaps(t, t + durationMinutes)) out.push(minutesToTime(t));
    }
  }
  return out;
}

/** Todas as linhas de business_hours da empresa (leitura leve, sem filtro por dia). */
export async function getBusinessHours(
  supabase: SupabaseClient,
  companyId: string
): Promise<BusinessHourRow[]> {
  const { data } = await supabase
    .from("business_hours")
    .select("weekday, professional_member_id, start_time, end_time")
    .eq("company_id", companyId);
  return (data as BusinessHourRow[]) ?? [];
}

// ---------------------------------------------------------------------------
// Grades de calendário (semana / mês) — só geometria de datas, sem I/O.
// ---------------------------------------------------------------------------
export function getWeekDays(reference: Date): Date[] {
  const start = startOfWeek(reference, { weekStartsOn: 1 });
  return Array.from({ length: 7 }, (_, i) => addDaysFns(start, i));
}

// Grade de 6 semanas (42 dias) começando na segunda-feira antes do dia 1,
// incluindo dias do mês anterior/seguinte pra preencher a grade.
export function getMonthGrid(reference: Date): Date[] {
  const firstOfMonth = startOfMonth(reference);
  const start = startOfWeek(firstOfMonth, { weekStartsOn: 1 });
  return Array.from({ length: 42 }, (_, i) => addDaysFns(start, i));
}

export function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
export function isSameMonth(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}
