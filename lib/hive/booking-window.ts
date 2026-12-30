// Janela colada do agendamento pelo link (desenho do Patrick, 30/12/2026;
// ajustes da noite de 30/12: habilitação ativa o link para a cliente e dia
// sem atendimento sempre depende de aprovação).
//
// Regra: pelo link, a cliente só marca imediatamente ANTES ou DEPOIS de um
// atendimento que já existe naquele dia, dentro do horário de trabalho —
// nunca um horário que abra buraco na agenda. Dia sem nenhum atendimento
// NÃO é marcação livre: qualquer horário desse dia (tarde inclusive) vira
// solicitação para a profissional aprovar ou não. A manhã de um dia vazio
// só é oferecida para quem marca direto (habilitada/modo todas/remarcação);
// cliente não habilitada só pede a tarde, também com aprovação.
//
// Geometria pura, sem I/O: a página pública calcula aqui e o banco confere
// de novo na RPC book_online_appointment (migration 0067) — se mudar a
// regra aqui, mude lá também.

import { minutesToTime, type BusinessWindow } from "./schedule";

export type BookingMode = "todas" | "habilitadas";

/** Início da tarde: em dia vazio, a tarde é o período oferecido a todas. */
export const AFTERNOON_START_MINUTES = 12 * 60;

const SLOT_STEP_MINUTES = 15;

export type LinkSlots = {
  /** Horários colados em atendimento existente: marcação direta (ou pedido, se não habilitada). */
  direct: string[];
  /**
   * Tarde de um dia vazio: sempre solicitação com aprovação da profissional,
   * mesmo para cliente habilitada. Vazio quando o dia já tem atendimento.
   */
  emptyDayRequest: string[];
  /**
   * Manhã de um dia vazio, só para quem marca direto solicitar (aprovação).
   * Vazio quando o dia já tem atendimento.
   */
  morningRequest: string[];
  /** O dia não tem nenhum atendimento (só bloqueios não contam). */
  emptyDay: boolean;
};

function overlapsAny(start: number, end: number, ranges: BusinessWindow[]): boolean {
  return ranges.some((r) => start < r.end && end > r.start);
}

/**
 * Horários do link para um dia.
 *
 * - windows: funcionamento resolvido do dia (minutos).
 * - appointments: atendimentos existentes da profissional no dia (âncoras e
 *   ocupação). Pedido aguardando aprovação também ocupa (reserva), mas quem
 *   chama decide se ele ancora — a página passa só atendimentos reais como
 *   âncora via `anchors` quando difere.
 * - blocked: bloqueios de agenda (ocupam, nunca ancoram).
 */
export function computeLinkSlots(params: {
  windows: BusinessWindow[];
  appointments: BusinessWindow[];
  blocked: BusinessWindow[];
  durationMinutes: number;
  /** Âncoras da janela colada; padrão = appointments. */
  anchors?: BusinessWindow[];
  /** Cliente pode solicitar manhã em dia vazio (habilitada/modo todas/remarcação). */
  canRequestMorning: boolean;
}): LinkSlots {
  const { windows, appointments, blocked, durationMinutes, canRequestMorning } = params;
  const anchors = params.anchors ?? appointments;
  const emptyDay = anchors.length === 0;
  if (durationMinutes <= 0) return { direct: [], emptyDayRequest: [], morningRequest: [], emptyDay };

  const occupied = [...appointments, ...blocked];
  const direct: string[] = [];
  const emptyDayRequest: string[] = [];
  const morningRequest: string[] = [];

  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const first = Math.ceil(w.start / SLOT_STEP_MINUTES) * SLOT_STEP_MINUTES;
    for (let t = first; t + durationMinutes <= w.end; t += SLOT_STEP_MINUTES) {
      const end = t + durationMinutes;
      if (overlapsAny(t, end, occupied)) continue;
      if (emptyDay) {
        // Dia vazio nunca é livre: tarde vira solicitação de qualquer
        // cliente com acesso ao link; manhã, só de quem marca direto.
        if (t >= AFTERNOON_START_MINUTES) emptyDayRequest.push(minutesToTime(t));
        else if (canRequestMorning) morningRequest.push(minutesToTime(t));
      } else {
        // Colado: termina quando um atendimento começa, ou começa quando um termina.
        const glued = anchors.some((a) => end === a.start || t === a.end);
        if (glued) direct.push(minutesToTime(t));
      }
    }
  }
  return { direct, emptyDayRequest, morningRequest, emptyDay };
}

/**
 * A cliente marca direto (sem aprovação) em dia com atendimento?
 * Habilitar a cliente no cadastro já ativa o link PARA ELA, mesmo com a
 * chave geral das Configurações desligada (ajuste de 30/12 à noite): quem
 * recebeu o link de habilitação nunca encontra link morto. A chave geral
 * só abre o link para o público (modo "todas" marca direto; modo
 * "habilitadas" pede aprovação). Remarcação liberada marca direto também.
 */
export function canBookDirectly(params: {
  masterEnabled: boolean;
  mode: BookingMode;
  clientAllowed: boolean;
  rebookingGrant: boolean;
}): boolean {
  return (
    params.clientAllowed ||
    params.rebookingGrant ||
    (params.masterEnabled && params.mode === "todas")
  );
}

/**
 * A cliente pode usar o link (marcar direto ou pedir aprovação)?
 * Sem a chave geral, só quem foi habilitada no cadastro ou tem remarcação
 * liberada — o link não abre para o público só porque existe uma habilitada.
 */
export function canUseBookingLink(params: {
  masterEnabled: boolean;
  clientAllowed: boolean;
  rebookingGrant: boolean;
}): boolean {
  return params.masterEnabled || params.clientAllowed || params.rebookingGrant;
}
