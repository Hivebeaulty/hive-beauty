import { toSaoPauloDate } from "./period";

export {
  PAYMENT_METHOD_LABEL,
  DEFAULT_PAYMENT_METHOD,
  SELECTABLE_PAYMENT_METHODS,
  paymentMethodOptions,
} from "./payment-methods";

export const PAYMENT_STATUS_LABEL: Record<string, string> = {
  pago: "Pago",
  parcial: "Parcial",
  pendente: "Pendente",
};

// Mesma regra de "qual data representa essa despesa" usada dentro da RPC
// get_period_indicators (coalesce(paid_at, due_date, created_at)), agora com
// paid_at/created_at convertidos para o dia em Brasília (a RPC faz o mesmo
// com AT TIME ZONE desde a migration 0006). due_date já é uma data pura.
export function expenseEffectiveDate(e: { paid_at: string | null; due_date: string | null; created_at: string }) {
  if (e.paid_at) return toSaoPauloDate(e.paid_at);
  if (e.due_date) return e.due_date.slice(0, 10);
  return toSaoPauloDate(e.created_at);
}

export function isWithinPeriod(dateStr: string, start: string, end: string) {
  return dateStr >= start && dateStr <= end;
}

export type PendingPaymentRow = {
  created_at: string;
  amount: number | string | null;
  paid_amount: number | string | null;
};

/** Data curta (dd/mm) em Brasília, para a data da pendência na tela. */
export function shortDateBR(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
}

export type PendingOrigin = {
  created_at: string;
  appointment_id: string | null;
  description: string | null;
  appointments: {
    scheduled_start: string;
    services: { name: string } | { name: string }[] | null;
  } | null;
};

/**
 * Origem de uma pendência (A1): o atendimento que a gerou — "ref. atendimento
 * de 16/10 — Manutenção" — ou, para recebimento avulso, a descrição e a data
 * em que foi lançado. A data é a do atendimento quando há um, senão a da criação.
 */
export function pendingReference(p: PendingOrigin): { date: string; origin: string } {
  const appt = p.appointments;
  if (appt) {
    const svc = Array.isArray(appt.services) ? appt.services[0]?.name : appt.services?.name;
    return {
      date: shortDateBR(appt.scheduled_start),
      origin: svc ? `ref. atendimento de ${shortDateBR(appt.scheduled_start)} — ${svc}` : "ref. atendimento",
    };
  }
  return { date: shortDateBR(p.created_at), origin: p.description ?? "Recebimento avulso" };
}

/**
 * Pendências em aberto separadas pelo período (A1). A RPC
 * get_period_indicators devolve o pendente TOTAL — todas as receitas em
 * aberto, de qualquer data — então a separação é feita aqui, no app, pela
 * data de criação em Brasília (a mesma data que a RPC usa para "faturado
 * no período"). Assim "Faturamento = Recebido + Pendente" fecha dentro do
 * período, e o que é de fora aparece separado, com rótulo próprio.
 */
export function splitPendingByPeriod(
  rows: PendingPaymentRow[],
  start: string,
  end: string
): { inPeriod: number; outOfPeriod: number } {
  const cents = (n: number) => Math.round(n * 100) / 100;
  let inPeriod = 0;
  let outOfPeriod = 0;
  for (const r of rows) {
    const open = (Number(r.amount) || 0) - (Number(r.paid_amount) || 0);
    const day = toSaoPauloDate(r.created_at);
    if (day >= start && day <= end) inPeriod += open;
    else outOfPeriod += open;
  }
  return { inPeriod: cents(inPeriod), outOfPeriod: cents(outOfPeriod) };
}
