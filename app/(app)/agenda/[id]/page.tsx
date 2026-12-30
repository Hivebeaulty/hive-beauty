"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { StatusBadge } from "@/components/ui/status-badge";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/hive/format";
import { phoneDisplay } from "@/lib/hive/phone";
import {
  canDeleteAppointment,
  canManageAppointmentPayment,
  canMarkPaymentPending,
  closingActions,
  concludeAvailability,
  concludeErrorMessage,
  deleteErrorMessage,
  markPendingErrorMessage,
  noShowErrorMessage,
  parseNoShowEligibility,
  paymentStatusFor,
  paymentUpdateErrorMessage,
  statusChangeErrorMessage,
} from "@/lib/hive/appointment-flow";
import { DEFAULT_PAYMENT_METHOD, paymentMethodOptions } from "@/lib/hive/payment-methods";
import { describeConfirmation, parseConfirmation, type ConfirmationView } from "@/lib/hive/whatsapp-confirmation";
import { canEditAppointment, canManageConcluded } from "@/lib/hive/appointment-edit";
import { servicesLabel } from "@/lib/hive/extra-services";
import { describeChangeNotice, parseChangeNotice, type ChangeNoticeView } from "@/lib/hive/whatsapp-change-notice";
import { WhatsappConfirmationStatus } from "@/components/whatsapp-confirmation-status";
import { buildDepositChargeMessage, depositChargeSendKey } from "@/lib/hive/charge-message";
import { sendErrorMessage } from "@/lib/hive/upcoming-message";
import { UPCOMING_STATUSES } from "@/lib/hive/dashboard";
import { toSaoPauloDate } from "@/lib/hive/period";
import { rebookingDateLabel, suggestNextVisit, type RebookingSuggestion } from "@/lib/hive/rebooking";
import { daysLabel } from "@/lib/hive/relationship";
import { ChevronLeft, Phone, StickyNote, Info, Wallet, Trash2, AlertTriangle, UserX, MessageCircle } from "lucide-react";

type AppointmentDetail = {
  id: string;
  scheduled_start: string;
  scheduled_end: string;
  status: string;
  price: number;
  notes: string | null;
  professional_member_id: string;
  service_id: string | null;
  deposit_required: boolean;
  deposit_amount: number | null;
  deposit_status: string;
  clients: { id: string; name: string; phone: string | null; phone_normalized: string | null } | null;
  services: { id: string; name: string } | null;
};

type PaymentSummary = { status: "pago" | "pendente" | "parcial"; amount: number; paid_amount: number; method: string };

// Fluxo: agendado -> atendimento realizado -> recebido (padrão) ou recebimento
// pendente. Não há mais "Confirmar" nem "Iniciar atendimento". A decisão de
// quem/quando pode registrar está em lib/hive/appointment-flow.ts; a autoridade
// final é a RPC conclude_appointment no banco.
export default function AgendamentoDetalhePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { companyId, role, memberId } = useCompany();
  const toast = useToast();
  const [appt, setAppt] = useState<AppointmentDetail | null>(null);
  const [payment, setPayment] = useState<PaymentSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [showConclude, setShowConclude] = useState(false);
  const [finalPrice, setFinalPrice] = useState(0);
  const [method, setMethod] = useState<string>(DEFAULT_PAYMENT_METHOD); // PIX por padrão
  const [showDelete, setShowDelete] = useState(false);
  const [deleteAck, setDeleteAck] = useState(false);
  const [noShowEligible, setNoShowEligible] = useState(false); // concluído automaticamente e recebimento intacto
  const [showNoShow, setShowNoShow] = useState(false);
  const [pending, setPending] = useState(false); // "Recebimento pendente" — desligado = recebido
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [confirmation, setConfirmation] = useState<ConfirmationView | null>(null); // WhatsApp automático (0018)
  const [cancelNotice, setCancelNotice] = useState<ChangeNoticeView | null>(null); // aviso de cancelamento (0023)
  const [extraNames, setExtraNames] = useState<string[]>([]); // serviços adicionais (0033)
  const [rebooking, setRebooking] = useState<RebookingSuggestion | null>(null); // próximo retorno (Onda 2, item 4)
  const [rebookingBooked, setRebookingBooked] = useState<{ id: string; dateStr: string; time: string } | null>(null);

  // O botão "Atendimento realizado" aparece quando chega a hora do atendimento,
  // mesmo com a tela já aberta.
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(async () => {
    const supabase = createClient();
    // Sinal (Onda 1, migration 0060): sem a migration, a consulta com as
    // colunas novas falha — cai para a consulta de antes e a seção de sinal
    // some, sem quebrar o resto da tela.
    const { data, error } = await supabase
      .from("appointments")
      .select(
        "id, scheduled_start, scheduled_end, status, price, notes, professional_member_id, service_id, deposit_required, deposit_amount, deposit_status, clients(id, name, phone, phone_normalized), services(id, name)"
      )
      .eq("id", id)
      .maybeSingle();
    let row = data;
    if (error) {
      const retry = await supabase
        .from("appointments")
        .select(
          "id, scheduled_start, scheduled_end, status, price, notes, professional_member_id, service_id, clients(id, name, phone, phone_normalized), services(id, name)"
        )
        .eq("id", id)
        .maybeSingle();
      row = retry.data as typeof data;
    }
    const a = row as unknown as AppointmentDetail | null;
    if (a && a.deposit_status === undefined) {
      a.deposit_required = false;
      a.deposit_amount = null;
      a.deposit_status = "dispensado";
    }
    setAppt(a);
    // serviços adicionais (0033); sem a tabela/erro => só o principal, como antes
    const { data: ex } = await supabase.from("appointment_extra_services").select("services(name)").eq("appointment_id", id).order("position");
    setExtraNames(((ex ?? []) as { services: { name: string } | { name: string }[] | null }[]).map((e) =>
      Array.isArray(e.services) ? e.services[0]?.name ?? "" : e.services?.name ?? ""));
    if (a) setFinalPrice(Number(a.price));

    // Próximo retorno (Onda 2, item 4): a partir do histórico de visitas
    // CONCLUÍDAS da cliente. Só sugere quando há ritmo (>= 2 visitas); se já
    // houver algo agendado no futuro, mostra o agendamento em vez de sugerir.
    if (a?.status === "concluido" && a.clients?.id) {
      const { data: hist } = await supabase
        .from("appointments")
        .select("id, scheduled_start, scheduled_end, status, service_id")
        .eq("company_id", companyId)
        .eq("client_id", a.clients.id)
        .order("scheduled_start", { ascending: false })
        .limit(200);
      const rows = (hist as { id: string; scheduled_start: string; scheduled_end: string; status: string; service_id: string | null }[] | null) ?? [];
      const visits = rows.filter((h) => h.status === "concluido").map((h) => h.scheduled_start);
      setRebooking(suggestNextVisit(visits));
      const future = rows.find(
        (h) => (UPCOMING_STATUSES as readonly string[]).includes(h.status) && new Date(h.scheduled_start).getTime() > Date.now()
      );
      setRebookingBooked(
        future
          ? {
              id: future.id,
              dateStr: toSaoPauloDate(future.scheduled_start),
              time: new Date(future.scheduled_start).toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "America/Sao_Paulo",
              }),
            }
          : null
      );
    } else {
      setRebooking(null);
      setRebookingBooked(null);
    }

    // Recebimento do atendimento concluído, via RPC: a profissional dona do
    // atendimento não lê a tabela payments (RLS admin-only), mas a RPC a autoriza.
    // Quem não pode vê (ex.: recepção) ou RPC indisponível => nada é exibido.
    if (a?.status === "concluido") {
      const { data: p } = await supabase.rpc("get_appointment_payment", { p_appointment_id: id });
      const row = (Array.isArray(p) ? p[0] : p) as
        | { pay_status: PaymentSummary["status"]; pay_amount: number; pay_paid_amount: number; pay_method: string }
        | null
        | undefined;
      setPayment(
        row
          ? {
              status: row.pay_status,
              amount: Number(row.pay_amount),
              paid_amount: Number(row.pay_paid_amount),
              method: row.pay_method,
            }
          : null
      );
      // Falta depois da conclusão automática: o banco diz se ainda é possível
      // (recebimento automático e nunca alterado). Erro/sem permissão => oculto.
      const { data: elig, error: eligError } = await supabase.rpc("get_appointment_no_show_eligibility", {
        p_appointment_id: id,
      });
      setNoShowEligible(!eligError && parseNoShowEligibility(elig).eligible);
    } else {
      setNoShowEligible(false);
      setPayment(null);
    }
    // Situação da confirmação automática por WhatsApp. Erro ou 0018 ausente => oculto.
    if (a) {
      const { data: conf, error: confError } = await supabase.rpc("wa_get_appointment_confirmation", { p_appointment_id: id });
      setConfirmation(confError ? null : describeConfirmation(parseConfirmation(conf)));
    }
    setLoading(false);
  }, [id, companyId]);

  useEffect(() => {
    load();
  }, [load]);

  // Pedido pelo link aguardando aprovação: aprovar confirma e avisa a cliente;
  // recusar cancela, libera o horário e avisa (decide_booking_request, 0066).
  async function decideRequest(approve: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const { data, error } = await createClient().rpc("decide_booking_request", {
      p_appointment_id: id,
      p_approve: approve,
    });
    setBusy(false);
    if (error) {
      setError("Não foi possível concluir. Tente novamente.");
      return;
    }
    const res = data as { decided?: boolean } | null;
    toast.success(
      !res?.decided
        ? "Esse pedido já foi decidido."
        : approve
          ? "Horário aprovado — confirmação enviada no WhatsApp dela."
          : "Pedido recusado — avisamos a cliente no WhatsApp."
    );
    load();
  }

  async function changeStatus(status: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const supabase = createClient();
    // .select("id"): a RLS pode filtrar a linha sem devolver erro; só é sucesso
    // se uma linha foi realmente atualizada.
    const { data, error } = await supabase.from("appointments").update({ status }).eq("id", id).select("id");
    setBusy(false);
    if (error || !data || data.length === 0) {
      // 22023: o atendimento já foi concluído (outro aparelho ou a conclusão
      // automática) e o banco recusou. Mostra o estado real.
      const { message, reload } = statusChangeErrorMessage(error?.code);
      setError(message);
      if (reload) load();
      return;
    }
    // Aviso à cliente, decidido pelo banco junto com o cancelamento (0023).
    // Ausente (migration não aplicada) ou erro => nada é mostrado.
    if (status === "cancelado") {
      const { data: n, error: nErr } = await supabase.rpc("wa_get_change_notice", { p_appointment_id: id });
      setCancelNotice(nErr ? null : describeChangeNotice(parseChangeNotice(n), "cancel"));
      // Lista de espera (Onda 1): avisa a primeira da lista no WhatsApp.
      // RPC ausente (0060 não aplicada) ou erro => nada é avisado aqui.
      try {
        const { data: w } = await supabase.rpc("notify_waitlist_for_cancelled", { p_appointment_id: id });
        const wr = w as { notified?: boolean; client_name?: string; reason?: string } | null;
        if (wr?.notified) {
          toast.success(`Avisamos ${wr.client_name} no WhatsApp — primeira da lista de espera.`);
        } else if (wr?.reason === "whatsapp_off") {
          toast.error("WhatsApp desligado: avise a lista de espera manualmente.");
        }
      } catch {
        // sem lista de espera neste banco; segue o cancelamento normal
      }
    }
    // confirmação SÓ depois que o banco gravou; texto da ação real
    toast.success(
      ({ confirmado: "Agendamento confirmado.", em_atendimento: "Atendimento iniciado.", cancelado: "Agendamento cancelado.", agendado: "Agendamento voltou para agendado." } as Record<string, string>)[status] ??
        "Status atualizado."
    );
    load();
  }

  // Sinal via Pix (Onda 1): marcar como recebido ou dispensar.
  async function updateDeposit(status: "pago" | "dispensado") {
    if (busy) return;
    setBusy(true);
    setError(null);
    const { error } = await createClient()
      .from("appointments")
      .update({ deposit_status: status })
      .eq("id", id);
    setBusy(false);
    if (error) {
      setError("Não foi possível atualizar o sinal. Tente novamente.");
      return;
    }
    toast.success(status === "pago" ? "Sinal marcado como recebido." : "Sinal dispensado.");
    load();
  }

  // Cobrar o sinal no WhatsApp da cliente, com o valor e a chave Pix.
  async function chargeDeposit() {
    if (busy || !appt || !appt.deposit_amount) return;
    const client = appt.clients;
    if (!client?.id || !client.phone_normalized) {
      toast.error("Esta cliente não tem um celular válido para WhatsApp.");
      return;
    }
    setBusy(true);
    const { data: company } = await createClient()
      .from("companies")
      .select("pix_key, cancellation_policy")
      .eq("id", companyId)
      .single();
    const pixKey = (company as { pix_key?: string | null } | null)?.pix_key?.trim() || null;
    if (!pixKey) {
      setBusy(false);
      toast.error("Cadastre a chave Pix em Configurações para cobrar o sinal.");
      return;
    }
    const message = buildDepositChargeMessage({
      clientName: client.name,
      amount: Number(appt.deposit_amount),
      serviceName: appt.services?.name ?? "",
      pixKey,
      policy: (company as { cancellation_policy?: string | null } | null)?.cancellation_policy ?? null,
    });
    const { error } = await createClient().rpc("wa_send_message", {
      p_client_id: client.id,
      p_body: message,
      p_idempotency_key: depositChargeSendKey(id),
    });
    setBusy(false);
    if (error) {
      toast.error(sendErrorMessage(error.code, error.message));
      return;
    }
    toast.success("Cobrança do sinal enviada no WhatsApp.");
  }

  async function handleConclude(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return; // evita duplo envio
    setBusy(true);
    setError(null);
    const supabase = createClient();
    // A RPC é a ÚNICA criadora do pagamento (uma transação: atendimento +
    // pagamento). O frontend nunca insere em `payments` para atendimentos.
    const { error } = await supabase.rpc("conclude_appointment", {
      p_appointment_id: id,
      p_final_price: finalPrice,
      p_method: method,
      p_payment_status: paymentStatusFor(pending),
      p_paid_amount: null,
    });
    setBusy(false);
    if (error) {
      const { message, reload } = concludeErrorMessage(error.code);
      setError(message);
      if (reload) {
        setShowConclude(false);
        load(); // mostra o estado real (ex.: outro aparelho já registrou)
      }
      return;
    }
    setShowConclude(false);
    toast.success(pending ? "Atendimento concluído. O recebimento ficou pendente." : "Atendimento concluído e recebimento registrado.");
    load();
  }

  // Altera a forma de pagamento (e, se pedido, marca como recebido) no pagamento
  // EXISTENTE — nunca cria um segundo. A regra vive na RPC.
  async function updatePayment(newMethod: string, markReceived: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const { error } = await createClient().rpc("update_appointment_payment", {
      p_appointment_id: id,
      p_method: newMethod,
      p_mark_received: markReceived,
    });
    setBusy(false);
    if (error) {
      setError(paymentUpdateErrorMessage(error.code));
      load();
      return;
    }
    toast.success(markReceived ? "Recebimento marcado como recebido." : "Forma de pagamento atualizada.");
    load();
  }

  // Recebido -> pendente, no MESMO recebimento (a regra vive na RPC).
  async function markPending() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const { error } = await createClient().rpc("mark_appointment_payment_pending", { p_appointment_id: id });
    setBusy(false);
    if (error) {
      setError(markPendingErrorMessage(error.code));
      load();
      return;
    }
    toast.success("Recebimento marcado como pendente.");
    load();
  }

  // Concluído automaticamente -> não compareceu: remove o recebimento automático
  // (só se ele nunca foi alterado). Tudo numa transação no banco.
  async function handleNoShow() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const { error } = await createClient().rpc("reclassify_appointment_as_no_show", { p_appointment_id: id });
    setBusy(false);
    setShowNoShow(false);
    if (error) {
      const { message, reload } = noShowErrorMessage(error.code);
      setError(message);
      if (reload) load();
      return;
    }
    toast.success("Atendimento marcado como não compareceu.");
    load();
  }

  async function handleDelete() {
    if (busy || !deleteAck) return;
    setBusy(true);
    setError(null);
    const { error } = await createClient().rpc("delete_appointment", { p_appointment_id: id });
    setBusy(false);
    if (error) {
      setShowDelete(false);
      setError(deleteErrorMessage(error.code));
      load();
      return;
    }
    toast.success("Atendimento excluído.");
    router.push("/agenda");
    router.refresh();
  }

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (!appt) return <p className="text-center text-sm text-ink-400">Agendamento não encontrado.</p>;

  const availability = concludeAvailability({
    status: appt.status,
    scheduledStart: appt.scheduled_start,
    professionalMemberId: appt.professional_member_id,
    role,
    memberId,
    now,
  });
  const closing = closingActions({ status: appt.status, scheduledStart: appt.scheduled_start, now });
  const phoneText = phoneDisplay(appt.clients?.phone);
  const canManagePayment = canManageAppointmentPayment({
    role,
    memberId,
    professionalMemberId: appt.professional_member_id,
  });
  const canDelete = canDeleteAppointment(role);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 pb-4">
      <button
        onClick={() => router.back()}
        className="flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-800"
      >
        <ChevronLeft className="size-4" />
        Voltar
      </button>

      <div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="page-title min-w-0">{appt.clients?.name}</h1>
          <StatusBadge status={appt.status} />
        </div>
        <p className="text-sm text-ink-400">{servicesLabel([appt.services?.name, ...extraNames])}</p>
      </div>

      <Card className="space-y-3">
        <div className="flex justify-between text-sm">
          <span className="text-ink-400">Data</span>
          <span className="font-medium text-ink-800">
            {new Date(appt.scheduled_start).toLocaleString("pt-BR", {
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        </div>
        <div className="flex justify-between text-sm">
          <span className="text-ink-400">Valor</span>
          <span className="font-medium text-ink-800">{formatMoney(appt.price)}</span>
        </div>
        {phoneText && (
          <div className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-1.5 text-ink-400">
              <Phone className="size-3.5" />
              Telefone
            </span>
            <span className="font-medium text-ink-800">{phoneText}</span>
          </div>
        )}
        {confirmation && (
          <div className="border-t border-ink-100 pt-3">
            <WhatsappConfirmationStatus view={confirmation} />
          </div>
        )}
        {appt.notes && (
          <div className="border-t border-ink-100 pt-3 text-sm">
            <p className="mb-1 flex items-center gap-1.5 text-ink-400">
              <StickyNote className="size-3.5" />
              Observação
            </p>
            <p className="text-ink-700">{appt.notes}</p>
          </div>
        )}
      </Card>

      {appt.status === "aguardando_aprovacao" && (
        <Card className="space-y-3 border-warning/40">
          <div>
            <h2 className="text-sm font-semibold text-ink-700">Pedido pelo link aguardando você</h2>
            <p className="mt-1 text-xs text-ink-400">
              O horário está reservado até você decidir. Aprovar confirma e avisa a cliente no WhatsApp; recusar
              libera o horário e avisa também.
            </p>
          </div>
          <div className="flex gap-2">
            <Button className="flex-1" disabled={busy} onClick={() => void decideRequest(true)}>
              Aprovar horário
            </Button>
            <Button variant="secondary" className="flex-1" disabled={busy} onClick={() => void decideRequest(false)}>
              Recusar
            </Button>
          </div>
        </Card>
      )}

      {cancelNotice && (
        <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm text-ink-600" role="status">
          <MessageCircle className="mt-0.5 size-4 shrink-0 text-ink-400" aria-hidden="true" />
          <span>{cancelNotice.text}</span>
        </div>
      )}

      {/* Sinal via Pix (Onda 1) */}
      {appt.deposit_required && appt.deposit_amount !== null && appt.status !== "cancelado" && appt.status !== "nao_compareceu" && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-ink-800">Sinal via Pix</span>
            <Badge tone={appt.deposit_status === "pago" ? "success" : "warning"}>
              {appt.deposit_status === "pago" ? "Recebido" : appt.deposit_status === "pendente" ? "Pendente" : "Dispensado"}
            </Badge>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-ink-400">Valor do sinal</span>
            <span className="font-medium text-ink-800">{formatMoney(appt.deposit_amount)}</span>
          </div>
          {appt.deposit_status === "pendente" && (
            <div className="space-y-2">
              <Button variant="secondary" className="w-full" disabled={busy} onClick={() => void updateDeposit("pago")}>
                Sinal recebido
              </Button>
              <Button variant="secondary" className="w-full" disabled={busy} onClick={() => void chargeDeposit()}>
                <MessageCircle className="size-4" />
                Cobrar sinal no WhatsApp
              </Button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void updateDeposit("dispensado")}
                className="w-full text-center text-xs font-medium text-ink-500 hover:text-ink-800 disabled:opacity-50"
              >
                Dispensar sinal
              </button>
            </div>
          )}
        </Card>
      )}

      {error && <p className="text-sm text-danger">{error}</p>}

      {!showConclude && (
        <div className="space-y-2">
          {availability.state === "available" && (
            <Button
              onClick={() => {
                setPending(false);
                setMethod(DEFAULT_PAYMENT_METHOD); // cada registro começa em PIX
                setError(null);
                setShowConclude(true);
              }}
              className="w-full !bg-success hover:!bg-success"
            >
              Atendimento realizado
            </Button>
          )}

          {availability.state === "not_started" && (
            <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm text-ink-600">
              <Info className="mt-0.5 size-4 shrink-0 text-ink-400" />
              <span>
                O registro do atendimento fica disponível a partir das{" "}
                {availability.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}, horário do
                agendamento.
              </span>
            </div>
          )}

          {availability.state === "no_permission" && (
            <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm text-ink-600">
              <Info className="mt-0.5 size-4 shrink-0 text-ink-400" />
              <span>
                Quem registra o atendimento é a profissional responsável ou a administração do negócio.
              </span>
            </div>
          )}

          {canEditAppointment(appt.status) && (
            <Button variant="secondary" className="w-full" disabled={busy} onClick={() => router.push(`/agenda/${id}/editar`)}>
              Editar agendamento
            </Button>
          )}

          {closing.map((a) => (
            <Button
              key={a.status}
              variant={a.status === "cancelado" ? "secondary" : "danger"}
              disabled={busy}
              onClick={() => changeStatus(a.status)}
              className="w-full"
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}

      {showConclude && (
        <form onSubmit={handleConclude} className="space-y-4 rounded-lg border border-ink-100 bg-surface p-5">
          <h2 className="font-semibold text-ink-800">Atendimento realizado</h2>
          <NumberInput label="Valor final (R$)" required value={finalPrice} onChange={setFinalPrice} />
          <Select label="Forma de pagamento" value={method} onChange={(e) => setMethod(e.target.value)}>
            {paymentMethodOptions(method).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>

          <div className="flex items-start justify-between gap-4 rounded-lg border border-ink-100 px-4 py-3">
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-ink-800">Recebimento pendente</p>
              <p className="text-xs text-ink-400">
                {pending
                  ? "O valor fica como pendente no Financeiro e só entra como recebido quando você marcar como recebido."
                  : "Desligado: o valor entra como recebido agora."}
              </p>
            </div>
            <Switch checked={pending} onChange={setPending} disabled={busy} label="Recebimento pendente" />
          </div>

          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowConclude(false)}
              disabled={busy}
              className="flex-1"
            >
              Voltar
            </Button>
            <Button type="submit" loading={busy} className="flex-1">
              {busy ? "Salvando..." : pending ? "Registrar (pendente)" : "Registrar como recebido"}
            </Button>
          </div>
        </form>
      )}

      {/* Atendimento concluído: recebimento (alterar forma / marcar recebido) */}
      {appt.status === "concluido" && canManageConcluded(role) && (
        <Button variant="secondary" className="w-full" disabled={busy} onClick={() => router.push(`/agenda/${id}/editar`)}>
          Editar atendimento (cliente, serviço, horário, duração, valor e recebimento)
        </Button>
      )}

      {appt.status === "concluido" && payment && canManagePayment && (
        <Card className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-sm font-medium text-ink-800">
              <Wallet className="size-4 text-ink-400" />
              Recebimento
            </span>
            <Badge tone={payment.status === "pago" ? "success" : "warning"}>
              {payment.status === "pago" ? "Recebido" : payment.status === "parcial" ? "Parcial" : "Pendente"}
            </Badge>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-ink-400">Valor</span>
            <span className="font-medium text-ink-800">{formatMoney(payment.amount)}</span>
          </div>
          <Select
            label="Forma de pagamento"
            value={payment.method}
            disabled={busy}
            onChange={(e) => updatePayment(e.target.value, false)}
          >
            {paymentMethodOptions(payment.method).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          {canMarkPaymentPending(payment.status) && (
            <div className="space-y-1.5">
              <Button variant="secondary" className="w-full" disabled={busy} onClick={markPending}>
                Marcar como pendente
              </Button>
              <p className="text-xs text-ink-400">Use se a cliente ainda não pagou. O valor sai de recebido e vai para pendente.</p>
            </div>
          )}
          {payment.status !== "pago" && (
            <div className="space-y-1.5">
              <Button
                variant="secondary"
                className="w-full"
                disabled={busy}
                onClick={() => updatePayment(payment.method, true)}
              >
                Marcar como recebido
              </Button>
              <p className="text-xs text-ink-400">
                Enquanto estiver pendente, este valor não entra como recebido nem no resultado de caixa.
              </p>
            </div>
          )}
        </Card>
      )}

      {/* Próximo retorno (Onda 2, item 4) — sugestão pelo ritmo da cliente.
          Só uma sugestão em tela: nada é agendado nem enviado sozinho. */}
      {appt.status === "concluido" && (rebookingBooked || rebooking) && (
        <Card className="space-y-3">
          <span className="text-sm font-medium text-ink-800">Próximo retorno</span>
          {rebookingBooked ? (
            <>
              <p className="text-sm text-ink-600">
                Já agendado para {rebookingDateLabel(rebookingBooked.dateStr)} às {rebookingBooked.time}.
              </p>
              <Link href={`/agenda/${rebookingBooked.id}`}>
                <Button variant="secondary" className="w-full">
                  Ver agendamento
                </Button>
              </Link>
            </>
          ) : rebooking ? (
            <>
              <p className="text-sm text-ink-600">
                {rebooking.overdue
                  ? "A data estimada já passou — vale agendar o quanto antes."
                  : rebooking.hasReliableRhythm
                    ? `Com o ritmo dela (a cada ${daysLabel(rebooking.avgIntervalDays)}), o próximo retorno cai em ${rebookingDateLabel(
                        rebooking.dateStr
                      )}.`
                    : `O próximo retorno cai em ${rebookingDateLabel(rebooking.dateStr)}.`}
              </p>
              <Link
                href={`/agenda/novo?cliente=${appt.clients?.id ?? ""}${appt.service_id ? `&servico=${appt.service_id}` : ""}&data=${
                  rebooking.dateStr
                }&hora=${new Date(appt.scheduled_start).toLocaleTimeString("pt-BR", {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "America/Sao_Paulo",
                })}`}
              >
                <Button className="w-full">Agendar retorno</Button>
              </Link>
            </>
          ) : null}
        </Card>
      )}

      {/* Concluído automaticamente, recebimento intacto: registrar falta */}
      {appt.status === "concluido" && payment && canManagePayment && noShowEligible && (
        <Button variant="secondary" className="w-full" disabled={busy} onClick={() => setShowNoShow(true)}>
          <UserX className="size-4" />
          Cliente não compareceu
        </Button>
      )}

      <Modal open={showNoShow} onClose={() => !busy && setShowNoShow(false)} title="Cliente não compareceu">
        <div className="space-y-4">
          <p className="text-sm text-ink-700">
            Este atendimento foi concluído automaticamente no horário de término. Ao confirmar:
          </p>
          <ul className="space-y-1.5 text-sm text-ink-500">
            <li>O atendimento passa para &quot;Não compareceu&quot;.</li>
            <li>
              {payment
                ? `O recebimento automático de ${formatMoney(payment.amount)} é removido do Financeiro.`
                : "O recebimento automático é removido do Financeiro."}
            </li>
            <li>A alteração fica registrada no histórico do atendimento.</li>
          </ul>
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => setShowNoShow(false)} disabled={busy}>
              Voltar
            </Button>
            <Button variant="danger" className="flex-1" onClick={handleNoShow} loading={busy}>
              Confirmar falta
            </Button>
          </div>
        </div>
      </Modal>

      {/* Atendimento concluído: excluir (destrutivo, só administração) */}
      {appt.status === "concluido" && canDelete && (
        <div className="border-t border-ink-100 pt-4">
          <Button
            variant="ghost"
            size="sm"
            className="text-danger"
            onClick={() => {
              setDeleteAck(false);
              setShowDelete(true);
            }}
          >
            <Trash2 className="size-4" />
            Excluir atendimento
          </Button>
        </div>
      )}

      <Modal open={showDelete} onClose={() => !busy && setShowDelete(false)} title="Excluir atendimento">
        <div className="space-y-4">
          <p className="text-sm text-ink-700">
            Você vai excluir o atendimento de <strong className="font-semibold">{appt.clients?.name}</strong>
            {appt.services?.name ? ` (${appt.services.name})` : ""}.
          </p>
          <ul className="space-y-1.5 text-sm text-ink-500">
            <li>
              {payment
                ? `O recebimento de ${formatMoney(payment.amount)} (${
                    payment.status === "pago" ? "recebido" : "pendente"
                  }) também será removido do Financeiro.`
                : "Se houver recebimento ligado a ele, será removido do Financeiro."}
            </li>
            <li>Dashboard, Financeiro e Relatórios passam a refletir os dados que restarem.</li>
            <li>Outros atendimentos e recebimentos não são alterados.</li>
          </ul>
          <div className="flex items-start gap-2.5 rounded-lg bg-danger/10 px-3.5 py-3 text-sm text-danger">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span>Esta ação não pode ser desfeita. Use apenas para corrigir um lançamento incorreto.</span>
          </div>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-ink-200 p-3 text-sm text-ink-700">
            <input
              type="checkbox"
              checked={deleteAck}
              onChange={(e) => setDeleteAck(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-ink-800"
            />
            <span>Entendi e quero excluir este atendimento.</span>
          </label>
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => setShowDelete(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button variant="danger" className="flex-1" onClick={handleDelete} disabled={!deleteAck} loading={busy}>
              Excluir definitivamente
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
