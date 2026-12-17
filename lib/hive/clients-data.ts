// Carrega as clientes de uma empresa já com os dados de relacionamento
// (frequência, aniversário, segmentos). Usado pela lista de Clientes e pela
// Central de comunicação, para os dois sempre contarem a mesma coisa.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  computeClientRelationship,
  classifySegments,
  daysUntilNextBirthday,
  futureAppointmentsFrom,
  FUTURE_APPOINTMENT_STATUSES,
  isLapsed,
  type ClientSegment,
} from "./relationship";
import type { CommStatus } from "./communication";

export type ClientRow = {
  id: string;
  name: string;
  phone: string | null;
  phone_normalized: string | null;
  last_visit_at: string | null;
  birth_date: string | null;
  archived_at: string | null;
  comm_status: CommStatus;
  count: number;
  // Sumida de verdade: passou do tempo esperado E sem agendamento futuro
  // ativo (quem tem horário marcado não é sumida).
  isOverdue: boolean;
  hasFutureAppointment: boolean;
  daysToBirthday: number | null;
  segments: ClientSegment[];
  // Reativação de sumidas (Onda 3, item 1): ritmo e último serviço, para a
  // sugestão sem precisar de outra consulta por cliente.
  avgIntervalDays: number | null;
  hasReliableRhythm: boolean;
  daysSinceLastVisit: number | null;
  lastServiceId: string | null;
  lastServiceName: string | null;
};

type RawClient = Omit<
  ClientRow,
  "count" | "isOverdue" | "hasFutureAppointment" | "daysToBirthday" | "segments" | "avgIntervalDays" | "hasReliableRhythm" | "daysSinceLastVisit" | "lastServiceId" | "lastServiceName"
>;

export async function loadClientRows(
  supabase: SupabaseClient,
  companyId: string
): Promise<{ rows: ClientRow[]; failed: boolean }> {
  const [clientsRes, apptsRes, servicesRes, futureRes] = await Promise.all([
    supabase
      .from("clients")
      .select("id, name, phone, phone_normalized, last_visit_at, birth_date, archived_at, comm_status")
      .eq("company_id", companyId)
      .order("name"),
    // Só client_id + data + serviço: o suficiente para calcular a frequência e
    // o último serviço de cada cliente sem trazer o histórico inteiro.
    supabase
      .from("appointments")
      .select("client_id, scheduled_start, service_id")
      .eq("company_id", companyId)
      .eq("status", "concluido"),
    supabase.from("services").select("id, name").eq("company_id", companyId),
    // Quem já tem atendimento marcado (hoje em diante, ativo) não é sumida.
    supabase
      .from("appointments")
      .select("client_id")
      .eq("company_id", companyId)
      .in("status", [...FUTURE_APPOINTMENT_STATUSES])
      .gte("scheduled_start", futureAppointmentsFrom()),
  ]);

  if (clientsRes.error || apptsRes.error || servicesRes.error || futureRes.error) return { rows: [], failed: true };
  const futureBooked = new Set(((futureRes.data as { client_id: string }[] | null) ?? []).map((a) => a.client_id));

  const servicesById = new Map<string, string>(
    ((servicesRes.data as { id: string; name: string }[] | null) ?? []).map((s) => [s.id, s.name])
  );
  const visitsByClient = new Map<string, string[]>();
  const lastServiceByClient = new Map<string, { at: string; serviceId: string | null }>();
  for (const a of apptsRes.data ?? []) {
    const list = visitsByClient.get(a.client_id);
    if (list) list.push(a.scheduled_start);
    else visitsByClient.set(a.client_id, [a.scheduled_start]);
    const cur = lastServiceByClient.get(a.client_id);
    if (!cur || a.scheduled_start > cur.at) {
      lastServiceByClient.set(a.client_id, { at: a.scheduled_start, serviceId: a.service_id ?? null });
    }
  }

  const rows = ((clientsRes.data ?? []) as RawClient[]).map((c) => {
    const rel = computeClientRelationship(visitsByClient.get(c.id) ?? []);
    const daysToBirthday = daysUntilNextBirthday(c.birth_date);
    const last = lastServiceByClient.get(c.id);
    const hasFutureAppointment = futureBooked.has(c.id);
    return {
      ...c,
      count: rel.visitCount,
      isOverdue: isLapsed(rel, hasFutureAppointment),
      hasFutureAppointment,
      daysToBirthday,
      segments: classifySegments(rel, daysToBirthday, hasFutureAppointment),
      avgIntervalDays: rel.avgIntervalDays,
      hasReliableRhythm: rel.hasReliableRhythm,
      daysSinceLastVisit: rel.daysSinceLastVisit,
      lastServiceId: last?.serviceId ?? null,
      lastServiceName: last?.serviceId ? (servicesById.get(last.serviceId) ?? null) : null,
    };
  });

  return { rows, failed: false };
}
