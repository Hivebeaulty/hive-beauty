// Onda 3, item 1 — Reativação de sumidas.
// Lógica pura: quem é a sumida mais urgente, qual horário vazio oferecer e
// o texto da mensagem (template determinístico com os dados reais da cliente
// — sem LLM, custo zero, nada a configurar).
// Nada é enviado sozinho: a profissional aprova o texto na tela antes de
// qualquer envio. Nunca há desconto ou oferta inventada: a sugestão é o
// horário livre + o serviço que a cliente já fazia. Sem histórico suficiente
// (>= 2 visitas), sem sugestão — a função devolve lista vazia.
import { computeClientRelationship, daysLabel, rhythmLabel, type ClientRelationship } from "./relationship";
import { parseDateOnly } from "./format";
import { rebookingDateLabel } from "./rebooking";
import { firstName } from "./format";
import { toSaoPauloDate } from "./period";
import type { DayGaps } from "./gaps";

export type ReactivationSlot = { dateStr: string; time: string }; // time "HH:MM"

export type LapsedClientInput = {
  id: string;
  name: string;
  phoneNormalized: string | null;
  lastServiceId: string | null;
  lastServiceName: string | null;
  hasFutureAppointment: boolean;
  rel: ClientRelationship;
};

export type ReactivationSuggestion = {
  clientId: string;
  clientName: string;
  phoneNormalized: string | null;
  serviceId: string | null;
  serviceName: string | null;
  avgIntervalDays: number;
  daysSinceLastVisit: number;
  urgencyDays: number; // dias além do retorno esperado
  // Ritmo afirmável (3+ visitas, 2+ intervalos). Com 2 visitas, a linha
  // curta não afirma ritmo — ver suggestionLine.
  hasReliableRhythm: boolean;
  slot: ReactivationSlot;
  messageText: string;
};

/** Linha de reactivation_suggestions como a tela lê (só o necessário). */
export type ExistingReactivationRow = {
  id: string;
  client_id: string;
  suggested_date: string;
  suggested_time: string;
  service_name: string | null;
  message_text: string;
  status: string;
};

/** Dias além do retorno esperado (negativo = ainda no ritmo). Null sem histórico. */
export function urgencyDays(rel: ClientRelationship): number | null {
  if (!rel.hasEnoughHistory || rel.avgIntervalDays === null || rel.daysSinceLastVisit === null) return null;
  return rel.daysSinceLastVisit - rel.avgIntervalDays;
}

/** "14h" / "14h30" — rótulo curto em pt-BR para um horário "HH:MM". */
export function timeLabel(time: string): string {
  const [h, m] = time.split(":").map(Number);
  if (!Number.isFinite(h)) return time;
  return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`;
}

/** "qui, 18/12 às 14h" — rótulo curto do horário sugerido (cards e push). */
export function slotLabel(slot: ReactivationSlot): string {
  return `${rebookingDateLabel(slot.dateStr)} às ${timeLabel(slot.time)}`;
}

/** "quinta-feira, 18/12 às 14h" — rótulo longo do horário (dentro da mensagem). */
export function slotDayLabel(slot: ReactivationSlot): string {
  const d = parseDateOnly(slot.dateStr);
  if (!d) return `${slot.dateStr} às ${timeLabel(slot.time)}`;
  const wd = d.toLocaleDateString("pt-BR", { weekday: "long" });
  return `${wd}, ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${timeLabel(slot.time)}`;
}

/** Primeiro buraco (livre >= 60 min entre dois atendimentos do dia) a partir de hoje, ou null. */
export function firstSuggestedSlot(dayGaps: DayGaps[], now = new Date()): ReactivationSlot | null {
  const today = toSaoPauloDate(now.toISOString());
  for (const d of [...dayGaps].sort((a, b) => (a.dateStr < b.dateStr ? -1 : 1))) {
    if (d.dateStr < today || !d.firstGap) continue;
    return { dateStr: d.dateStr, time: d.firstGap };
  }
  return null;
}

/** Texto da mensagem de reativação (template fixo, só dados reais). */
export function buildReactivationMessage(i: {
  clientName: string;
  serviceName: string | null;
  daysSinceLastVisit: number;
  slot: ReactivationSlot;
}): string {
  const nome = firstName(i.clientName);
  const oi = nome ? `Oi, ${nome}!` : "Oi!";
  const dias = i.daysSinceLastVisit === 1 ? "há 1 dia" : `há ${i.daysSinceLastVisit} dias`;
  const last = i.serviceName
    ? `Sua última ${i.serviceName.trim()} foi ${dias}.`
    : `Faz ${dias} desde sua última visita.`;
  return (
    `${oi} Sentimos sua falta por aqui 💛\n\n` +
    `${last} Na ${slotDayLabel(i.slot)} tem um horário livre — quer que eu deixe agendado pra você?\n\n` +
    `É só me confirmar aqui. Obrigada!`
  );
}

/**
 * Sugestões de reativação, da mais urgente para a menos urgente.
 * Só entra quem está sumida COM histórico suficiente (>= 2 visitas) e sem
 * nada agendado no futuro. O horário oferecido é o primeiro buraco da
 * semana (entre dois atendimentos do dia) — o mesmo para todas, porque é o
 * primeiro encaixe de verdade
 * neste momento; ao agendar, o buraco some e a próxima sugestão já usa o
 * seguinte. Sem buraco livre, sem sugestão.
 */
export function buildReactivationSuggestions(
  inputs: LapsedClientInput[],
  dayGaps: DayGaps[],
  now = new Date()
): ReactivationSuggestion[] {
  const slot = firstSuggestedSlot(dayGaps, now);
  if (!slot) return [];
  const out: ReactivationSuggestion[] = [];
  for (const c of inputs) {
    if (c.hasFutureAppointment) continue;
    const rel = c.rel;
    if (!rel.isOverdue || !rel.hasEnoughHistory || rel.avgIntervalDays === null || rel.daysSinceLastVisit === null) continue;
    const urgency = rel.daysSinceLastVisit - rel.avgIntervalDays;
    out.push({
      clientId: c.id,
      clientName: c.name,
      phoneNormalized: c.phoneNormalized,
      serviceId: c.lastServiceId,
      serviceName: c.lastServiceName,
      avgIntervalDays: rel.avgIntervalDays,
      daysSinceLastVisit: rel.daysSinceLastVisit,
      urgencyDays: urgency,
      hasReliableRhythm: rel.hasReliableRhythm,
      slot,
      messageText: buildReactivationMessage({
        clientName: c.name,
        serviceName: c.lastServiceName,
        daysSinceLastVisit: rel.daysSinceLastVisit,
        slot,
      }),
    });
  }
  return out.sort((a, b) => b.urgencyDays - a.urgencyDays);
}

/** A linha já registrada para esta sugestão (mesma cliente + mesmo horário), se houver. */
export function findExistingSuggestion(
  rows: ExistingReactivationRow[],
  clientId: string,
  slot: ReactivationSlot
): ExistingReactivationRow | null {
  return (
    rows.find((r) => r.client_id === clientId && r.suggested_date === slot.dateStr && r.suggested_time === slot.time) ??
    null
  );
}

/** Descartada ou já enviada: a sugestão some da tela (não reaparece). */
export function isSuppressedSuggestion(row: ExistingReactivationRow | null): boolean {
  return !!row && (row.status === "descartada" || row.status === "enviada");
}

/** Chave de idempotência do envio: mesma sugestão não manda duas vezes. */
export function reactivationSendKey(suggestionId: string): string {
  return `reactivation:${suggestionId}`;
}

/**
 * Linha curta da sugestão no card ("Chame a Ana: faz 47 dias...").
 * Ritmo só é afirmado quando é confiável (3+ visitas, 2+ intervalos): com
 * 2 visitas, um único intervalo (ex.: 1 dia entre as duas visitas) não é
 * ritmo — a linha diz só há quanto tempo ela não volta, sem "a cada X dias".
 */
export function suggestionLine(s: ReactivationSuggestion): string {
  const nome = firstName(s.clientName) ?? s.clientName;
  const faz = `faz ${daysLabel(s.daysSinceLastVisit)}`;
  const ritmo = rhythmLabel(s);
  const detalhe = ritmo
    ? s.serviceName
      ? `, ela fazia ${s.serviceName} ${ritmo}`
      : `, ela voltava ${ritmo}`
    : " desde a última visita";
  return `Chame a ${nome}: ${faz}${detalhe}. Ofereça ${slotLabel(s.slot)}.`;
}
