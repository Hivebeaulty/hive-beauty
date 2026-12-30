"use client";

import { useCallback, useEffect, useState } from "react";
import { readScreenCache, writeScreenCache } from "@/lib/hive/screen-cache";
import Link from "next/link";
import { subDays, format, startOfWeek, addDays as addDaysFns } from "date-fns";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { getPeriodRange, periodBoundsISO, toSaoPauloDate } from "@/lib/hive/period";
import { greetingForHour } from "@/lib/hive/format";
import { useMoneyFormatter } from "@/components/money-privacy";
import { resolveGreetingName } from "@/lib/hive/display-name";
import { computeClientRelationship, daysLabel, daysUntilNextBirthday, futureAppointmentsFrom, isLapsed } from "@/lib/hive/relationship";
import { dateStrOf, isRebookingDue, rebookingDateLabel } from "@/lib/hive/rebooking";
import { computeWeekGaps, gapsRangeBounds, type GapBlock } from "@/lib/hive/gaps";
import { getBusinessHours } from "@/lib/hive/schedule";
import {
  countActiveClients,
  deriveInicioAppointments,
  inicioAppointmentsWindow,
  type InicioAppointmentRow,
} from "@/lib/hive/inicio-window";
import {
  buildReactivationSuggestions,
  findExistingSuggestion,
  isSuppressedSuggestion,
  type ExistingReactivationRow,
  type LapsedClientInput,
  type ReactivationSuggestion,
} from "@/lib/hive/reactivation";
import { ReactivationSuggestionCard } from "@/components/reactivation-suggestion";
import { shouldShowMorning } from "@/lib/hive/morning";
import { MorningSummary } from "@/components/dashboard/morning-summary";
import { BookingRequestsCard } from "@/components/booking-requests";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton, SkeletonListItem } from "@/components/ui/skeleton";
import { Stat } from "@/components/ui/stat";
import { TodaySummary } from "@/components/dashboard/today-summary";
import { UPCOMING_STATUSES, upcomingWindow } from "@/lib/hive/dashboard";
import { forecastFor, forecastRanges, forecastWindow, type Forecast, type ForecastRow } from "@/lib/hive/forecast";
import { pendingReference } from "@/lib/hive/finance";
import { CalendarPlus, UserPlus, CalendarX, Sparkles, ArrowRight } from "lucide-react";

type PeriodIndicators = {
  atendimentos_realizados: number;
  faturado: number;
  recebido: number;
  despesas: number;
  resultado_caixa: number;
  pendente: number;
  clientes_novas: number;
  clientes_recorrentes: number;
};

type Appointment = {
  id: string;
  scheduled_start: string;
  scheduled_end: string;
  status: string;
  price: number;
  clients: { name: string } | null;
  services: { name: string } | null;
};

type PendingPayment = {
  id: string;
  description: string | null;
  amount: number;
  paid_amount: number | null;
  created_at: string;
  appointment_id: string | null;
  clients: { name: string } | null;
  appointments: { scheduled_start: string; services: { name: string } | { name: string }[] | null } | null;
};

function startOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

type InicioSnapshot = {
  name: string | null;
  today: PeriodIndicators | null;
  month: PeriodIndicators | null;
  appointments: Appointment[];
  pending: PendingPayment[];
  activeClients: number;
  upcomingCount: number;
  overdueCount: number;
  overdueClients: { id: string; name: string }[];
  birthdaysWeekCount: number;
  pendingCount: number;
  birthdaysToday: { id: string; name: string }[];
  firstGapToday: string | null;
  rebookingDue: { id: string; name: string; dateStr: string; avgIntervalDays: number; hasReliableRhythm: boolean; serviceId: string | null }[];
  // Reativação de sumidas (Onda 3, item 1): a sugestão da sumida mais urgente.
  reactivation: { suggestion: ReactivationSuggestion | null; existing: ExistingReactivationRow | null };
  forecast: { hoje: Forecast; semana: Forecast; mes: Forecast } | null;
};

/**
 * Lê todas as páginas de uma consulta (o PostgREST corta em 1.000 linhas).
 * No tamanho atual é uma consulta só; páginas extras só existem se a janela
 * passar de 1.000 agendamentos — sem isso, número da tela cortaria em silêncio.
 */
async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: T[] | null; count: number | null }>
): Promise<T[]> {
  const pageSize = 1000;
  const first = await fetchPage(0, pageSize - 1);
  const rows = [...(first.data ?? [])];
  if (first.count === null || first.count <= rows.length) return rows;
  const starts: number[] = [];
  for (let s = pageSize; s < first.count; s += pageSize) starts.push(s);
  const pages = await Promise.all(starts.map((s) => fetchPage(s, s + pageSize - 1)));
  for (const p of pages) rows.push(...(p.data ?? []));
  return rows;
}

export default function InicioPage() {
  const formatMoney = useMoneyFormatter();
  const { companyId, role } = useCompany();
  const canSeeFinance = role === "owner" || role === "admin";

  // Fase 2 do desempenho: ao voltar para o Início, mostra na hora o que já tinha
  // e atualiza por trás (sem o esqueleto).
  const cacheKey = `inicio:${companyId}`;
  const cached = readScreenCache<InicioSnapshot>(cacheKey);
  const [loading, setLoading] = useState(!cached);
  const [name, setName] = useState<string | null>(cached?.name ?? null);
  const [today, setToday] = useState<PeriodIndicators | null>(cached?.today ?? null);
  const [month, setMonth] = useState<PeriodIndicators | null>(cached?.month ?? null);
  const [appointments, setAppointments] = useState<Appointment[]>(cached?.appointments ?? []);
  const [pending, setPending] = useState<PendingPayment[]>(cached?.pending ?? []);
  const [activeClients, setActiveClients] = useState<number>(cached?.activeClients ?? 0);
  const [upcomingCount, setUpcomingCount] = useState(cached?.upcomingCount ?? 0);
  const [overdueCount, setOverdueCount] = useState(cached?.overdueCount ?? 0);
  const [overdueClients, setOverdueClients] = useState<{ id: string; name: string }[]>(cached?.overdueClients ?? []);
  const [birthdaysWeekCount, setBirthdaysWeekCount] = useState(cached?.birthdaysWeekCount ?? 0);
  const [pendingCount, setPendingCount] = useState(cached?.pendingCount ?? 0);
  const [birthdaysToday, setBirthdaysToday] = useState<{ id: string; name: string }[]>(cached?.birthdaysToday ?? []);
  const [firstGapToday, setFirstGapToday] = useState<string | null>(cached?.firstGapToday ?? null);
  const [rebookingDue, setRebookingDue] = useState<InicioSnapshot["rebookingDue"]>(cached?.rebookingDue ?? []);
  const [reactivation, setReactivation] = useState<InicioSnapshot["reactivation"]>(
    cached?.reactivation ?? { suggestion: null, existing: null }
  );
  const [forecast, setForecast] = useState<InicioSnapshot["forecast"]>(cached?.forecast ?? null);

  const load = useCallback(async () => {
    if (!readScreenCache(cacheKey)) setLoading(true);
    const supabase = createClient();
    const now = new Date();
    const todayStr = format(now, "yyyy-MM-dd");
    const dayStart = startOfDay(now);
    const dayEnd = addDays(dayStart, 1);
    const { start: monthStart, end: monthEnd } = getPeriodRange("mes");
    const activeSinceStr = format(subDays(now, 60), "yyyy-MM-dd");
    const upcoming = upcomingWindow(now);
    const fw = forecastWindow(now);
    const fWin = periodBoundsISO(fw.start, fw.end);
    const weekStart = startOfWeek(now, { weekStartsOn: 1 });
    const nextWeekStart = addDaysFns(weekStart, 7);
    const gapsBounds = gapsRangeBounds(weekStart, 2);
    const futureFrom = futureAppointmentsFrom(now);
    // Desempenho (30/12/2026): UMA janela de agendamentos cobre agenda de
    // hoje, previsão, próximos, futuros e buracos das duas semanas — antes
    // eram 6 consultas sobrepostas de appointments + 2x loadWeekGaps (que
    // repetia horários/agendamentos/bloqueios). Os recortes são derivados em
    // lib/hive/inicio-window.ts com os mesmos filtros de antes; nenhum
    // número da tela muda. Total da tela: 21 -> 12 consultas, em paralelo.
    const apptWindow = inicioAppointmentsWindow([
      fWin.from,
      fWin.to,
      dayStart.toISOString(),
      dayEnd.toISOString(),
      gapsBounds.from,
      gapsBounds.to,
      futureFrom,
      upcoming.from,
      upcoming.to,
    ]);

    // Cada chamada roda com o privilégio de quem está logado — RLS já garante
    // que faturado/recebido/pendente venham zerados para quem não é
    // owner/admin (ver migration 0003), então não precisamos filtrar aqui.
    // Só decidimos o que RENDERIZAR com base no papel (canSeeFinance).
    const [
      session,
      { data: todayInd },
      { data: monthInd },
      { data: pend, count: pendingTotal },
      { data: clientsForRelationship },
      { data: apptsForRelationship },
      windowAppointments,
      futureBeyondWindow,
      businessHours,
      { data: gapBlocks },
      { data: servicesForReactivation },
      { data: existingReactivationRows },
    ] = await Promise.all([
      // Sessão local (sem ida ao servidor de login) + perfil na mesma rodada:
      // antes, o getUser() e depois o perfil somavam duas idas e voltas à tela.
      supabase.auth.getSession().then(async ({ data }) => {
        const user = data.session?.user ?? null;
        if (!user) return { user: null, profile: null };
        const { data: profile } = await supabase.from("profiles").select("display_name, full_name").eq("id", user.id).maybeSingle();
        return { user, profile };
      }),
      supabase.rpc("get_period_indicators", { p_company_id: companyId, p_start: todayStr, p_end: todayStr }),
      supabase.rpc("get_period_indicators", { p_company_id: companyId, p_start: monthStart, p_end: monthEnd }),
      // Pendências: as 3 mais recentes + contagem total na mesma consulta
      // (antes a contagem era uma segunda consulta).
      supabase
        .from("payments")
        .select("id, description, amount, paid_amount, created_at, appointment_id, clients(name), appointments(scheduled_start, services(name))", { count: "exact" })
        .eq("company_id", companyId)
        .in("status", ["pendente", "parcial"])
        .order("created_at", { ascending: false })
        .limit(3),
      // Relacionamento — mesma lógica pura usada em Clientes (nenhuma regra
      // nova inventada aqui, só reaproveitada). last_visit_at entra para
      // contar as clientes ativas daqui, sem consulta de contagem separada.
      supabase
        .from("clients")
        .select("id, name, birth_date, phone_normalized, last_visit_at")
        .eq("company_id", companyId)
        .is("archived_at", null),
      // Histórico concluído completo, campos mínimos: a média de ritmo usa
      // todos os intervalos dela — limitar o período mudaria os números de
      // sumidas/retornos, então esta consulta fica como está.
      supabase.from("appointments").select("client_id, scheduled_start, service_id").eq("company_id", companyId).eq("status", "concluido"),
      // A janela única (ver apptWindow acima).
      fetchAllPages<InicioAppointmentRow>(async (from, to) => {
        const { data, count } = await supabase
          .from("appointments")
          .select("id, client_id, service_id, scheduled_start, scheduled_end, status, price, clients(name), services(name)", { count: "exact" })
          .eq("company_id", companyId)
          .gte("scheduled_start", apptWindow.from)
          .lte("scheduled_start", apptWindow.to)
          .order("scheduled_start")
          .order("id")
          .range(from, to);
        return { data: data as unknown as InicioAppointmentRow[] | null, count };
      }),
      // Quem tem algo agendado DEPOIS da janela também não é sumida (antes:
      // futuros com limit(500) sem ordem, que cortava em silêncio).
      fetchAllPages<{ client_id: string }>(async (from, to) => {
        const { data, count } = await supabase
          .from("appointments")
          .select("client_id", { count: "exact" })
          .eq("company_id", companyId)
          .in("status", [...UPCOMING_STATUSES])
          .gt("scheduled_start", apptWindow.to)
          .order("scheduled_start")
          .order("id")
          .range(from, to);
        return { data: data as { client_id: string }[] | null, count };
      }),
      // Buracos das duas semanas: horários e bloqueios lidos uma vez só; os
      // agendamentos vêm da janela única (computeWeekGaps, sem nova consulta).
      getBusinessHours(supabase, companyId),
      supabase
        .from("blocked_times")
        .select("start_at, end_at")
        .eq("company_id", companyId)
        .lt("start_at", gapsBounds.to)
        .gt("end_at", gapsBounds.from),
      // Reativação de sumidas (Onda 3, item 1): nomes dos serviços e decisões
      // já registradas (aprovar/descartar/enviar). Sem a migration 0063, a
      // última consulta falha e vira lista vazia — a tela segue sem a
      // sugestão, sem quebrar.
      supabase.from("services").select("id, name").eq("company_id", companyId),
      supabase
        .from("reactivation_suggestions")
        .select("id, client_id, suggested_date, suggested_time, service_name, message_text, status")
        .eq("company_id", companyId)
        .in("status", ["aprovada", "enviada", "descartada"])
        .order("created_at", { ascending: false })
        .limit(200),
    ]);

    const derived = deriveInicioAppointments(windowAppointments, futureBeyondWindow, {
      dayStartISO: dayStart.toISOString(),
      dayEndISO: dayEnd.toISOString(),
      forecastFromISO: fWin.from,
      forecastToISO: fWin.to,
      upcomingFromISO: upcoming.from,
      upcomingToISO: upcoming.to,
      futureFromISO: futureFrom,
    });
    const appts = derived.todayAppointments;
    const forecastRows = derived.forecastRows;
    const upcomingTotal = derived.upcomingCount;
    const activeCount = countActiveClients(clientsForRelationship ?? [], activeSinceStr);
    const weekGaps = computeWeekGaps(businessHours, derived.gapAppointments, (gapBlocks as GapBlock[] | null) ?? [], weekStart, undefined, now);
    const nextWeekGaps = computeWeekGaps(businessHours, derived.gapAppointments, (gapBlocks as GapBlock[] | null) ?? [], nextWeekStart, undefined, now);

    const fr = (forecastRows as ForecastRow[] | null) ?? [];
    const r = forecastRanges(now);

    // Saudação: "Como você quer ser chamada?" (profiles.display_name) > 1º nome do
    // perfil > 1º nome do metadado do login (comportamento anterior). Se a coluna
    // ainda não existir, a consulta falha em silêncio e cai no metadado.
    const prof = session.profile as { display_name?: string | null; full_name?: string | null } | null;

    const visitsByClient = new Map<string, string[]>();
    const lastServiceByClient = new Map<string, { at: string; serviceId: string | null }>();
    for (const a of apptsForRelationship ?? []) {
      visitsByClient.set(a.client_id, [...(visitsByClient.get(a.client_id) ?? []), a.scheduled_start]);
      const cur = lastServiceByClient.get(a.client_id);
      if (!cur || a.scheduled_start > cur.at) {
        lastServiceByClient.set(a.client_id, { at: a.scheduled_start, serviceId: a.service_id ?? null });
      }
    }
    const futureBooked = derived.futureBooked;
    const servicesById = new Map<string, string>(
      ((servicesForReactivation as { id: string; name: string }[] | null) ?? []).map((s) => [s.id, s.name])
    );
    let overdue = 0;
    let birthdaysWeek = 0;
    const overdueList: { id: string; name: string }[] = [];
    const birthdaysTodayList: { id: string; name: string }[] = [];
    const rebookingDueList: InicioSnapshot["rebookingDue"] = [];
    const lapsedInputs: LapsedClientInput[] = [];
    for (const c of clientsForRelationship ?? []) {
      const rel = computeClientRelationship(visitsByClient.get(c.id) ?? []);
      if (isLapsed(rel, futureBooked.has(c.id))) {
        overdue += 1;
        overdueList.push({ id: c.id, name: (c as { name: string }).name });
      }
      // Reativação de sumidas (Onda 3, item 1): só quem está sumida COM
      // histórico suficiente e sem nada agendado no futuro.
      if (rel.isOverdue && rel.hasEnoughHistory && !futureBooked.has(c.id)) {
        const last = lastServiceByClient.get(c.id);
        lapsedInputs.push({
          id: c.id,
          name: (c as { name: string }).name,
          phoneNormalized: (c as { phone_normalized?: string | null }).phone_normalized ?? null,
          lastServiceId: last?.serviceId ?? null,
          lastServiceName: last?.serviceId ? (servicesById.get(last.serviceId) ?? null) : null,
          hasFutureAppointment: false,
          rel,
        });
      }
      const days = daysUntilNextBirthday(c.birth_date);
      if (days !== null && days <= 7) birthdaysWeek += 1;
      if (days === 0) birthdaysTodayList.push({ id: c.id, name: (c as { name: string }).name });
      // Reagendamento preditivo (Onda 2, item 4): retorno estimado nos
      // próximos 7 dias, ainda no ritmo (não sumida) e sem nada agendado.
      // Quem já passou do ritmo cai na lista de sumidas, não aqui. Sem ritmo
      // confiável (2 visitas) não há estimativa afirmável — fora da lista.
      if (rel.nextEstimatedDate && !rel.isOverdue && !futureBooked.has(c.id) && rel.avgIntervalDays !== null && rel.hasReliableRhythm) {
        const ds = dateStrOf(rel.nextEstimatedDate);
        if (isRebookingDue(ds, now)) {
          rebookingDueList.push({
            id: c.id,
            name: (c as { name: string }).name,
            dateStr: ds,
            avgIntervalDays: rel.avgIntervalDays,
            hasReliableRhythm: rel.hasReliableRhythm,
            serviceId: lastServiceByClient.get(c.id)?.serviceId ?? null,
          });
        }
      }
    }
    // Primeiro buraco de hoje (Onda 2, item 7): só o que ainda dá pra agendar.
    const todayStrSP = toSaoPauloDate(now.toISOString());
    const firstGapToday = (weekGaps ?? []).find((g) => g.dateStr === todayStrSP)?.firstGap ?? null;

    // Reativação de sumidas (Onda 3, item 1): a mais urgente, com o primeiro
    // buraco livre das próximas duas semanas. Descartada ou já enviada some;
    // aprovada reaparece com o texto para confirmar o envio.
    const allGaps = [...(weekGaps ?? []), ...(nextWeekGaps ?? [])];
    const reactivationRows = (existingReactivationRows ?? []) as ExistingReactivationRow[];
    const reactivationCandidates = buildReactivationSuggestions(lapsedInputs, allGaps, now);
    const reactivationPick =
      reactivationCandidates.find((s) => {
        const row = findExistingSuggestion(reactivationRows, s.clientId, s.slot);
        return !row || row.status === "aprovada";
      }) ?? null;
    const reactivation = {
      suggestion: reactivationPick,
      existing: reactivationPick
        ? findExistingSuggestion(reactivationRows, reactivationPick.clientId, reactivationPick.slot)
        : null,
    };

    const snap: InicioSnapshot = {
      forecast: {
        hoje: forecastFor(fr, r.hoje.start, r.hoje.end),
        semana: forecastFor(fr, r.semana.start, r.semana.end),
        mes: forecastFor(fr, r.mes.start, r.mes.end),
      },
      name: resolveGreetingName({
        displayName: prof?.display_name ?? null,
        profileFullName: prof?.full_name ?? null,
        metadataFullName: session.user?.user_metadata?.full_name as string | undefined,
      }),
      today: (todayInd as unknown as PeriodIndicators[])?.[0] ?? null,
      month: (monthInd as unknown as PeriodIndicators[])?.[0] ?? null,
      appointments: (appts as unknown as Appointment[]) ?? [],
      pending: (pend as unknown as PendingPayment[]) ?? [],
      activeClients: activeCount ?? 0,
      upcomingCount: upcomingTotal ?? 0,
      overdueCount: overdue,
      overdueClients: overdueList,
      birthdaysWeekCount: birthdaysWeek,
      pendingCount: pendingTotal ?? 0,
      birthdaysToday: birthdaysTodayList,
      firstGapToday,
      rebookingDue: rebookingDueList,
      reactivation,
    };
    setForecast(snap.forecast);
    setName(snap.name);
    setToday(snap.today);
    setMonth(snap.month);
    setAppointments(snap.appointments);
    setPending(snap.pending);
    setActiveClients(snap.activeClients);
    setUpcomingCount(snap.upcomingCount);
    setOverdueCount(snap.overdueCount);
    setOverdueClients(snap.overdueClients);
    setBirthdaysWeekCount(snap.birthdaysWeekCount);
    setPendingCount(snap.pendingCount);
    setBirthdaysToday(snap.birthdaysToday);
    setFirstGapToday(snap.firstGapToday);
    setRebookingDue(snap.rebookingDue);
    setReactivation(snap.reactivation);
    writeScreenCache(cacheKey, snap);

    setLoading(false);
  }, [companyId, cacheKey]);

  useEffect(() => {
    load();
  }, [load]);

  const activeAppointments = appointments.filter((a) => a.status !== "cancelado");
  const greeting = greetingForHour(new Date().getHours());
  const dateLabel = new Date().toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "2-digit",
    month: "long",
  });

  return (
    <div className="space-y-6 pb-4">
      {/* Saudação: serifada em itálico, como na Áurea. */}
      <div>
        <h1 className="font-serif text-[26px] italic text-ink-800 sm:text-[30px]">
          {greeting}
          {name ? `, ${name}` : ""}.
        </h1>
        <p className="text-sm text-ink-400">Veja como está o seu negócio hoje.</p>
      </div>

      {/* Acesso rápido às ações mais frequentes (item 15 do briefing) */}
      <div className="flex flex-wrap gap-2">
        <Link href="/agenda/novo">
          <Button size="sm">
            <CalendarPlus className="size-4" />
            Novo agendamento
          </Button>
        </Link>
        <Link href="/clientes/novo">
          <Button variant="secondary" size="sm">
            <UserPlus className="size-4" />
            Nova cliente
          </Button>
        </Link>
      </div>

      {/* No PC os cartões se organizam em duas colunas; no celular é a
          mesma coluna única de sempre (gap = space-y de antes). */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
      {/* HOJE: painel em destaque (indicadores) + agenda do dia ------------------ */}
      <div className="lg:col-span-2">
      <TodaySummary
        loading={loading}
        canSeeFinance={canSeeFinance}
        received={today?.recebido}
        appointmentsToday={activeAppointments.length}
        upcoming={upcomingCount}
        dateLabel={dateLabel}
      />
      </div>

      {/* RESUMO DA MANHÃ (Onda 2, item 7) — só quando há algo a mostrar */}
      {!loading &&
        shouldShowMorning({
          appointmentsToday: activeAppointments.length,
          pendingCount,
          birthdaysToday: birthdaysToday.length,
          firstGap: firstGapToday,
        }) && (
          <div className="lg:col-span-2">
          <MorningSummary
            appointmentsToday={activeAppointments.slice(0, 3).map((a) => ({
              name: a.clients?.name ?? "Cliente",
              time: new Date(a.scheduled_start).toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "America/Sao_Paulo",
              }),
            }))}
            appointmentsTodayTotal={activeAppointments.length}
            todayRevenue={activeAppointments.reduce((s, a) => s + Number(a.price), 0)}
            pendingCount={pendingCount}
            birthdaysToday={birthdaysToday}
            firstGapLabel={firstGapToday ? `hoje às ${firstGapToday}` : null}
          />
          </div>
        )}

      {/* Pedidos pelo link aguardando aprovação — só aparece quando há pedido */}
      <div className="lg:col-span-2">
        <BookingRequestsCard companyId={companyId} />
      </div>

      <Card>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink-700">Agenda de hoje</h2>
          {activeAppointments.length > 0 && (
            <Link href="/agenda" className="text-xs font-medium text-ink-500 hover:text-ink-800">
              Ver agenda
            </Link>
          )}
        </div>
        <div className="space-y-1">
          {loading ? (
            <>
              <SkeletonListItem />
              <SkeletonListItem />
            </>
          ) : activeAppointments.length === 0 ? (
            <EmptyState
              art
              icon={CalendarX}
              title="Nenhum atendimento hoje"
              description="Aproveite para organizar a agenda dos próximos dias."
              action={
                <Link href="/agenda/novo">
                  <Button variant="accent" size="sm" className="rounded-full px-5">
                    Criar agendamento
                  </Button>
                </Link>
              }
            />
          ) : (
            activeAppointments.slice(0, 5).map((a) => (
              <Link
                key={a.id}
                href={`/agenda/${a.id}`}
                className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-sand/60"
              >
                <div className="w-12 shrink-0 font-serif text-[15px] font-medium tabular-nums text-ink-800">
                  {new Date(a.scheduled_start).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                </div>
                <div className="min-w-0 flex-1 border-l border-sand-200 pl-3">
                  <p className="truncate text-sm font-medium text-ink-800">{a.clients?.name}</p>
                  <p className="truncate text-xs text-ink-400">{a.services?.name}</p>
                </div>
                <StatusBadge status={a.status} />
              </Link>
            ))
          )}
        </div>

        {activeAppointments.length > 5 && (
          <Link
            href="/agenda"
            className="mt-3 flex items-center justify-center gap-1 border-t border-ink-100 pt-3 text-sm font-medium text-ink-600 hover:text-ink-800"
          >
            Ver agenda completa <ArrowRight className="size-3.5" />
          </Link>
        )}
      </Card>

      {/* PREVISÃO DE FATURAMENTO ------------------------------------------- */}
      {canSeeFinance && (
        <Card data-testid="forecast-card">
          <h2 className="text-sm font-semibold text-ink-700">Previsão de faturamento</h2>
          <p className="mb-3 mt-1 text-xs text-ink-400">O que já foi atendido somado ao que está agendado.</p>
          {loading || !forecast ? (
            <div className="space-y-3">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : (
            <ul className="divide-y divide-ink-100">
              {([
                ["Hoje", forecast.hoje],
                ["Esta semana", forecast.semana],
                ["Este mês", forecast.mes],
              ] as const).map(([label, f]) => (
                <li key={label} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink-700">{label}</p>
                    <p className="text-xs text-ink-400">
                      {formatMoney(f.realizado)} realizado · {formatMoney(f.agendado)} agendado
                    </p>
                  </div>
                  <p className="shrink-0 whitespace-nowrap font-serif text-lg font-medium tabular-nums text-gold-700">{formatMoney(f.previsto)}</p>
                </li>
              ))}
            </ul>
          )}
          <Link href="/financeiro" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-ink-500 hover:text-ink-700">
            Ver no Financeiro <ArrowRight className="size-3.5" />
          </Link>
        </Card>
      )}

      {/* NEGÓCIO (mês) ----------------------------------------------------- */}
      <Card>
        <h2 className="mb-4 text-sm font-semibold text-ink-700">Negócio no mês</h2>
        {loading ? (
          <div className="grid grid-cols-2 gap-4">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-[minmax(0,1.8fr)_repeat(3,minmax(0,1fr))]">
            {canSeeFinance && (
              <Stat size="sm" accent value={formatMoney(month?.recebido)} label="Recebido" className="col-span-2 sm:col-span-1" />
            )}
            <Stat size="sm" value={month?.atendimentos_realizados ?? 0} label="Atendimentos" />
            <Stat size="sm" value={activeClients} label="Clientes ativas" />
            <Stat size="sm" value={month?.clientes_novas ?? 0} label="Clientes novas" />
          </div>
        )}
      </Card>

      {/* PENDÊNCIAS --------------------------------------------------------- */}
      {canSeeFinance && !loading && pending.length > 0 && (
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink-700">Pendências</h2>
            <Link href="/financeiro" className="text-xs font-medium text-ink-500 hover:text-ink-800">
              Ver tudo
            </Link>
          </div>
          <div className="space-y-1">
            {pending.map((p) => {
              const ref = pendingReference(p);
              return (
                <Link
                  key={p.id}
                  href={`/financeiro/receitas/${p.id}`}
                  className="flex items-center justify-between gap-3 rounded-md py-2 transition-colors hover:bg-ink-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink-800">{p.clients?.name ?? p.description ?? "Recebimento"}</span>
                    <span className="block truncate text-xs text-ink-400">
                      {ref.date} · {ref.origin}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold text-warning">
                    {formatMoney(Number(p.amount) - Number(p.paid_amount ?? 0))}
                  </span>
                </Link>
              );
            })}
          </div>
        </Card>
      )}

      {/* RELACIONAMENTO ------------------------------------------------- */}
      {!loading && (overdueCount > 0 || birthdaysWeekCount > 0) && (
        <Card>
          <h2 className="mb-4 text-sm font-semibold text-ink-700">Relacionamento</h2>
          <div className="space-y-4">
            {overdueCount > 0 && (
              <div>
                <p className="text-sm text-ink-700">
                  <span className="font-semibold text-wine-500">{overdueCount}</span> sem retorno recente
                </p>
                <div className="mt-1.5 space-y-1">
                  {overdueClients.slice(0, 3).map((c) => (
                    <Link
                      key={c.id}
                      href={`/clientes/${c.id}`}
                      className="flex items-center justify-between gap-2 rounded-md py-1 text-sm text-ink-700 hover:bg-sand/60"
                    >
                      <span className="truncate font-medium">{c.name}</span>
                      <span className="shrink-0 text-xs font-medium text-ink-500">Ver ficha</span>
                    </Link>
                  ))}
                  {overdueClients.length > 3 && (
                    <p className="text-xs text-ink-400">e mais {overdueClients.length - 3}...</p>
                  )}
                </div>
                <Link href="/clientes?segmento=sumidas" className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-ink-500 hover:text-ink-800">
                  Ver todas as sumidas <ArrowRight className="size-3.5" />
                </Link>
                {reactivation.suggestion && (
                  <div className="mt-3 border-t border-ink-100 pt-3">
                    <p className="mb-2 text-xs font-medium text-ink-500">Sugestão de reativação</p>
                    <ReactivationSuggestionCard
                      suggestion={reactivation.suggestion}
                      existing={reactivation.existing}
                      companyId={companyId}
                      onDone={load}
                    />
                  </div>
                )}
              </div>
            )}
            {birthdaysWeekCount > 0 && (
              <Link href="/clientes?segmento=aniversariantes" className="block rounded-md transition-colors hover:bg-sand/60">
                <Stat size="sm" value={birthdaysWeekCount} label={`aniversário${birthdaysWeekCount !== 1 ? "s" : ""} esta semana`} />
              </Link>
            )}
          </div>
        </Card>
      )}

      {/* PRÓXIMOS RETORNOS (Onda 2, item 4) — só quando há retorno estimado perto */}
      {!loading && rebookingDue.length > 0 && (
        <Card>
          <h2 className="mb-1 text-sm font-semibold text-ink-700">Próximos retornos</h2>
          <p className="mb-3 text-xs text-ink-400">Pelo ritmo de cada cliente — agende antes que vire sumida.</p>
          <div className="space-y-1">
            {rebookingDue.slice(0, 3).map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 rounded-md py-1.5">
                <Link href={`/clientes/${r.id}`} className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink-800">{r.name}</span>
                  <span className="block truncate text-xs text-ink-400">
                    retorno em {rebookingDateLabel(r.dateStr)}
                    {r.hasReliableRhythm ? ` · a cada ${daysLabel(r.avgIntervalDays)}` : ""}
                  </span>
                </Link>
                <Link
                  href={`/agenda/novo?cliente=${r.id}${r.serviceId ? `&servico=${r.serviceId}` : ""}&data=${r.dateStr}`}
                >
                  <Button size="sm" variant="secondary">
                    Agendar
                  </Button>
                </Link>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Empresa nova / dia tranquilo — evita sensação de tela "vazia" */}
      {!loading && activeAppointments.length === 0 && (month?.atendimentos_realizados ?? 0) === 0 && (
        <div className="flex items-center gap-2.5 rounded-lg border border-dashed border-ink-200 px-4 py-3 text-sm text-ink-500 lg:col-span-2">
          <Sparkles className="size-4 shrink-0 text-gold-500" />
          Comece agendando o primeiro atendimento do mês.
        </div>
      )}
      </div>
    </div>
  );
}
