// ---------------------------------------------------------------------------
// INÍCIO — uma janela de agendamentos, vários recortes (desempenho, 30/12/2026).
//
// Antes, a tela fazia consultas separadas e sobrepostas de `appointments`
// (agenda de hoje, previsão, próximos, futuros e os buracos de duas semanas),
// cada uma uma ida e volta Brasil→Supabase (EUA). Agora ela carrega UMA janela
// que cobre todos esses recortes e deriva cada um aqui, com EXATAMENTE os
// mesmos filtros que cada consulta antiga aplicava no banco — nenhum número
// da tela muda (equivalência coberta em tests/inicio-window.test.cjs).
// ---------------------------------------------------------------------------
import { FORECAST_STATUSES, type ForecastRow } from "./forecast";
import { UPCOMING_STATUSES } from "./dashboard";
import type { GapAppointment } from "./gaps";

export type InicioAppointmentRow = {
  id: string;
  client_id: string;
  service_id: string | null;
  scheduled_start: string;
  scheduled_end: string;
  status: string;
  price: number;
  clients: { name: string } | null;
  services: { name: string } | null;
};

/** Janela única [from, to] que cobre todos os limites ISO passados. */
export function inicioAppointmentsWindow(boundsISO: string[]): { from: string; to: string } {
  let from = boundsISO[0];
  let to = boundsISO[0];
  for (const b of boundsISO) {
    if (Date.parse(b) < Date.parse(from)) from = b;
    if (Date.parse(b) > Date.parse(to)) to = b;
  }
  return { from, to };
}

export type InicioDeriveOptions = {
  /** Agenda de hoje: [dayStart, dayEnd) no relógio do aparelho, como antes. */
  dayStartISO: string;
  dayEndISO: string;
  /** Previsão: limites inclusivos da janela de previsão, como antes. */
  forecastFromISO: string;
  forecastToISO: string;
  /** Próximos: (agora, agora + 7 dias), como antes. */
  upcomingFromISO: string;
  upcomingToISO: string;
  /** Futuro que tira da sumida: de hoje (Brasília) em diante, como antes. */
  futureFromISO: string;
};

export type InicioDerived = {
  todayAppointments: InicioAppointmentRow[];
  forecastRows: ForecastRow[];
  upcomingCount: number;
  /** Clientes com algo agendado de hoje em diante (janela + além dela). */
  futureBooked: Set<string>;
  /** Recorte dos buracos: sem cancelados nem faltas, como antes. */
  gapAppointments: GapAppointment[];
};

/**
 * Deriva os recortes do Início da janela única. `futureBeyondWindow` são os
 * agendados/confirmados depois do fim da janela (só client_id): quem tem
 * horário marcado daqui a meses continua não sendo sumida, como antes.
 */
export function deriveInicioAppointments(
  rows: InicioAppointmentRow[],
  futureBeyondWindow: { client_id: string }[],
  opts: InicioDeriveOptions
): InicioDerived {
  const dayStart = Date.parse(opts.dayStartISO);
  const dayEnd = Date.parse(opts.dayEndISO);
  const forecastFrom = Date.parse(opts.forecastFromISO);
  const forecastTo = Date.parse(opts.forecastToISO);
  const upcomingFrom = Date.parse(opts.upcomingFromISO);
  const upcomingTo = Date.parse(opts.upcomingToISO);
  const futureFrom = Date.parse(opts.futureFromISO);
  const forecastStatuses = new Set<string>(FORECAST_STATUSES);
  const upcomingStatuses = new Set<string>(UPCOMING_STATUSES);

  const todayAppointments: InicioAppointmentRow[] = [];
  const forecastRows: ForecastRow[] = [];
  const gapAppointments: GapAppointment[] = [];
  const futureBooked = new Set<string>(futureBeyondWindow.map((a) => a.client_id));
  let upcomingCount = 0;

  for (const r of rows) {
    const t = Date.parse(r.scheduled_start);
    if (t >= dayStart && t < dayEnd) todayAppointments.push(r);
    if (forecastStatuses.has(r.status) && t >= forecastFrom && t <= forecastTo) {
      forecastRows.push({ price: r.price, status: r.status, scheduled_start: r.scheduled_start });
    }
    if (upcomingStatuses.has(r.status)) {
      if (t > upcomingFrom && t < upcomingTo) upcomingCount += 1;
      if (t >= futureFrom) futureBooked.add(r.client_id);
    }
    if (r.status !== "cancelado" && r.status !== "nao_compareceu") {
      gapAppointments.push({ scheduled_start: r.scheduled_start, scheduled_end: r.scheduled_end });
    }
  }

  return { todayAppointments, forecastRows, upcomingCount, futureBooked, gapAppointments };
}

/**
 * Clientes ativas (última visita nos últimos 60 dias) a partir da lista de
 * clientes não arquivadas que a tela já carrega — antes era uma consulta de
 * contagem separada. last_visit_at é `date` (AAAA-MM-DD): a comparação de
 * texto é a mesma que o banco fazia com gte.
 */
export function countActiveClients(
  clients: { last_visit_at?: string | null }[],
  activeSinceStr: string
): number {
  return clients.filter((c) => c.last_visit_at !== null && c.last_visit_at !== undefined && c.last_visit_at >= activeSinceStr).length;
}
