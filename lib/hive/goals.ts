// Onda 2, item 6 — Meta mensal de faturamento: lógica pura.
// O "faturado" é o da RPC get_period_indicators (receitas GERADAS no mês,
// mesma regra do A1: pendente fora do período não entra na conta).
// Sem meta cadastrada (null) ou meta <= 0, o painel fica no estado vazio —
// NUNCA se inventa uma meta.
import { formatMoney } from "./format";

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type GoalProgress = {
  percent: number; // 0–100, limitado em 100
  remaining: number; // quanto falta, em R$ (0 quando batida)
  reached: boolean;
};

export function goalProgress(faturado: number, goal: number | null | undefined): GoalProgress | null {
  if (goal === null || goal === undefined || !(goal > 0)) return null;
  const reached = faturado >= goal;
  return {
    percent: Math.min(100, Math.round((faturado / goal) * 100)),
    remaining: reached ? 0 : round2(goal - faturado),
    reached,
  };
}

/**
 * Aviso em linguagem simples. Sem política de desconto aqui nem em lugar
 * nenhum: o "buraco" é só informação (horário livre), nunca um desconto.
 */
export function goalAdviceText(p: GoalProgress, gapsThisWeek: number): string {
  if (p.reached) return "Meta do mês batida.";
  const base = `Faltam ${formatMoney(p.remaining)} para a meta`;
  if (gapsThisWeek > 0) {
    return `${base}, e você tem ${gapsThisWeek} ${gapsThisWeek === 1 ? "buraco" : "buracos"} na agenda esta semana.`;
  }
  return `${base}.`;
}
