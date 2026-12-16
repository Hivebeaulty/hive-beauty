// Privacidade dos ganhos (olhinho, como app de banco): a profissional pode
// encobrir os valores monetários agregados (home, Financeiro, relatórios)
// para abrir o app perto de cliente sem expor quanto ganha. A escolha fica
// NO APARELHO (localStorage, mesmo padrão do tema em lib/hive/theme.ts) e
// vale para todas as telas na hora. Primeira vez: valores VISÍVEIS — não
// escondemos de quem não pediu; depois, respeita a última escolha.
import { formatMoney } from "./format";

export const MONEY_PRIVACY_KEY = "socia-ocultar-ganhos";
export const MASKED_MONEY = "••••";

/** "1" = encoberto; qualquer outra coisa (incl. ausente) = visível. */
export function parseMoneyHidden(v: string | null | undefined): boolean {
  return v === "1";
}

export function serializeMoneyHidden(hidden: boolean): string {
  return hidden ? "1" : "0";
}

/** Valor formatado ou encoberto, conforme a preferência. */
export function displayMoney(value: number | null | undefined, hidden: boolean): string {
  return hidden ? MASKED_MONEY : formatMoney(value);
}

export function readMoneyHidden(): boolean {
  try {
    return parseMoneyHidden(localStorage.getItem(MONEY_PRIVACY_KEY));
  } catch {
    return false;
  }
}

export function saveMoneyHidden(hidden: boolean) {
  try {
    localStorage.setItem(MONEY_PRIVACY_KEY, serializeMoneyHidden(hidden));
  } catch {
    /* navegação privada: vale só nesta sessão, via evento abaixo */
  }
}
