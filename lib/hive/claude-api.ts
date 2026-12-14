// Integração Sócia + Muse — lógica pura (testável sem banco).
// A rota app/api/claude usa estas funções; o isolamento por empresa é
// garantido no servidor filtrando TODA consulta pelo company_id resolvido
// da chave — nunca por parâmetro vindo da requisição.
import { createHash } from "crypto";

export const CLAUDE_ACTIONS = [
  "agenda",
  "horarios_livres",
  "clientes",
  "financeiro_resumo",
  "sumidas",
  "servicos",
  "criar_agendamento",
  "cancelar_agendamento",
] as const;

export type ClaudeAction = (typeof CLAUDE_ACTIONS)[number];

export const WRITE_ACTIONS: ReadonlySet<string> = new Set([
  "criar_agendamento",
  "cancelar_agendamento",
]);

export const RATE_LIMIT_PER_HOUR = 120;

/** Formato da chave mostrada uma vez à profissional: socia_claude_<48 hex>. */
export function isValidKeyFormat(key: unknown): key is string {
  return typeof key === "string" && /^socia_claude_[0-9a-f]{48}$/.test(key);
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Extrai a chave do cabeçalho Authorization: Bearer ou x-api-key. */
export function extractKey(headers: { get(name: string): string | null }): string | null {
  const auth = headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) {
    const k = auth.replace(/^Bearer\s+/i, "").trim();
    if (k) return k;
  }
  const x = headers.get("x-api-key");
  return x && x.trim() ? x.trim() : null;
}

// ---------------------------------------------------------------------------
// Datas em America/Sao_Paulo (UTC-3, sem horário de verão desde 2019)
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateOnly(v: unknown): v is string {
  return typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v + "T12:00:00Z"));
}

/** "2026-12-18" -> início do dia em São Paulo, em ISO UTC. */
export function spDayStartISO(dateOnly: string): string {
  return new Date(`${dateOnly}T00:00:00-03:00`).toISOString();
}

export function spDayEndISO(dateOnly: string): string {
  const d = new Date(`${dateOnly}T00:00:00-03:00`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

/** Hoje em São Paulo como YYYY-MM-DD. */
export function spToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Dia da semana (0=domingo) de uma data YYYY-MM-DD. */
export function weekdayOf(dateOnly: string): number {
  return new Date(`${dateOnly}T12:00:00Z`).getUTCDay();
}

/** "2026-12-18" + "14:30" (São Paulo) -> ISO UTC. Null se inválido. */
export function spDateTimeISO(dateOnly: string, time: string): string | null {
  if (!isDateOnly(dateOnly) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const d = new Date(`${dateOnly}T${time}:00-03:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ---------------------------------------------------------------------------
// Horários livres
// ---------------------------------------------------------------------------

export type TimeWindow = { start: string; end: string }; // "HH:MM"

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
}

function toHHMM(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/**
 * Janelas livres = horário de funcionamento menos ocupados (agendamentos e
 * bloqueios, já convertidos para "HH:MM" em São Paulo). Só devolve janelas
 * que cabem a duração pedida.
 */
export function freeWindows(
  open: TimeWindow[],
  busy: TimeWindow[],
  durationMinutes: number
): TimeWindow[] {
  const out: TimeWindow[] = [];
  for (const w of open) {
    let segments: Array<[number, number]> = [[toMinutes(w.start), toMinutes(w.end)]];
    for (const b of busy) {
      const bs = toMinutes(b.start);
      const be = toMinutes(b.end);
      const next: Array<[number, number]> = [];
      for (const [s, e] of segments) {
        if (be <= s || bs >= e) {
          next.push([s, e]);
          continue;
        }
        if (bs > s) next.push([s, bs]);
        if (be < e) next.push([be, e]);
      }
      segments = next;
    }
    for (const [s, e] of segments) {
      if (e - s >= durationMinutes) out.push({ start: toHHMM(s), end: toHHMM(e) });
    }
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : 1));
}

/** Conflito entre [start,end) e uma lista de ocupados (ISO). */
export function hasConflict(
  startISO: string,
  endISO: string,
  busy: Array<{ start: string; end: string }>
): boolean {
  const s = Date.parse(startISO);
  const e = Date.parse(endISO);
  return busy.some((b) => Date.parse(b.start) < e && s < Date.parse(b.end));
}

// ---------------------------------------------------------------------------
// Financeiro (mesmos números do app: pago = paid_amount ?? amount)
// ---------------------------------------------------------------------------

export type PaymentRow = {
  amount: number | string;
  paid_amount: number | string | null;
  status: string;
};

export function summarizePayments(rows: PaymentRow[]): { recebido: number; aReceber: number } {
  let recebido = 0;
  let aReceber = 0;
  for (const r of rows) {
    const amount = Number(r.amount) || 0;
    const paid = r.paid_amount === null || r.paid_amount === undefined ? null : Number(r.paid_amount) || 0;
    if (r.status === "pago") recebido += paid ?? amount;
    else if (r.status === "parcial") {
      recebido += paid ?? 0;
      aReceber += Math.max(0, amount - (paid ?? 0));
    } else if (r.status === "pendente") aReceber += amount;
  }
  return { recebido: round2(recebido), aReceber: round2(aReceber) };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Sumidas (ritmo só com 3+ visitas concluídas — regra da Onda 3)
// ---------------------------------------------------------------------------

export type LapsedResult = {
  clientId: string;
  visits: number;
  avgIntervalDays: number;
  daysSinceLastVisit: number;
  overdueDays: number;
};

/**
 * visitsByClient: datas ISO das visitas concluídas por cliente.
 * Sumida = sem agendamento futuro e dias desde a última visita acima do
 * ritmo médio dela. Ordenado da mais atrasada para a menos.
 */
export function computeLapsed(
  visitsByClient: Map<string, string[]>,
  hasFuture: Set<string>,
  todayOnly: string
): LapsedResult[] {
  const today = Date.parse(todayOnly + "T12:00:00Z");
  const out: LapsedResult[] = [];
  for (const [clientId, visits] of visitsByClient) {
    if (visits.length < 3 || hasFuture.has(clientId)) continue;
    const sorted = [...visits].sort();
    const times = sorted.map((v) => Date.parse(v));
    let total = 0;
    for (let i = 1; i < times.length; i++) total += times[i] - times[i - 1];
    const avgIntervalDays = Math.round(total / (times.length - 1) / 86400000);
    const daysSinceLastVisit = Math.floor((today - times[times.length - 1]) / 86400000);
    const overdueDays = daysSinceLastVisit - avgIntervalDays;
    if (overdueDays > 0) {
      out.push({ clientId, visits: visits.length, avgIntervalDays, daysSinceLastVisit, overdueDays });
    }
  }
  return out.sort((a, b) => b.overdueDays - a.overdueDays);
}
