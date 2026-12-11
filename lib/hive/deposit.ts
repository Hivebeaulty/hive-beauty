// ---------------------------------------------------------------------------
// Sinal via Pix + política de cancelamento (Onda 1).
//
// ESPELHA as funções SQL da migration 0060 (whatsapp_private.deposit_for e
// whatsapp_private.deposit_paragraph). Se mudar uma regra aqui, mude lá
// também. O banco é a autoridade final no agendamento online; este arquivo
// decide o que a TELA mostra antes de gravar (agendamento interno).
// ---------------------------------------------------------------------------
import { formatMoney } from "./format";

/** Política usada quando a empresa não escreveu a própria. */
export const DEFAULT_CANCELLATION_POLICY =
  "Cancelamento gratuito até 24h antes. Depois disso, o sinal não é devolvido.";

export type DepositSettings = {
  enabled: boolean;
  /** % do valor do serviço cobrado como sinal. */
  percent: number;
  /** Só pede sinal de quem nunca foi atendida. */
  newClientsOnly: boolean;
  /** Só pede sinal quando o serviço custa a partir disso (null = sem mínimo). */
  minPrice: number | null;
  /** Só pede sinal quando a duração é a partir disso, em minutos (null = sem mínimo). */
  minDuration: number | null;
};

export type DepositInput = {
  isNewClient: boolean;
  price: number;
  durationMinutes: number;
};

export type DepositDecision = { required: boolean; amount: number };

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Quanto de sinal este agendamento pede (0 = não pede). */
export function depositFor(settings: DepositSettings, input: DepositInput): DepositDecision {
  if (!settings.enabled) return { required: false, amount: 0 };
  if (settings.newClientsOnly && !input.isNewClient) return { required: false, amount: 0 };
  if (settings.minPrice !== null && input.price < settings.minPrice) return { required: false, amount: 0 };
  if (settings.minDuration !== null && input.durationMinutes < settings.minDuration) return { required: false, amount: 0 };
  const percent = Math.min(Math.max(settings.percent, 1), 100);
  const amount = round2(input.price * percent / 100);
  if (amount <= 0) return { required: false, amount: 0 };
  return { required: true, amount };
}

export type DepositInfo = {
  amount: number;
  pixKey: string | null;
  policy?: string | null;
};

/** O parágrafo do sinal que vai na confirmação (WhatsApp) — idêntico ao SQL. */
export function depositParagraph(d: DepositInfo): string {
  const pix = (d.pixKey ?? "").trim();
  const policy = (d.policy ?? "").trim() || DEFAULT_CANCELLATION_POLICY;
  return (
    `Para confirmar seu horário, envie o sinal de ${formatMoney(d.amount)} via Pix` +
    (pix ? ` (chave: ${pix})` : "") +
    `.\n${policy}`
  );
}
