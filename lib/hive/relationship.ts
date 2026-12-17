import { parseDateOnly, todayInBusinessTz } from "./format";

// ---------------------------------------------------------------------------
// CRM / Relacionamento — tudo aqui é derivado do histórico real de
// atendimentos concluídos. Nenhum dado novo é inventado; quando não há
// histórico suficiente, as funções devolvem null em vez de forçar uma
// estimativa (ver "hasEnoughHistory" abaixo).
// ---------------------------------------------------------------------------

// Cliente com só 1 atendimento não tem intervalo nenhum pra calcular uma
// média (precisa de pelo menos 2 visitas = 1 intervalo). Abaixo disso, cai
// no fallback simples por período fixo.
const MIN_VISITS_FOR_FREQUENCY = 2;
// "Ritmo confiável" = média de 2+ intervalos (3+ visitas). Um único intervalo
// (2 visitas) não é ritmo: é um único vão entre duas datas, e pode ser 1 dia
// (duas visitas seguidas) — afirmar "a cada 1 dia" seria inventar um padrão
// que não existe. Só com 2+ intervalos o "a cada X dias" pode ser afirmado.
const MIN_VISITS_FOR_RELIABLE_RHYTHM = 3;
// "Fora do padrão" = já passou 1.5x o intervalo médio dela sem voltar.
const OVERDUE_MULTIPLIER = 1.5;
// Fallback só usado quando NÃO há histórico suficiente pra frequência
// pessoal (0 ou 1 visita) — é a única regra fixa que sobra, e só por falta
// de dado melhor, como o briefing previu.
const FALLBACK_INACTIVE_DAYS = 60;

const DAY_MS = 86400000;

export type ClientRelationship = {
  visitCount: number;
  lastVisitDate: Date | null;
  daysSinceLastVisit: number | null;
  avgIntervalDays: number | null; // null = sem histórico suficiente pra estimar
  nextEstimatedDate: Date | null;
  isOverdue: boolean;
  hasEnoughHistory: boolean;
  // Ritmo afirmável: 3+ visitas (2+ intervalos). Com só 2 visitas, a média
  // existe mas NÃO é um ritmo — ver MIN_VISITS_FOR_RELIABLE_RHYTHM.
  hasReliableRhythm: boolean;
};

/** "1 dia" / "2 dias" / "28 dias" — plural certo em pt-BR. */
export function daysLabel(n: number): string {
  return n === 1 ? "1 dia" : `${n} dias`;
}

/**
 * "a cada 28 dias" quando o ritmo é afirmável, null quando não é. Aceita
 * qualquer objeto com os dois campos (ClientRelationship, RebookingSuggestion
 * ou ReactivationSuggestion). Use este helper em todo lugar que afirma o
 * ritmo da cliente — nunca monte a frase "a cada X dias" direto do
 * avgIntervalDays.
 */
export function rhythmLabel(rel: Pick<ClientRelationship, "hasReliableRhythm" | "avgIntervalDays">): string | null {
  if (!rel.hasReliableRhythm || rel.avgIntervalDays === null) return null;
  return `a cada ${daysLabel(rel.avgIntervalDays)}`;
}

/**
 * "Há 57 dias sem voltar" — o fato, sem afirmar padrão. É o texto usado
 * quando o ritmo não é confiável (hasReliableRhythm falso): dizer "fora do
 * padrão dela" ou mostrar uma data estimada seria inventar um padrão a
 * partir de um único intervalo.
 */
export function daysWithoutReturnLabel(days: number): string {
  return `Há ${daysLabel(days)} sem voltar`;
}

// visitDates: datas de atendimentos CONCLUÍDOS de uma cliente, em qualquer ordem.
export function computeClientRelationship(visitDates: (string | Date)[], now = new Date()): ClientRelationship {
  const sorted = visitDates.map((d) => new Date(d)).sort((a, b) => a.getTime() - b.getTime());
  const visitCount = sorted.length;

  if (visitCount === 0) {
    return {
      visitCount: 0,
      lastVisitDate: null,
      daysSinceLastVisit: null,
      avgIntervalDays: null,
      nextEstimatedDate: null,
      isOverdue: false,
      hasEnoughHistory: false,
      hasReliableRhythm: false,
    };
  }

  const lastVisitDate = sorted[sorted.length - 1];
  const daysSinceLastVisit = Math.floor((now.getTime() - lastVisitDate.getTime()) / DAY_MS);

  const hasEnoughHistory = visitCount >= MIN_VISITS_FOR_FREQUENCY;
  let avgIntervalDays: number | null = null;
  let nextEstimatedDate: Date | null = null;

  if (hasEnoughHistory) {
    const intervals: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      intervals.push((sorted[i].getTime() - sorted[i - 1].getTime()) / DAY_MS);
    }
    avgIntervalDays = Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length);
    nextEstimatedDate = new Date(lastVisitDate.getTime() + avgIntervalDays * DAY_MS);
  }

  const isOverdue = hasEnoughHistory
    ? daysSinceLastVisit > avgIntervalDays! * OVERDUE_MULTIPLIER
    : daysSinceLastVisit > FALLBACK_INACTIVE_DAYS;

  return {
    visitCount,
    lastVisitDate,
    daysSinceLastVisit,
    avgIntervalDays,
    nextEstimatedDate,
    isOverdue,
    hasEnoughHistory,
    hasReliableRhythm: visitCount >= MIN_VISITS_FOR_RELIABLE_RHYTHM,
  };
}

export type ClientSegment =
  | "todas"
  | "novas"
  | "recorrentes"
  | "sumidas"
  | "fora_do_padrao"
  | "aniversariantes";

// ATENÇÃO — dois conceitos que NÃO são a mesma coisa:
//   "Sumidas"  = segmento CALCULADO pelo app: a cliente passou do tempo esperado
//                sem voltar. Ela continua ativa e pode ser chamada de volta.
//   "Inativas" = decisão MANUAL da profissional (clients.archived_at): a cliente
//                sai da lista principal, dos agendamentos e das mensagens. Não é
//                um segmento; é a visão "arquivadas" da tela de Clientes.
//
// Links e favoritos antigos usavam "?segmento=inativas" para o que hoje se chama
// "sumidas". Eles continuam abrindo a lista certa.
export function normalizeSegmentParam(param: string): string {
  return param === "inativas" ? "sumidas" : param;
}

/**
 * Sumida de verdade: passou do tempo esperado E não tem nada agendado.
 * Quem já tem atendimento futuro marcado não está sumida — está agendada
 * (regra do Patrick, 17/12/2026: "sumida é só quem deveria estar agendado
 * e não está"). Use esta função em toda superfície que chama alguém de
 * sumida; isOverdue sozinho é só o relógio desde a última visita.
 */
export function isLapsed(rel: ClientRelationship, hasFutureAppointment: boolean): boolean {
  return rel.isOverdue && rel.visitCount > 0 && !hasFutureAppointment;
}

// Agendamento que tira a cliente das sumidas: ativo (agendado/confirmado —
// cancelado e falta não contam) de hoje em diante. Inclui o atendimento de
// hoje ainda não realizado, mesmo que o horário já tenha passado no relógio:
// ela está marcada para hoje, não sumida.
export const FUTURE_APPOINTMENT_STATUSES = ["agendado", "confirmado"] as const;

/** Início de hoje em America/Sao_Paulo (ISO), limite das consultas de futuro. */
export function futureAppointmentsFrom(now = new Date()): string {
  const t = todayInBusinessTz(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return new Date(`${t.y}-${pad(t.m)}-${pad(t.d)}T00:00:00-03:00`).toISOString();
}

// Os segmentos são ETIQUETAS, não grupos exclusivos: uma cliente pode estar em
// mais de um (ex.: "sumidas" e "fora_do_padrao").
//   sumidas         = passou do tempo esperado sem voltar E sem agendamento
//                     futuro ativo. Usa o ritmo dela quando há histórico
//                     (>= 2 visitas) e o prazo fixo de 60 dias quando não há
//                     (comportamento original, preservado).
//   fora_do_padrao  = subconjunto de "sumidas" com RITMO CONFIÁVEL (3+ visitas):
//                     já passou de 1,5x o intervalo médio entre as visitas DELA.
//                     Com 2 visitas não há padrão afirmável — ela continua em
//                     "sumidas", sem o rótulo de padrão. É a lista de maior
//                     confiança para uma futura mensagem de retorno.
export function classifySegments(
  rel: ClientRelationship,
  daysToNextBirthday: number | null,
  hasFutureAppointment = false
): ClientSegment[] {
  const segs: ClientSegment[] = ["todas"];
  const lapsed = isLapsed(rel, hasFutureAppointment);
  if (lapsed && rel.hasReliableRhythm) segs.push("fora_do_padrao");
  if (lapsed) segs.push("sumidas");
  else if (rel.visitCount >= MIN_VISITS_FOR_FREQUENCY) segs.push("recorrentes");
  else if (rel.visitCount <= 1) segs.push("novas");
  if (daysToNextBirthday !== null && daysToNextBirthday <= 30) segs.push("aniversariantes");
  return segs;
}

// Próximo aniversário a partir de hoje (0 = hoje, sempre >= 0).
// birthDate é um "date" do Postgres ("AAAA-MM-DD"): lido como dia do calendário,
// nunca via new Date(string) (que é UTC e erra um dia no Brasil). "Hoje" é o dia
// de America/Sao_Paulo, mesmo quando isto roda num servidor em UTC. Toda a conta
// é feita em dias de calendário (Date.UTC), então não há efeito de fuso/horário
// de verão. 29/02 em ano não bissexto cai em 01/03.
export function daysUntilNextBirthday(birthDate: string | null, now = new Date()): number | null {
  const bd = parseDateOnly(birthDate);
  if (!bd) return null;
  const t = todayInBusinessTz(now);
  const todayUtc = Date.UTC(t.y, t.m - 1, t.d);
  let next = Date.UTC(t.y, bd.getMonth(), bd.getDate());
  if (next < todayUtc) next = Date.UTC(t.y + 1, bd.getMonth(), bd.getDate());
  return Math.round((next - todayUtc) / DAY_MS);
}

export function birthdayLabel(days: number) {
  if (days === 0) return "Aniversário hoje";
  if (days === 1) return "Aniversário amanhã";
  return `Aniversário em ${days} dias`;
}
