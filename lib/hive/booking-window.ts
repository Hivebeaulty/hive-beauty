// Janela colada do agendamento pelo link (desenho do Patrick, 30/12/2026).
//
// Regra: pelo link, a cliente só marca imediatamente ANTES ou DEPOIS de um
// atendimento que já existe naquele dia, dentro do horário de trabalho —
// nunca um horário que abra buraco na agenda. Dia sem nenhum atendimento
// abre o período da tarde para marcação direta; a manhã desse dia só entra
// como SOLICITAÇÃO de cliente habilitada (a profissional aprova ou não).
//
// Geometria pura, sem I/O: a página pública calcula aqui e o banco confere
// de novo na RPC book_online_appointment (migration 0066) — se mudar a
// regra aqui, mude lá também.

import { minutesToTime, type BusinessWindow } from "./schedule";

export type BookingMode = "todas" | "habilitadas";

/** Início da tarde: dia vazio abre daqui em diante. */
export const AFTERNOON_START_MINUTES = 12 * 60;

const SLOT_STEP_MINUTES = 15;

export type LinkSlots = {
  /** Horários que a cliente pode marcar direto (ou pedir, se não habilitada). */
  direct: string[];
  /**
   * Horários de manhã de um dia vazio, só para cliente habilitada solicitar
   * (depende de aprovação). Vazio quando o dia já tem atendimento.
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
  if (durationMinutes <= 0) return { direct: [], morningRequest: [], emptyDay };

  const occupied = [...appointments, ...blocked];
  const direct: string[] = [];
  const morningRequest: string[] = [];

  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const first = Math.ceil(w.start / SLOT_STEP_MINUTES) * SLOT_STEP_MINUTES;
    for (let t = first; t + durationMinutes <= w.end; t += SLOT_STEP_MINUTES) {
      const end = t + durationMinutes;
      if (overlapsAny(t, end, occupied)) continue;
      if (emptyDay) {
        if (t >= AFTERNOON_START_MINUTES) direct.push(minutesToTime(t));
        else if (canRequestMorning) morningRequest.push(minutesToTime(t));
      } else {
        // Colado: termina quando um atendimento começa, ou começa quando um termina.
        const glued = anchors.some((a) => end === a.start || t === a.end);
        if (glued) direct.push(minutesToTime(t));
      }
    }
  }
  return { direct, morningRequest, emptyDay };
}

/** A cliente marca direto? Modo "todas", habilitada no cadastro ou remarcação liberada. */
export function canBookDirectly(params: {
  mode: BookingMode;
  clientAllowed: boolean;
  rebookingGrant: boolean;
}): boolean {
  return params.mode === "todas" || params.clientAllowed || params.rebookingGrant;
}
