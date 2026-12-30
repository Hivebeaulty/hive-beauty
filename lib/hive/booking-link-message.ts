// Textos novos do agendamento pelo link (30/12/2026) — para aprovação do
// Patrick no PR. Espelhados na migration 0066 (o envio é do banco, pela fila
// do WhatsApp da profissional); se mudar aqui, mude lá.

import { firstName } from "./format";

/** Ao habilitar a cliente no cadastro: ela recebe o link e a orientação. */
export function bookingEnabledMessage(params: {
  clientName: string;
  companyName: string;
  link: string;
}): string {
  const nome = firstName(params.clientName);
  const oi = nome ? `Oi, ${nome}!` : "Oi!";
  return [
    oi,
    "",
    `Agora você pode agendar seu horário sozinha aqui na ${params.companyName}, pelo link:`,
    params.link,
    "",
    "É só escolher o serviço, o dia e um dos horários disponíveis. A confirmação chega aqui no seu WhatsApp. 💕",
  ].join("\n");
}

/** Parágrafo acrescentado ao aviso de cancelamento feito pela profissional. */
export function rebookingParagraph(link: string): string {
  return [
    "Se quiser, você mesma pode remarcar pelo link — é só escolher um dos horários disponíveis:",
    link,
  ].join("\n");
}

/** Pedido pelo link recusado pela profissional. */
export function bookingRejectedMessage(params: {
  clientName: string;
  whenLabel: string; // "quarta-feira (07/01), às 09:00"
  link: string | null;
}): string {
  const nome = firstName(params.clientName);
  const oi = nome ? `Oi, ${nome}!` : "Oi!";
  const lines = [
    oi,
    "",
    `Não consegui confirmar o horário que você pediu pelo link (${params.whenLabel}).`,
  ];
  if (params.link) {
    lines.push(`Se quiser, escolha outro horário disponível por aqui: ${params.link}`);
  } else {
    lines.push("Me chama por aqui que a gente encontra outro horário pra você.");
  }
  return lines.join("\n");
}
