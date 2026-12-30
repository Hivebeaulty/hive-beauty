import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Avatar } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { Badge } from "@/components/ui/badge";
import { formatMoney, whatsappLink, formatDateOnly } from "@/lib/hive/format";
import { phoneDisplay } from "@/lib/hive/phone";
import { COMM_STATUS_LABEL, type CommStatus } from "@/lib/hive/communication";
import { ClienteRemover } from "@/components/cliente-remover";
import { ClienteAgendamentoLink } from "@/components/cliente-agendamento-link";
import { ClienteProximosEnviar } from "@/components/cliente-proximos-enviar";
import { splitAppointments, appointmentServicesLabel } from "@/lib/hive/upcoming-message";

// Este é um Server Component: na Vercel o fuso do servidor é UTC. Todo horário
// formatado aqui precisa dizer o fuso do negócio, senão o histórico mostra
// atendimentos 3h adiantados e datas viradas perto da meia-noite.
const TZ = "America/Sao_Paulo";
import { computeClientRelationship, daysUntilNextBirthday, birthdayLabel, rhythmLabel, daysWithoutReturnLabel, futureAppointmentsFrom, FUTURE_APPOINTMENT_STATUSES, isLapsed } from "@/lib/hive/relationship";
import {
  Phone,
  Instagram,
  Cake,
  Pencil,
  CalendarPlus,
  ChevronLeft,
  Scissors,
  XCircle,
  UserX,
  MessageCircle,
  Repeat,
  Clock,
  AlertCircle,
  Archive,
  CalendarClock,
} from "lucide-react";

type TimelineEntry = {
  key: string;
  date: string;
  kind: "agendamento" | "pagamento";
  title: string;
  subtitle: string;
  href?: string;
  status?: string;
  paymentTone?: "success" | "warning" | "neutral";
  paymentLabel?: string;
  amountLabel?: string;
};

export default async function ClientePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: client } = await supabase.from("clients").select("*").eq("id", id).maybeSingle();
  if (!client) notFound();

  const { data: appointments } = await supabase
    .from("appointments")
    .select("id, scheduled_start, status, price, professional_member_id, services(name), appointment_extra_services(position, services(name))")
    .eq("client_id", id)
    .order("scheduled_start", { ascending: false });

  // RLS: quem não tem acesso ao financeiro recebe lista vazia aqui — a
  // timeline simplesmente não mostra pagamentos, sem erro (igual já era).
  const { data: payments } = await supabase
    .from("payments")
    .select("id, created_at, amount, paid_amount, status, method, appointment_id")
    .eq("client_id", id)
    .order("created_at", { ascending: false });

  // Nomes das profissionais pra aparecer no histórico — mesma função
  // security-definer já usada na Agenda (migration 0005), nada novo aqui.
  const { data: memberNames } = await supabase.rpc("get_company_member_names", {
    p_company_id: client.company_id,
  });
  const nameById = new Map<string, string>(
    ((memberNames as { member_id: string; full_name: string }[]) ?? []).map((n) => [n.member_id, n.full_name])
  );

  // Serviço principal + adicionais (0033), na ordem gravada: "Manicure e Pedicure".
  type Named = { name: string } | { name: string }[] | null;
  const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name : s?.name);
  const servicesOf = (a: NonNullable<typeof appointments>[number]) =>
    appointmentServicesLabel(
      nameOf(a.services as Named),
      ((a.appointment_extra_services ?? []) as { position: number | null; services: Named }[]).map((e) => ({
        position: e.position,
        name: nameOf(e.services),
      }))
    );
  // Próximos (agendado/confirmado, de agora em diante) x histórico (todo o resto).
  const { upcoming, past } = splitAppointments(appointments ?? []);
  const fmtWhen = (iso: string) =>
    new Date(iso).toLocaleString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: TZ });

  const concluded = appointments?.filter((a) => a.status === "concluido") ?? [];
  const totalGasto = concluded.reduce((sum, a) => sum + Number(a.price), 0);
  const cancelamentos = appointments?.filter((a) => a.status === "cancelado").length ?? 0;
  const faltas = appointments?.filter((a) => a.status === "nao_compareceu").length ?? 0;

  const serviceCounts = new Map<string, number>();
  for (const a of concluded) {
    const svc = Array.isArray(a.services) ? a.services[0]?.name : (a.services as { name: string } | null)?.name;
    if (svc) serviceCounts.set(svc, (serviceCounts.get(svc) ?? 0) + 1);
  }
  const topService = [...serviceCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

  const relationship = computeClientRelationship(concluded.map((a) => a.scheduled_start));
  // Quem já tem atendimento marcado (hoje em diante, ativo) não é sumida.
  const hasFutureAppointment = (appointments ?? []).some(
    (a) =>
      (FUTURE_APPOINTMENT_STATUSES as readonly string[]).includes(a.status) &&
      a.scheduled_start >= futureAppointmentsFrom()
  );
  const lapsed = isLapsed(relationship, hasFutureAppointment);
  const daysToBirthday = daysUntilNextBirthday(client.birth_date);
  const waLink = whatsappLink(client.phone, client.phone_normalized);
  const phoneText = phoneDisplay(client.phone, client.phone_normalized);
  const isArchived = !!client.archived_at;
  const commStatus = (client.comm_status ?? "unknown") as CommStatus;

  const timeline: TimelineEntry[] = [
    ...past.map((a): TimelineEntry => {
      const svc = servicesOf(a);
      const prof = nameById.get(a.professional_member_id);
      return {
        key: `appt-${a.id}`,
        date: a.scheduled_start,
        kind: "agendamento",
        title: svc || "Atendimento",
        subtitle: [
          new Date(a.scheduled_start).toLocaleString("pt-BR", {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            timeZone: TZ,
          }),
          prof,
        ]
          .filter(Boolean)
          .join(" · "),
        status: a.status,
        amountLabel: formatMoney(a.price),
        href: `/agenda/${a.id}`,
      };
    }),
    // Pagamento vinculado visualmente ao atendimento que o gerou: a linha
    // mostra "ref. atendimento de <data> — <serviço>" e abre o atendimento.
    ...(payments ?? []).map((p): TimelineEntry => {
      const appt = (appointments ?? []).find((a) => a.id === p.appointment_id);
      const ref = appt
        ? `ref. atendimento de ${new Date(appt.scheduled_start).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TZ })} — ${servicesOf(appt)}`
        : new Date(p.created_at).toLocaleDateString("pt-BR", { timeZone: TZ });
      return {
        key: `pay-${p.id}`,
        date: p.created_at,
        kind: "pagamento",
        title: `Pagamento · ${p.method}`,
        subtitle: ref,
        paymentLabel: p.status === "pago" ? "Pago" : p.status === "parcial" ? "Parcial" : "Pendente",
        paymentTone: p.status === "pago" ? "success" : p.status === "parcial" ? "warning" : "neutral",
        amountLabel: formatMoney(p.amount),
        href: appt ? `/agenda/${appt.id}` : undefined,
      };
    }),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // O retorno estimado já passou? (data em Brasília; sem histórico suficiente
  // não há estimativa, então não há o que vencer.)
  const todayBR = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const nextOverdue =
    relationship.nextEstimatedDate !== null &&
    relationship.nextEstimatedDate.toLocaleDateString("en-CA", { timeZone: TZ }) < todayBR;

  return (
    <div className="space-y-5 pb-4">
      <Link href="/clientes" className="flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-800">
        <ChevronLeft className="size-4" />
        Clientes
      </Link>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Avatar name={client.name} size="lg" />
          <div>
            <h1 className="page-title">{client.name}</h1>
            <p className="text-sm text-ink-400">{phoneText ?? "Sem telefone"}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Link href={`/clientes/${id}/editar`}>
            <Button variant="secondary" size="sm">
              <Pencil className="size-4" />
              Editar
            </Button>
          </Link>
          {!isArchived && (
            <Link href={`/agenda/novo?cliente=${id}`}>
              <Button size="sm">
                <CalendarPlus className="size-4" />
                Novo agendamento
              </Button>
            </Link>
          )}
        </div>
      </div>

      {isArchived && (
        <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/70 px-4 py-3 text-sm text-ink-600">
          <Archive className="mt-0.5 size-4 shrink-0 text-ink-400" />
          <span>
            Cliente inativa desde {new Date(client.archived_at).toLocaleDateString("pt-BR", { timeZone: TZ })}. Ela não aparece na lista
            principal nem nos agendamentos novos, e o histórico continua preservado.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[340px_1fr]">
        {/* Coluna esquerda — contato, estatísticas, preferências */}
        <div className="space-y-5">
          <Card className="space-y-3">
            {client.phone && (
              <div className="flex items-center justify-between gap-2.5 text-sm">
                <div className="flex items-center gap-2.5">
                  <Phone className="size-4 shrink-0 text-ink-300" />
                  <span className="text-ink-700">{phoneText}</span>
                </div>
                {waLink && (
                  <a
                    href={waLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 rounded-full bg-success/10 px-2.5 py-1 text-xs font-semibold text-success hover:bg-success/15"
                  >
                    <MessageCircle className="size-3.5" />
                    WhatsApp
                  </a>
                )}
              </div>
            )}
            {(client.phone || commStatus !== "unknown") && (
              <div className="flex items-center gap-2.5 text-sm">
                <MessageCircle className="size-4 shrink-0 text-ink-300" />
                <Badge tone={commStatus === "allowed" ? "success" : commStatus === "blocked" ? "danger" : "neutral"}>
                  {COMM_STATUS_LABEL[commStatus]}
                </Badge>
              </div>
            )}
            {client.instagram && (
              <div className="flex items-center gap-2.5 text-sm">
                <Instagram className="size-4 shrink-0 text-ink-300" />
                <span className="text-ink-700">{client.instagram}</span>
              </div>
            )}
            {client.birth_date && (
              <div className="flex items-center gap-2.5 text-sm">
                <Cake className="size-4 shrink-0 text-ink-300" />
                <span className="text-ink-700">
                  {formatDateOnly(client.birth_date, { day: "2-digit", month: "long" })}
                </span>
                {daysToBirthday !== null && daysToBirthday <= 30 && (
                  <span className="rounded-full bg-gold-100 px-2 py-0.5 text-[11px] font-semibold text-gold-700">
                    {birthdayLabel(daysToBirthday)}
                  </span>
                )}
              </div>
            )}
            {!client.phone && !client.instagram && !client.birth_date && (
              <p className="text-sm text-ink-300">Nenhum contato cadastrado.</p>
            )}
          </Card>

          <ClienteAgendamentoLink
            clientId={id}
            initialAllowed={!!client.online_booking_allowed}
            archived={isArchived}
          />

          <Card className="space-y-2.5">
            <h2 className="text-sm font-semibold text-ink-700">Relacionamento</h2>
            {relationship.visitCount === 0 ? (
              <p className="text-sm text-ink-300">Ainda sem atendimentos concluídos.</p>
            ) : (
              <>
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-1.5 text-ink-400">
                    <Clock className="size-3.5" /> Dias desde a última visita
                  </span>
                  <span className="font-semibold text-ink-800">{relationship.daysSinceLastVisit}</span>
                </div>
                {relationship.hasEnoughHistory ? (
                  <>
                    <div className="flex items-center justify-between text-sm">
                      <span className="flex items-center gap-1.5 text-ink-400">
                        <Repeat className="size-3.5" /> Frequência média
                      </span>
                      <span className="font-semibold text-ink-800">
                        {rhythmLabel(relationship) ?? "ainda sem ritmo definido"}
                      </span>
                    </div>
                    {/* Sem ritmo confiável não há estimativa afirmável: a data
                        viria de um único intervalo. Só mostra com 3+ visitas. */}
                    {relationship.hasReliableRhythm && (
                      <>
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-ink-400">Próximo retorno (estimado)</span>
                          <span className={`font-semibold ${nextOverdue ? "text-warning" : "text-ink-800"}`}>
                            {relationship.nextEstimatedDate!.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TZ })}
                          </span>
                        </div>
                        {nextOverdue && !lapsed && !hasFutureAppointment && (
                          <div className="flex items-center gap-1.5 rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
                            <AlertCircle className="size-3.5 shrink-0" />
                            <span className="flex-1">O retorno estimado já passou.</span>
                            <Link href={`/agenda/novo?cliente=${id}`} className="shrink-0 font-semibold underline">
                              Agendar retorno
                            </Link>
                          </div>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-ink-300">Ainda não há histórico suficiente para estimar a frequência dela.</p>
                )}
                {lapsed && (
                  <div className="flex items-center gap-1.5 rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
                    <AlertCircle className="size-3.5 shrink-0" />
                    <span className="flex-1">
                      {relationship.hasReliableRhythm
                        ? "Fora do padrão dela — pode ser um bom momento pra retomar contato."
                        : `${daysWithoutReturnLabel(relationship.daysSinceLastVisit ?? 0)} — pode ser um bom momento pra retomar contato.`}
                    </span>
                    <Link href={`/agenda/novo?cliente=${id}`} className="shrink-0 font-semibold underline">
                      Agendar retorno
                    </Link>
                  </div>
                )}
              </>
            )}
          </Card>

          <Card>
            <h2 className="mb-3 text-sm font-semibold text-ink-700">Estatísticas</h2>
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-ink-400">Atendimentos</span>
                <span className="font-semibold text-ink-800">{concluded.length}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-ink-400">Total gasto</span>
                <span className="font-semibold text-ink-800">{formatMoney(totalGasto)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-ink-400">Última visita</span>
                <span className="font-semibold text-ink-800">
                  {formatDateOnly(client.last_visit_at)}
                </span>
              </div>
              {topService && (
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1.5 text-ink-400">
                    <Scissors className="size-3.5" /> Mais realizado
                  </span>
                  <span className="truncate font-semibold text-ink-800">{topService}</span>
                </div>
              )}
              {cancelamentos > 0 && (
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-ink-400">
                    <XCircle className="size-3.5" /> Cancelamentos
                  </span>
                  <span className="font-semibold text-ink-800">{cancelamentos}</span>
                </div>
              )}
              {faltas > 0 && (
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-ink-400">
                    <UserX className="size-3.5" /> Faltas
                  </span>
                  <span className="font-semibold text-ink-800">{faltas}</span>
                </div>
              )}
            </div>
          </Card>

          {(client.preferences || client.notes) && (
            <Card className="space-y-3">
              {client.preferences && (
                <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">Preferências</p>
                  <p className="text-sm text-ink-700">{client.preferences}</p>
                </div>
              )}
              {client.notes && (
                <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">Observações</p>
                  <p className="text-sm text-ink-700">{client.notes}</p>
                </div>
              )}
            </Card>
          )}
        </div>

        {/* Coluna direita — próximos atendimentos e histórico */}
        <div className="space-y-5">
          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-ink-700">
                <CalendarClock className="size-4 text-ink-400" />
                Próximos atendimentos
                {upcoming.length > 0 && <span className="font-normal text-ink-400">({upcoming.length})</span>}
              </h2>
              {upcoming.length > 0 && !isArchived && (
                <ClienteProximosEnviar
                  clientId={id}
                  companyId={client.company_id}
                  clientName={client.name}
                  phone={client.phone}
                  phoneNormalized={client.phone_normalized}
                  blocked={commStatus === "blocked"}
                  items={upcoming.map((a) => ({ startsAt: a.scheduled_start, serviceName: servicesOf(a) }))}
                />
              )}
            </div>
            {upcoming.length === 0 ? (
              <Card>
                <p className="text-sm text-ink-400">Nenhum atendimento agendado.</p>
              </Card>
            ) : (
              <div className="space-y-2">
                {upcoming.map((a) => (
                  <Link key={a.id} href={`/agenda/${a.id}`}>
                    <Card interactive padding="sm" className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink-800">{servicesOf(a) || "Atendimento"}</p>
                        <p className="truncate text-xs text-ink-400">
                          {[fmtWhen(a.scheduled_start), nameById.get(a.professional_member_id)].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <span className="text-sm font-semibold text-ink-700">{formatMoney(a.price)}</span>
                        <StatusBadge status={a.status} />
                      </div>
                    </Card>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section>
          <h2 className="mb-2 text-sm font-semibold text-ink-700">Histórico</h2>
          {timeline.length === 0 ? (
            <Card>
              <p className="text-sm text-ink-400">Nenhum histórico ainda.</p>
            </Card>
          ) : (
            <div className="space-y-2">
              {timeline.map((t) => {
                const content = (
                  <Card interactive={!!t.href} padding="sm" className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink-800">{t.title}</p>
                      <p className="truncate text-xs text-ink-400">{t.subtitle}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5">
                      {t.amountLabel && <span className="text-sm font-semibold text-ink-700">{t.amountLabel}</span>}
                      {t.kind === "agendamento" && t.status && <StatusBadge status={t.status} />}
                      {t.kind === "pagamento" && t.paymentLabel && (
                        <Badge tone={t.paymentTone}>{t.paymentLabel}</Badge>
                      )}
                    </div>
                  </Card>
                );
                return t.href ? (
                  <Link key={t.key} href={t.href}>
                    {content}
                  </Link>
                ) : (
                  <div key={t.key}>{content}</div>
                );
              })}
            </div>
          )}
          </section>
        </div>
      </div>

      <ClienteRemover clientId={id} clientName={client.name} archived={isArchived} />
    </div>
  );
}
