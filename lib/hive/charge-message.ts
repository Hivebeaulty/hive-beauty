// ---------------------------------------------------------------------------
// Cobrança de pendência e de sinal via WhatsApp (Onda 1) — textos e chaves.
// Envio pela fila (wa_send_message); erros do banco viram texto de tela com
// sendErrorMessage de lib/hive/upcoming-message.ts.
// ---------------------------------------------------------------------------
import { firstName, formatMoney } from "./format";

const TZ = "America/Sao_Paulo";

/** Dia no fuso do negócio, "2026-12-10". */
function businessYmd(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function hash(str: string): string {
  let h = 0;
  for (let k = 0; k < str.length; k++) h = (h * 31 + str.charCodeAt(k)) >>> 0;
  return h.toString(36);
}

/** "Oi, Ana! Passando para lembrar do valor de R$ 90,00 (Manutenção em 16/10)..." */
export function buildChargeMessage(i: {
  clientName: string;
  amount: number;
  origin: string;
  pixKey: string;
}): string {
  const nome = firstName(i.clientName);
  const oi = nome ? `Oi, ${nome}, tudo bem?` : "Oi, tudo bem?";
  const origin = i.origin.trim();
  return (
    `${oi}\n\n` +
    `Passando para lembrar do valor de ${formatMoney(i.amount)}${origin ? ` (${origin})` : ""}.\n` +
    `Você pode pagar via Pix, chave: ${i.pixKey.trim()}.\n\n` +
    `Qualquer dúvida, é só me chamar por aqui. Obrigada!`
  );
}

/** Mesma pendência + mesmo texto + mesmo dia => mesma chave: cobrar duas vezes
 *  no mesmo dia não manda a mensagem duas vezes. */
export function chargeSendKey(paymentId: string, body: string, now: Date = new Date()): string {
  return `charge:${paymentId}:${businessYmd(now)}:${hash(body.trim())}`;
}

/** "Oi, Ana! Para confirmar seu horário de Manutenção..." — cobrança do sinal. */
export function buildDepositChargeMessage(i: {
  clientName: string;
  amount: number;
  serviceName: string;
  pixKey: string;
  policy?: string | null;
}): string {
  const nome = firstName(i.clientName);
  const oi = nome ? `Oi, ${nome}, tudo bem?` : "Oi, tudo bem?";
  const svc = i.serviceName.trim();
  return (
    `${oi}\n\n` +
    `Para confirmar seu horário${svc ? ` de ${svc}` : ""}, envie o sinal de ${formatMoney(i.amount)} via Pix, chave: ${i.pixKey.trim()}.\n` +
    `${(i.policy ?? "").trim() || "Cancelamento gratuito até 24h antes. Depois disso, o sinal não é devolvido."}\n\n` +
    `Qualquer dúvida, é só me chamar por aqui. Obrigada!`
  );
}

/** Mesmo atendimento + mesmo dia => mesma chave. */
export function depositChargeSendKey(appointmentId: string, now: Date = new Date()): string {
  return `deposit-charge:${appointmentId}:${businessYmd(now)}`;
}
