// Onda 2, item 4 — Reagendamento preditivo no checkout.
// Lógica pura: reusa computeClientRelationship (o "a cada X dias" que a
// ficha da cliente já mostra). Nenhum dado novo é inventado: sem histórico
// suficiente (>= 2 visitas), não há sugestão — a função devolve null.
// A sugestão é só uma data em tela; nada é agendado nem enviado sozinho.
import { computeClientRelationship } from "./relationship";
import { parseDateOnly, todayInBusinessTz } from "./format";

export const REBOOKING_WINDOW_DAYS = 7;

export type RebookingSuggestion = {
  dateStr: string; // yyyy-MM-dd
  avgIntervalDays: number;
  overdue: boolean; // a data estimada já passou — sugerir o quanto antes
  // Ritmo afirmável (3+ visitas, 2+ intervalos). Com 2 visitas, a data é uma
  // estimativa de um único intervalo — a tela mostra a data sem afirmar ritmo.
  hasReliableRhythm: boolean;
};

function pad(n: number) {
  return String(n).padStart(2, "0");
}

/** "yyyy-MM-dd" no fuso do negócio (determinístico, independente do fuso do aparelho/servidor). */
export function dateStrOf(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

function todayStr(now = new Date()): string {
  const t = todayInBusinessTz(now);
  return `${t.y}-${pad(t.m)}-${pad(t.d)}`;
}

/**
 * Próxima data de retorno a partir das visitas CONCLUÍDAS da cliente.
 * Sem histórico suficiente, null (não inventa data). Se a data estimada já
 * passou, sugere hoje e marca overdue — a cliente está atrasada no ritmo dela.
 */
export function suggestNextVisit(
  visitDates: (string | Date)[],
  now = new Date()
): RebookingSuggestion | null {
  const rel = computeClientRelationship(visitDates, now);
  if (!rel.hasEnoughHistory || !rel.nextEstimatedDate || rel.avgIntervalDays === null) return null;
  const today = todayStr(now);
  const next = dateStrOf(rel.nextEstimatedDate);
  if (next < today) {
    return { dateStr: today, avgIntervalDays: rel.avgIntervalDays, overdue: true, hasReliableRhythm: rel.hasReliableRhythm };
  }
  return { dateStr: next, avgIntervalDays: rel.avgIntervalDays, overdue: false, hasReliableRhythm: rel.hasReliableRhythm };
}

/** A data estimada cai nos próximos N dias (janela do lembrete no Início)? */
export function isRebookingDue(dateStr: string, now = new Date(), windowDays = REBOOKING_WINDOW_DAYS): boolean {
  const today = todayStr(now);
  const t = todayInBusinessTz(now);
  // Meio-dia UTC: nenhuma virada de fuso empurra a data para outro dia.
  const endStr = new Date(Date.UTC(t.y, t.m - 1, t.d + windowDays, 12)).toLocaleDateString("en-CA", {
    timeZone: "America/Sao_Paulo",
  });
  return dateStr >= today && dateStr <= endStr;
}

/** "qui, 18/12" — rótulo curto em pt-BR para a data sugerida. */
export function rebookingDateLabel(dateStr: string): string {
  const d = parseDateOnly(dateStr);
  if (!d) return dateStr;
  const wd = d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
  return `${wd}, ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}`;
}
