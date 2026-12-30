// Onda 2 — "Buracos" na agenda: geometria pura + leitura dos dados.
// Um buraco = um trecho LIVRE de pelo menos 60 min dentro do horário de
// funcionamento, sem atendimento nem bloqueio. Não é desconto nem promoção:
// é só a informação de onde cabe encaixar alguém.
// A contagem usa a mesma regra de prioridade de business_hours do resto do
// app (override da profissional vale; sem ele, vale o horário da empresa).
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getBusinessHours,
  resolveBusinessWindows,
  minutesToTime,
  type BusinessHourRow,
  type BusinessWindow,
} from "./schedule";
import { periodBoundsISO, toSaoPauloDate } from "./period";

export const MIN_GAP_MINUTES = 60;

/** "yyyy-MM-dd" no fuso do negócio (determinístico, independente do fuso do aparelho/servidor). */
function dateStrOf(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** "HH:MM" de um timestamp, no fuso do negócio (America/Sao_Paulo). */
export function toSaoPauloMinutes(iso: string | Date): number {
  const s = new Date(iso).toLocaleTimeString("en-GB", { timeZone: "America/Sao_Paulo", hour12: false });
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
}

/** Intervalos ocupados recortados para dentro de uma janela, unidos e ordenados. */
// Exportado para o teste de paridade comparar com o espelho da Edge Function
// (a função na borda precisa das mesmas contas).
export function busyInside(w: BusinessWindow, occupied: BusinessWindow[]): BusinessWindow[] {
  const clipped = occupied
    .map((o) => ({ start: Math.max(o.start, w.start), end: Math.min(o.end, w.end) }))
    .filter((o) => o.end > o.start)
    .sort((a, b) => a.start - b.start);
  const merged: BusinessWindow[] = [];
  for (const o of clipped) {
    const last = merged[merged.length - 1];
    if (last && o.start <= last.end) last.end = Math.max(last.end, o.end);
    else merged.push({ ...o });
  }
  return merged;
}

/** Quantos trechos livres de pelo menos minGapMinutes existem nestas janelas. */
export function countFreeGaps(
  windows: BusinessWindow[],
  occupied: BusinessWindow[],
  minGapMinutes = MIN_GAP_MINUTES
): number {
  let total = 0;
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const busy = busyInside(w, occupied);
    let cursor = w.start;
    for (const b of busy) {
      if (b.start - cursor >= minGapMinutes) total += 1;
      cursor = Math.max(cursor, b.end);
    }
    if (w.end - cursor >= minGapMinutes) total += 1;
  }
  return total;
}

/** O primeiro trecho livre (início, em minutos desde meia-noite) ou null. */
export function firstFreeGap(
  windows: BusinessWindow[],
  occupied: BusinessWindow[],
  minGapMinutes = MIN_GAP_MINUTES
): { start: number } | null {
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const busy = busyInside(w, occupied);
    let cursor = w.start;
    for (const b of busy) {
      if (b.start - cursor >= minGapMinutes) return { start: cursor };
      cursor = Math.max(cursor, b.end);
    }
    if (w.end - cursor >= minGapMinutes) return { start: cursor };
  }
  return null;
}

export type DayGaps = {
  dateStr: string; // yyyy-MM-dd
  gaps: number; // buracos no dia
  firstGap: string | null; // "HH:MM" do primeiro buraco, ou null
};

export type GapAppointment = { scheduled_start: string; scheduled_end: string };
export type GapBlock = { start_at: string; end_at: string };

/** Dias da semana ao meio-dia UTC: dia da semana e data em Brasília são os mesmos em qualquer fuso. */
function weekDays(weekStart: Date): Date[] {
  return Array.from(
    { length: 7 },
    (_, i) => new Date(Date.UTC(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i, 12))
  );
}

/**
 * Limites ISO (Brasília) de `weeks` semanas a partir de weekStart — os mesmos
 * que loadWeekGaps sempre usou para 1 semana. Quem já carregou agendamentos/
 * bloqueios de uma janela maior pode reusar computeWeekGaps sem nova consulta:
 * linhas fora da semana caem em dias fora dela e não alteram o resultado.
 */
export function gapsRangeBounds(weekStart: Date, weeks = 1): { from: string; to: string } {
  const days = weekDays(weekStart);
  const startStr = dateStrOf(days[0]);
  const endDay = new Date(Date.UTC(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + weeks * 7 - 1, 12));
  return periodBoundsISO(startStr, dateStrOf(endDay));
}

/**
 * Buracos de cada dia da semana a partir de dados JÁ carregados (sem I/O).
 * Hoje só conta o que ainda dá pra agendar (de agora em diante); sem horário
 * de funcionamento configurado, o dia tem 0 buracos (não inventa grade).
 * `appts`/`blocks` podem ser um superconjunto da semana (ex.: 14 dias):
 * o resultado é o mesmo de carregar só a semana.
 */
export function computeWeekGaps(
  hours: BusinessHourRow[],
  appts: GapAppointment[],
  blocks: GapBlock[],
  weekStart: Date,
  minGapMinutes = MIN_GAP_MINUTES,
  now = new Date()
): DayGaps[] {
  const days = weekDays(weekStart);
  const todayStr = toSaoPauloDate(now.toISOString());
  const nowMinutes = toSaoPauloMinutes(now);

  const occupiedByDay = new Map<string, BusinessWindow[]>();
  const push = (day: string, w: BusinessWindow) => {
    occupiedByDay.set(day, [...(occupiedByDay.get(day) ?? []), w]);
  };
  for (const a of appts) {
    push(toSaoPauloDate(a.scheduled_start), {
      start: toSaoPauloMinutes(a.scheduled_start),
      end: toSaoPauloMinutes(a.scheduled_end),
    });
  }
  for (const b of blocks) {
    // Bloqueio que cruza a virada do dia: conta em cada dia que toca.
    const d0 = toSaoPauloDate(b.start_at);
    const d1 = toSaoPauloDate(b.end_at);
    push(d0, { start: toSaoPauloMinutes(b.start_at), end: d0 === d1 ? toSaoPauloMinutes(b.end_at) : 24 * 60 });
    if (d1 !== d0) push(d1, { start: 0, end: toSaoPauloMinutes(b.end_at) });
  }

  return days.map((day) => {
    const dateStr = dateStrOf(day);
    let windows = resolveBusinessWindows(hours, day.getDay(), null);
    if (dateStr === todayStr) {
      windows = windows
        .map((w) => ({ start: Math.max(w.start, nowMinutes), end: w.end }))
        .filter((w) => w.end > w.start);
    }
    const occupied = occupiedByDay.get(dateStr) ?? [];
    const first = firstFreeGap(windows, occupied, minGapMinutes);
    return { dateStr, gaps: countFreeGaps(windows, occupied, minGapMinutes), firstGap: first ? minutesToTime(first.start) : null };
  });
}

/**
 * Buracos de cada dia da semana (7 dias a partir de weekStart, segunda).
 * Hoje só conta o que ainda dá pra agendar (de agora em diante); sem horário
 * de funcionamento configurado, o dia tem 0 buracos (não inventa grade).
 */
export async function loadWeekGaps(
  supabase: SupabaseClient,
  companyId: string,
  weekStart: Date,
  minGapMinutes = MIN_GAP_MINUTES,
  now = new Date()
): Promise<DayGaps[]> {
  const bounds = gapsRangeBounds(weekStart, 1);

  const [hours, { data: appts }, { data: blocks }] = await Promise.all([
    getBusinessHours(supabase, companyId),
    supabase
      .from("appointments")
      .select("scheduled_start, scheduled_end")
      .eq("company_id", companyId)
      .gte("scheduled_start", bounds.from)
      .lte("scheduled_start", bounds.to)
      .not("status", "in", "(cancelado,nao_compareceu)"),
    supabase
      .from("blocked_times")
      .select("start_at, end_at")
      .eq("company_id", companyId)
      .lt("start_at", bounds.to)
      .gt("end_at", bounds.from),
  ]);

  return computeWeekGaps(
    hours,
    (appts as GapAppointment[] | null) ?? [],
    (blocks as GapBlock[] | null) ?? [],
    weekStart,
    minGapMinutes,
    now
  );
}

/**
 * Buracos desta semana e da próxima com UMA leitura de horários, agendamentos
 * e bloqueios (antes: loadWeekGaps duas vezes = 6 consultas, horários
 * repetidos). Resultado idêntico ao de duas chamadas separadas.
 */
export async function loadTwoWeeksGaps(
  supabase: SupabaseClient,
  companyId: string,
  weekStart: Date,
  minGapMinutes = MIN_GAP_MINUTES,
  now = new Date()
): Promise<[DayGaps[], DayGaps[]]> {
  const bounds = gapsRangeBounds(weekStart, 2);
  const nextWeekStart = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7);

  const [hours, { data: appts }, { data: blocks }] = await Promise.all([
    getBusinessHours(supabase, companyId),
    supabase
      .from("appointments")
      .select("scheduled_start, scheduled_end")
      .eq("company_id", companyId)
      .gte("scheduled_start", bounds.from)
      .lte("scheduled_start", bounds.to)
      .not("status", "in", "(cancelado,nao_compareceu)"),
    supabase
      .from("blocked_times")
      .select("start_at, end_at")
      .eq("company_id", companyId)
      .lt("start_at", bounds.to)
      .gt("end_at", bounds.from),
  ]);

  const apptRows = (appts as GapAppointment[] | null) ?? [];
  const blockRows = (blocks as GapBlock[] | null) ?? [];
  return [
    computeWeekGaps(hours, apptRows, blockRows, weekStart, minGapMinutes, now),
    computeWeekGaps(hours, apptRows, blockRows, nextWeekStart, minGapMinutes, now),
  ];
}
