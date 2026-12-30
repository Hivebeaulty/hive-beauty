// Textos novos do agendamento pelo link (30/12/2026) — para aprovação do
// Patrick no PR. Espelhados nas migrations 0066/0067 (o envio é do banco,
// pela fila do WhatsApp da profissional); se mudar aqui, mude lá.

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

/** Eventos do link que avisam a profissional (app + WhatsApp do negócio). */
export type ProfessionalNotificationKind = "marcacao_link" | "pedido_aprovacao" | "remarcacao_link";

/** Título curto da notificação dentro da Sócia (sino). */
export function professionalNotificationTitle(kind: ProfessionalNotificationKind): string {
  switch (kind) {
    case "pedido_aprovacao":
      return "Pedido pelo link aguardando você";
    case "remarcacao_link":
      return "Remarcação pelo link";
    default:
      return "Nova marcação pelo link";
  }
}

/** Corpo da notificação dentro da Sócia. */
export function professionalNotificationBody(params: {
  kind: ProfessionalNotificationKind;
  clientName: string;
  serviceName: string;
  whenLabel: string; // "quarta-feira (07/01), às 09:00"
}): string {
  const quem = params.clientName.trim() || "Uma cliente";
  const servico = params.serviceName.trim();
  const oQue = servico ? `${quem} · ${servico}` : quem;
  switch (params.kind) {
    case "pedido_aprovacao":
      return `${oQue} pediu ${params.whenLabel} pelo link. O horário está reservado: aprove ou recuse.`;
    case "remarcacao_link":
      return `${oQue} remarcou pelo link para ${params.whenLabel}. Já está na sua agenda.`;
    default:
      return `${oQue} marcou pelo link para ${params.whenLabel}. Já está na sua agenda.`;
  }
}

/** Aviso no WhatsApp do negócio para a profissional (mesmo evento do sino). */
export function professionalWhatsAppMessage(params: {
  kind: ProfessionalNotificationKind;
  clientName: string;
  serviceName: string;
  whenLabel: string;
}): string {
  const title = professionalNotificationTitle(params.kind);
  const body = professionalNotificationBody(params);
  const fecho =
    params.kind === "pedido_aprovacao"
      ? "É só abrir a Sócia para aprovar ou recusar."
      : "É só abrir a Sócia para ver na agenda.";
  return [`🔔 ${title}`, "", body, fecho].join("\n");
}
