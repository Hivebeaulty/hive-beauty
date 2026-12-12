"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { format } from "date-fns";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { getActiveProfessionals, getSlotGrid, hasAnyBusinessHours, type Professional, type SlotInfo } from "@/lib/hive/schedule";
import { findOverlaps, needsOverlapConfirmation, OCCUPIED_SLOT_HINT, type OverlapInfo } from "@/lib/hive/simultaneous";
import { SimultaneousDialog } from "@/components/agenda/simultaneous-dialog";
import { formatDuration, formatMoney } from "@/lib/hive/format";
import { depositFor, type DepositSettings } from "@/lib/hive/deposit";
import { buildConfirmationMessage } from "@/lib/hive/appointment-message";
import { resolveSignatureName } from "@/lib/hive/display-name";
import { whatsappChatLink, whatsappReach, type WhatsappReach } from "@/lib/hive/phone";
import { describeConfirmation, parseConfirmation, type ConfirmationView } from "@/lib/hive/whatsapp-confirmation";
import { WhatsappConfirmationStatus } from "@/components/whatsapp-confirmation-status";
import { canManageConcluded, concludedErrorMessage, isRetroactive } from "@/lib/hive/appointment-edit";
import { PAYMENT_METHOD_LABEL, SELECTABLE_PAYMENT_METHODS } from "@/lib/hive/payment-methods";
import { Switch } from "@/components/ui/switch";
import { ExtraServicesEditor } from "@/components/agenda/extra-services-editor";
import { extraItemsProblem, servicesLabel, totals, type ExtraItem } from "@/lib/hive/extra-services";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { Clock, AlertTriangle, CheckCircle2, MessageCircle, Info, ChevronLeft } from "lucide-react";
import { parseBrazilPhone, formatBrazilPhone } from "@/lib/hive/phone";
import { useToast } from "@/components/ui/toast";

type ClientOption = { id: string; name: string; phone: string | null; phone_normalized: string | null };

// O que a tela de confirmação mostra DEPOIS que o banco confirmou o agendamento.
type CreatedAppointment = {
  id: string;
  clientId: string;
  clientName: string;
  serviceName: string;
  startsAt: Date;
  professionalName: string | null;
  whatsappUrl: string | null;
  reach: WhatsappReach;
  /** Confirmação automática (0018). null = sem automação: só o envio manual, como sempre. */
  confirmation: ConfirmationView | null;
};
type ServiceOption = { id: string; name: string; duration_minutes: number; price: number };

export default function NovoAgendamentoPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { companyId, companyName, memberId, role } = useCompany();
  const toast = useToast();

  const [clients, setClients] = useState<ClientOption[]>([]);
  const [services, setServices] = useState<ServiceOption[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  // Carregamento dos selects: enquanto não chegam, "Carregando..." — nunca o
  // estado vazio falso ("Nenhuma cliente cadastrada ainda" com clientes no banco).
  const [clientsLoaded, setClientsLoaded] = useState(false);
  const [servicesLoaded, setServicesLoaded] = useState(false);
  // Cadastro rápido de cliente dentro do formulário (nome + telefone).
  const [showQuickClient, setShowQuickClient] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickPhone, setQuickPhone] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);

  const [clientId, setClientId] = useState(searchParams.get("cliente") || "");
  const [serviceId, setServiceId] = useState(searchParams.get("servico") || "");
  const [professionalId, setProfessionalId] = useState("");
  const [date, setDate] = useState(searchParams.get("data") || format(new Date(), "yyyy-MM-dd"));
  // Horário pré-preenchido pelo "clicar para criar" da Agenda (?hora=HH:MM).
  const [time, setTime] = useState(searchParams.get("hora") || "");
  // Duração neutra até escolher o serviço: 0 = "ainda não sei" (o campo fica
  // vazio, sem fingir que 60 min é a duração do serviço).
  const [duration, setDuration] = useState(0);
  const [price, setPrice] = useState(0);
  // Serviços adicionais (0033): valor e duração do atendimento = soma
  const [extras, setExtras] = useState<ExtraItem[]>([]);
  const [notes, setNotes] = useState("");
  // Lançamento retroativo (0030): atendimento que JÁ aconteceu, só administração
  const [retro, setRetro] = useState(false);
  const [payStatus, setPayStatus] = useState("pago");
  const [payMethod, setPayMethod] = useState("pix");

  // Grade do dia: livres e (com "mais de uma cliente no mesmo horário" ligado) também os ocupados.
  const [grid, setGrid] = useState<SlotInfo[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  // 0053: a profissional escolhida aceita agendar junto? Quando sim, perguntamos antes de gravar.
  const [allowSimul, setAllowSimul] = useState(false);
  const [pendingOverlap, setPendingOverlap] = useState<OverlapInfo[] | null>(null);
  const [hoursConfigured, setHoursConfigured] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedAppointment | null>(null);
  // Sinal via Pix (Onda 1, migration 0060): regras da empresa + chave e
  // política para o texto da confirmação. null = sem migration ou desligado.
  const [depositSettings, setDepositSettings] = useState<(DepositSettings & { pixKey: string | null; policy: string | null }) | null>(null);
  // Cliente nova = sem atendimento concluído (para a regra "só clientes novas").
  const [isNewClient, setIsNewClient] = useState<boolean | null>(null);
  // Como cada profissional quer ser chamada (assina a mensagem). Se a função do
  // banco ainda não existir, fica vazio e usamos o 1º nome cadastrado.
  const [displayNames, setDisplayNames] = useState<Map<string, { display: string | null; full: string | null }>>(
    new Map()
  );

  // Dados de apoio — clientes, serviços ativos e profissionais ativas.
  useEffect(() => {
    const supabase = createClient();
    // Cliente arquivada não recebe novos atendimentos (o histórico dela segue intacto).
    supabase.from("clients").select("id, name, phone, phone_normalized").eq("company_id", companyId).is("archived_at", null).order("name").then(({ data }) => {
      setClients(data ?? []);
      setClientsLoaded(true);
    });
    supabase
      .from("services")
      .select("id, name, duration_minutes, price")
      .eq("company_id", companyId)
      .eq("active", true)
      .order("name")
      .then(({ data }) => {
        setServices((data as ServiceOption[]) ?? []);
        setServicesLoaded(true);
      });
    getActiveProfessionals(supabase, companyId).then((list) => {
      setProfessionals(list);
      // Uma só profissional ativa -> seleciona sozinha, sem criar etapa no
      // formulário. Duas ou mais -> preferimos quem está logada, se for
      // uma delas; senão a usuária escolhe.
      if (list.length === 1) setProfessionalId(list[0].id);
      else if (list.some((p) => p.id === memberId)) setProfessionalId(memberId);
    });
    hasAnyBusinessHours(supabase, companyId).then(setHoursConfigured);
    // Sinal (0060): sem a migration, a consulta falha e o sinal fica
    // indisponível — o resto do formulário funciona como antes.
    supabase
      .from("companies")
      .select("deposit_enabled, deposit_percent, deposit_new_clients_only, deposit_min_price, deposit_min_duration, pix_key, cancellation_policy")
      .eq("id", companyId)
      .single()
      .then(({ data, error }) => {
        if (error || !data) return;
        setDepositSettings({
          enabled: data.deposit_enabled ?? false,
          percent: Number(data.deposit_percent ?? 30),
          newClientsOnly: data.deposit_new_clients_only ?? true,
          minPrice: data.deposit_min_price === null ? null : Number(data.deposit_min_price),
          minDuration: data.deposit_min_duration === null ? null : Number(data.deposit_min_duration),
          pixKey: data.pix_key ?? null,
          policy: data.cancellation_policy ?? null,
        });
      });
    supabase.rpc("get_company_member_display_names", { p_company_id: companyId }).then(({ data, error }) => {
      if (error || !data) return;
      setDisplayNames(
        new Map(
          (data as { member_id: string; display_name: string | null; full_name: string | null }[]).map((r) => [
            r.member_id,
            { display: r.display_name, full: r.full_name },
          ])
        )
      );
    });
  }, [companyId, memberId]);

  useEffect(() => {
    let cancelled = false;
    setAllowSimul(false);
    if (!professionalId) return;
    createClient()
      .rpc("member_allows_simultaneous", { p_member_id: professionalId })
      .then(({ data, error }) => {
        if (!cancelled) setAllowSimul(!error && data === true);
      });
    return () => {
      cancelled = true;
    };
  }, [professionalId]);

  // Cliente nova? (para a regra do sinal "só clientes novas")
  useEffect(() => {
    if (!clientId) {
      setIsNewClient(null);
      return;
    }
    let cancelled = false;
    createClient()
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("client_id", clientId)
      .eq("status", "concluido")
      .then(({ count }) => {
        if (!cancelled) setIsNewClient((count ?? 0) === 0);
      });
    return () => {
      cancelled = true;
    };
  }, [clientId]);

  // Sinal deste agendamento (só quando não é retroativo).
  const depositDecision = useMemo(() => {
    if (!depositSettings || retro || !clientId || !serviceId || isNewClient === null) {
      return { required: false, amount: 0 };
    }
    const tot = totals({ price, minutes: duration }, extras);
    return depositFor(depositSettings, { isNewClient, price: tot.price, durationMinutes: tot.minutes });
  }, [depositSettings, retro, clientId, serviceId, isNewClient, price, duration, extras]);

  // Horários que a tela oferece: só os livres; com a opção ligada, também os ocupados (com pergunta).
  const slots = (allowSimul ? grid : grid.filter((g) => !g.occupied)).map((g) => g.time);
  const occupiedTimes = new Set(grid.filter((g) => g.occupied).map((g) => g.time));

  function handleServiceChange(id: string) {
    setServiceId(id);
    const svc = services.find((s) => s.id === id);
    if (svc) {
      setDuration(svc.duration_minutes);
      setPrice(Number(svc.price));
    }
  }

  // Pré-preenchimento do serviço (?servico=, usado pelo "Agendar retorno"):
  // quando os serviços chegam, preenche duração e preço do serviço do link.
  const servicePrefillDone = useRef(false);
  useEffect(() => {
    if (!servicesLoaded || servicePrefillDone.current) return;
    servicePrefillDone.current = true;
    const param = searchParams.get("servico") || "";
    if (!param) return;
    const svc = services.find((s) => s.id === param);
    if (svc) handleServiceChange(svc.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servicesLoaded, services]);

  // Cadastro rápido de cliente sem sair do formulário: nome + telefone.
  // Mesmo payload do formulário completo (ClienteForm) — sem verificação de
  // duplicidade aqui; o cadastro completo continua cuidando disso.
  async function saveQuickClient() {
    const name = quickName.trim();
    if (!name) {
      setQuickError("Informe o nome da cliente.");
      return;
    }
    const phoneValue = quickPhone.trim();
    const parsed = phoneValue ? parseBrazilPhone(phoneValue) : null;
    if (parsed && !parsed.ok) {
      setQuickError(parsed.message);
      return;
    }
    setQuickSaving(true);
    setQuickError(null);
    const { data, error } = await createClient()
      .from("clients")
      .insert({
        company_id: companyId,
        name,
        phone: phoneValue ? (parsed?.ok ? formatBrazilPhone(phoneValue) : phoneValue) : null,
      })
      .select("id, name, phone, phone_normalized")
      .single();
    setQuickSaving(false);
    if (error || !data) {
      setQuickError("Não foi possível cadastrar a cliente. Tente novamente.");
      return;
    }
    const created = data as ClientOption;
    setClients((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")));
    setClientId(created.id);
    setShowQuickClient(false);
    setQuickName("");
    setQuickPhone("");
    toast.success("Cliente cadastrada.");
  }

  // Recalcula horários disponíveis sempre que profissional/data/duração
  // mudam — só um AVISO antecipado; o banco continua sendo a autoridade
  // final contra conflito (exclusion constraint), como já era.
  const reloadSlots = useCallback(async () => {
    if (!professionalId || !date || !duration) {
      setGrid([]);
      return;
    }
    setSlotsLoading(true);
    const list = await getSlotGrid({
      supabase: createClient(),
      companyId,
      professionalId,
      dateStr: date,
      durationMinutes: totals({ price: 0, minutes: duration }, extras).minutes,
    });
    setGrid(list);
    setSlotsLoading(false);
    // no lançamento retroativo o horário é digitado (já passou): não está na grade
    if (!retro) setTime((t) => (list.some((g) => g.time === t) ? t : ""));
  }, [companyId, professionalId, date, duration, retro, extras]);

  useEffect(() => {
    reloadSlots();
  }, [reloadSlots]);

  // Atendimento que já aconteceu: registrado como CONCLUÍDO, com o recebimento
  // na data do atendimento. Nenhuma mensagem é oferecida nem enviada.
  async function saveRetroactive() {
    if (!time || !date) {
      setError("Informe a data e o horário em que o atendimento aconteceu.");
      return;
    }
    const start = new Date(`${date}T${time}:00`);
    if (!isRetroactive(start)) {
      setError("Lançamento retroativo é para atendimento que já aconteceu. Escolha uma data ou horário no passado.");
      return;
    }
    setSaving(true);
    setError(null);
    const { data, error: err } = await createClient().rpc("create_retroactive_appointment", {
      p_company_id: companyId,
      p_client_id: clientId,
      p_service_id: serviceId,
      p_professional_member_id: professionalId,
      p_scheduled_start: start.toISOString(),
      p_scheduled_end: new Date(start.getTime() + totals({ price, minutes: duration }, extras).minutes * 60000).toISOString(),
      p_price: totals({ price, minutes: duration }, extras).price,
      p_payment_status: payStatus,
      p_method: payMethod,
      p_notes: notes || null,
    });
    setSaving(false);
    if (err) {
      setError(concludedErrorMessage(err.code, err.message).message);
      return;
    }
    if (extras.length > 0) {
      await createClient().rpc("set_appointment_extra_services", { p_appointment_id: data as string, p_items: extras });
    }
    router.push(`/agenda/${data as string}`);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const extrasProblem = extraItemsProblem(extras);
    if (extrasProblem) {
      setError(extrasProblem);
      return;
    }
    if (retro) {
      await saveRetroactive();
      return;
    }
    if (!time) {
      setError("Escolha um horário disponível.");
      return;
    }
    // 0053: horário já ocupado e a opção ligada -> pergunta antes de gravar.
    if (allowSimul && occupiedTimes.has(time)) {
      const overlaps = await loadOverlaps();
      if (overlaps.length > 0) {
        setPendingOverlap(overlaps);
        return;
      }
    }
    await save(false);
  }

  // Quem já está no horário escolhido (nome e hora), para a pergunta.
  async function loadOverlaps(): Promise<OverlapInfo[]> {
    const tot = totals({ price, minutes: duration }, extras);
    const start = new Date(`${date}T${time}:00`);
    const end = new Date(start.getTime() + tot.minutes * 60000);
    const dayStart = new Date(`${date}T00:00:00`);
    const dayEnd = new Date(`${date}T23:59:59`);
    const { data } = await createClient()
      .from("appointments")
      .select("id, scheduled_start, scheduled_end, status, clients(name)")
      .eq("company_id", companyId)
      .eq("professional_member_id", professionalId)
      .gte("scheduled_start", dayStart.toISOString())
      .lt("scheduled_start", dayEnd.toISOString());
    return findOverlaps((data as unknown as Parameters<typeof findOverlaps>[0]) ?? [], start, end);
  }

  async function confirmSimultaneous() {
    await save(true);
  }

  async function save(allowOverlap: boolean) {
    setSaving(true);
    setError(null);

    const tot = totals({ price, minutes: duration }, extras);
    const scheduledStart = new Date(`${date}T${time}:00`);
    const scheduledEnd = new Date(scheduledStart.getTime() + tot.minutes * 60000);

    const supabase = createClient();
    // Com serviços adicionais: atendimento + adicionais numa ÚNICA operação (0033).
    // Sem adicionais: a gravação direta de sempre. O sinal vai junto nos dois
    // casos, para a confirmação automática (0018) já nascer com o parágrafo.
    const deposit = depositDecision.required
      ? { deposit_required: true, deposit_amount: depositDecision.amount, deposit_status: "pendente" as const }
      : null;
    const { data: inserted, error } = extras.length > 0
      ? await supabase.rpc("create_appointment_with_extras", {
          p_company_id: companyId, p_client_id: clientId, p_service_id: serviceId, p_professional_member_id: professionalId,
          p_scheduled_start: scheduledStart.toISOString(), p_scheduled_end: scheduledEnd.toISOString(),
          p_price: tot.price, p_notes: notes || null, p_extras: extras,
          ...(allowOverlap ? { p_allow_overlap: true } : {}),
          ...(deposit ? { p_deposit_required: true, p_deposit_amount: deposit.deposit_amount } : {}),
        }).then((r) => ({ data: r.data ? { id: r.data as string } : null, error: r.error }))
      // .select("id").single(): só seguimos (e só oferecemos o WhatsApp) quando o
      // banco CONFIRMOU a gravação e devolveu o registro.
      : await supabase.from("appointments").insert({
      company_id: companyId,
      client_id: clientId,
      service_id: serviceId,
      professional_member_id: professionalId,
      scheduled_start: scheduledStart.toISOString(),
      scheduled_end: scheduledEnd.toISOString(),
      price: tot.price,
      notes: notes || null,
      status: "agendado",
      ...(allowOverlap ? { overlap_ok: true } : {}),
      ...(deposit ?? {}),
    }).select("id").single();

    setSaving(false);
    if (error) {
      setPendingOverlap(null);
      // 23P01 = violação da exclusion constraint de conflito de horário —
      // a autoridade final continua sendo o banco, mesmo com o aviso
      // antecipado da grade de horários acima.
      if (needsOverlapConfirmation(error.code)) {
        // o banco pediu a confirmação (ligado, mas a tela ainda não tinha perguntado): pergunta agora
        const overlaps = await loadOverlaps();
        setPendingOverlap(overlaps);
      } else if (error.code === "23P01") {
        setPendingOverlap(null);
        setError("Esse horário acabou de ser ocupado por outro atendimento. Escolha outro horário.");
        reloadSlots();
      } else if (error.code === "AUE04" || error.code === "AUE06") {
        setError(error.message);
      } else {
        setError("Não foi possível criar o agendamento. Tente novamente.");
      }
      return;
    }

    if (!inserted) {
      setError("Não foi possível confirmar a gravação do agendamento. Confira na agenda antes de tentar de novo.");
      return;
    }

    // Agendamento salvo. Monta a confirmação; NADA é enviado: o link só abre o
    // WhatsApp com o texto pronto, e quem envia é a profissional.
    const client = clients.find((c) => c.id === clientId);
    const service = services.find((s) => s.id === serviceId);
    const prof = professionals.find((p) => p.id === professionalId);
    const names = displayNames.get(professionalId);
    const professionalName =
      resolveSignatureName({ displayName: names?.display, fullName: names?.full ?? prof?.name }) ?? null;
    // Formato escolhido pela empresa (0027): mensagens do sistema ou mensagem própria.
    // Ausente (0027 não aplicada) ou erro => mensagens do sistema, como antes.
    const { data: msgSettings } = await supabase.rpc("wa_get_message_settings", { p_company_id: companyId });
    const ms = (msgSettings ?? null) as { mode?: string; template?: string | null } | null;
    const message = buildConfirmationMessage({
      customTemplate: ms?.mode === "custom" ? ms.template ?? null : null,
      clientName: client?.name ?? "",
      startsAt: scheduledStart,
      durationMinutes: duration,
      serviceName: servicesLabel([service?.name, ...extras.map((e) => services.find((x) => x.id === e.service_id)?.name)]),
      professionalName,
      businessName: companyName,
      variantSeed: inserted.id,
      // Sinal pendente: o parágrafo vai no fim da mensagem (manual e automática).
      deposit: depositDecision.required && depositSettings
        ? { amount: depositDecision.amount, pixKey: depositSettings.pixKey, policy: depositSettings.policy }
        : null,
    });
    // Confirmação AUTOMÁTICA (0018): o banco já decidiu na mesma transação do
    // agendamento. Se ela está na fila, o wa.me some (evita mensagem em dobro).
    // RPC ausente (0018 não aplicada) ou erro => tela como antes.
    let confirmation: ConfirmationView | null = null;
    try {
      const { data: conf, error: confError } = await supabase.rpc("wa_get_appointment_confirmation", {
        p_appointment_id: inserted.id,
      });
      if (!confError) confirmation = describeConfirmation(parseConfirmation(conf));
    } catch {
      confirmation = null;
    }
    toast.success("Agendamento criado com sucesso."); // só depois que o banco confirmou a gravação
    setCreated({
      id: inserted.id,
      confirmation,
      clientId,
      clientName: client?.name ?? "",
      serviceName: servicesLabel([service?.name, ...extras.map((e) => services.find((x) => x.id === e.service_id)?.name)]),
      startsAt: scheduledStart,
      professionalName,
      whatsappUrl: whatsappChatLink(client?.phone, client?.phone_normalized, message),
      reach: whatsappReach(client?.phone, client?.phone_normalized),
    });
  }

  function closeCreated() {
    router.push("/agenda");
    router.refresh();
  }

  // Confirmação visual depois de agendar.
  if (created) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-5 pb-4">
        <div className="flex items-center gap-2.5">
          <CheckCircle2 className="size-6 text-success" />
          <h1 className="page-title">Agendamento confirmado</h1>
        </div>

        <Card className="space-y-3">
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Cliente</span>
            <span className="text-right font-medium text-ink-800">{created.clientName}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Serviço</span>
            <span className="text-right font-medium text-ink-800">{created.serviceName}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Data</span>
            <span className="font-medium text-ink-800">{format(created.startsAt, "dd/MM/yyyy")}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Horário</span>
            <span className="font-medium text-ink-800">{format(created.startsAt, "HH:mm")}</span>
          </div>
        </Card>

        <div className="space-y-2">
          {created.confirmation && (
            <Card>
              <WhatsappConfirmationStatus view={created.confirmation} />
            </Card>
          )}
          {created.confirmation && !created.confirmation.allowManual ? null : created.whatsappUrl ? (
            <>
              {/* Âncora (não window.open): o iOS não bloqueia e a profissional
                  confere a mensagem no WhatsApp antes de enviar. */}
              <a
                href={created.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded bg-ink-800 px-5 text-base font-semibold text-cream transition-colors hover:bg-ink-900"
              >
                <MessageCircle className="size-5" />
                Enviar confirmação pelo WhatsApp
              </a>
              <p className="text-center text-xs text-ink-400">
                Abre o WhatsApp com a mensagem pronta. Você revisa e decide se envia.
              </p>
            </>
          ) : (
            <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm text-ink-600">
              <Info className="mt-0.5 size-4 shrink-0 text-ink-400" />
              <span>
                {created.reach === "landline"
                  ? "O telefone cadastrado é fixo, então não dá para enviar pelo WhatsApp. "
                  : created.reach === "invalid"
                    ? "O telefone cadastrado não parece válido, então não dá para abrir o WhatsApp. "
                    : "Esta cliente não tem telefone cadastrado, então não dá para enviar pelo WhatsApp. "}
                O agendamento já está salvo.{" "}
                <Link href={`/clientes/${created.clientId}/editar`} className="font-semibold text-ink-800 underline">
                  Corrigir o telefone
                </Link>
              </span>
            </div>
          )}
          <Button variant="secondary" className="w-full" onClick={closeCreated}>
            Fechar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 pb-4">
      <Link href="/agenda" className="flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-800">
        <ChevronLeft className="size-4" />
        Agenda
      </Link>

      <h1 className="page-title">Novo agendamento</h1>

      {hoursConfigured === false && (
        <div className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-sm text-ink-700">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            Esta empresa ainda não tem horário de funcionamento cadastrado, então nenhum horário aparecerá como
            disponível. Peça para configurar o horário de funcionamento (ainda não temos uma tela para isso).
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Select label="Cliente" required value={clientId} onChange={(e) => setClientId(e.target.value)}>
          <option value="" disabled>
            Selecione...
          </option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        {!clientsLoaded ? (
          <p className="-mt-2 text-xs text-ink-400">Carregando clientes...</p>
        ) : showQuickClient ? (
          <div className="space-y-3 rounded-lg border border-ink-100 bg-sand/60 p-3">
            <p className="text-sm font-semibold text-ink-800">Nova cliente</p>
            <Input label="Nome" required value={quickName} onChange={(e) => setQuickName(e.target.value)} />
            <Input
              label="Telefone (WhatsApp)"
              type="tel"
              inputMode="tel"
              value={quickPhone}
              onChange={(e) => {
                setQuickPhone(e.target.value);
                setQuickError(null);
              }}
              placeholder="(11) 99999-0000"
            />
            {quickError && <p className="text-sm text-danger">{quickError}</p>}
            <div className="flex gap-2">
              <Button type="button" size="sm" loading={quickSaving} onClick={saveQuickClient}>
                {quickSaving ? "Salvando..." : "Salvar cliente"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setShowQuickClient(false);
                  setQuickError(null);
                }}
              >
                Cancelar
              </Button>
            </div>
          </div>
        ) : (
          <p className="-mt-2 text-xs text-ink-400">
            <button type="button" onClick={() => setShowQuickClient(true)} className="font-semibold text-ink-700 underline">
              Cadastrar nova cliente
            </button>
            {clients.length === 0 && " — nenhuma cliente cadastrada ainda"}
          </p>
        )}

        <Select label="Serviço" required value={serviceId} onChange={(e) => handleServiceChange(e.target.value)}>
          <option value="" disabled>
            Selecione...
          </option>
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {formatDuration(s.duration_minutes)}
            </option>
          ))}
        </Select>
        {!servicesLoaded ? (
          <p className="-mt-2 text-xs text-ink-400">Carregando serviços...</p>
        ) : (
          services.length === 0 && (
            <p className="-mt-2 text-xs text-ink-400">
              Nenhum serviço ativo —{" "}
              <a href="/mais/servicos/novo" className="font-semibold text-ink-700">
                cadastre um primeiro
              </a>
              .
            </p>
          )
        )}

        {/* Só aparece com 2+ profissionais ativas — com uma só, não criamos
            uma etapa desnecessária no formulário. */}
        {professionals.length > 1 && (
          <Select label="Profissional" required value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
            <option value="" disabled>
              Selecione...
            </option>
            {professionals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Input
            type="date"
            label="Data"
            required
            value={date}
            max={retro ? format(new Date(), "yyyy-MM-dd") : undefined}
            onChange={(e) => setDate(e.target.value)}
          />
          <NumberInput
            integer
            label="Duração (min)"
            required
            value={duration}
            onChange={setDuration}
            hint={serviceId ? undefined : "Vem do serviço escolhido."}
          />
        </div>

        {canManageConcluded(role) && (
          <div className="flex items-start justify-between gap-4 rounded-lg border border-ink-100 bg-sand/60 px-4 py-3" data-testid="retro-toggle">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink-800">Atendimento que já aconteceu</p>
              <p className="mt-0.5 text-xs text-ink-500">
                {retro
                  ? "Fica registrado como concluído, com o recebimento na data do atendimento. Nenhuma mensagem é enviada para a cliente."
                  : "Ligue para lançar um atendimento passado que não foi registrado, ou corrigir um lançamento. Não envia mensagem para a cliente."}
              </p>
            </div>
            <div className="pt-0.5">
              <Switch
                checked={retro}
                onChange={(v) => { setRetro(v); setTime(""); setError(null); }}
                label="Atendimento que já aconteceu (lançamento retroativo)"
              />
            </div>
          </div>
        )}

        {retro ? (
          <Input type="time" label="Horário em que aconteceu" required value={time} onChange={(e) => setTime(e.target.value)} />
        ) : (
        /* Grade de horários disponíveis — o aviso antecipado que o
            briefing pediu, calculado a partir de business_hours +
            blocked_times + agendamentos existentes da profissional. */
        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-ink-700">
            <Clock className="size-3.5" />
            Horário
          </label>
          {/* A dica da profissional só existe quando existe o campo de
              profissional no formulário (2+ ativas). Com uma só, ela já vem
              selecionada e não há o que escolher. */}
          {professionals.length > 1 && !professionalId ? (
            <p className="text-sm text-ink-400">Escolha a profissional para ver os horários livres.</p>
          ) : !serviceId ? (
            <p className="text-sm text-ink-400">Escolha um serviço para ver os horários livres.</p>
          ) : slotsLoading ? (
            <p className="text-sm text-ink-400">Calculando horários livres...</p>
          ) : slots.length === 0 ? (
            <p className="text-sm text-ink-400">
              {hoursConfigured === false
                ? "Nenhum horário de funcionamento cadastrado (veja o aviso acima)."
                : "Nenhum horário livre nesse dia. Tente outra data."}
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {slots.map((s) => {
                const occupied = allowSimul && occupiedTimes.has(s);
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setTime(s)}
                    title={occupied ? OCCUPIED_SLOT_HINT : undefined}
                    aria-label={occupied ? `${s}. ${OCCUPIED_SLOT_HINT}` : undefined}
                    className={cn(
                      "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                      time === s
                        ? "border-ink-800 bg-ink-800 text-cream"
                        : occupied
                          ? "border-dashed border-gold-500 bg-surface text-ink-700 hover:bg-sand/60"
                          : "border-ink-200 bg-surface text-ink-700 hover:bg-ink-50"
                    )}
                  >
                    {s}
                  </button>
                );
              })}
            </div>
          )}
          {allowSimul && occupiedTimes.size > 0 && slots.length > 0 && (
            <p className="mt-2 text-xs text-ink-500">Horário com borda pontilhada já tem cliente: o app pergunta antes de agendar junto.</p>
          )}
        </div>
        )}

        <NumberInput label="Valor (R$)" required value={price} onChange={setPrice} />

        <ExtraServicesEditor
          services={services}
          value={extras}
          onChange={setExtras}
          total={totals({ price, minutes: duration }, extras)}
        />

        {retro && (
          <div className="grid grid-cols-2 gap-3">
            <Select label="Recebimento" required value={payStatus} onChange={(e) => setPayStatus(e.target.value)}>
              <option value="pago">Pago</option>
              <option value="pendente">Pendente</option>
            </Select>
            <Select label="Forma de pagamento" required value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
              {SELECTABLE_PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABEL[m]}
                </option>
              ))}
            </Select>
          </div>
        )}

        <Textarea
          label="Observação (opcional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
        />

        {/* Sinal via Pix (Onda 1): só quando a regra combina. */}
        {depositDecision.required && (
          <div className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-sm text-ink-700">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              Este agendamento pede sinal de <strong>{formatMoney(depositDecision.amount)}</strong> via Pix.
              A cliente recebe a informação na confirmação.
            </span>
          </div>
        )}

        {error && <p className="text-sm text-danger">{error}</p>}

        <div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={() => router.push("/agenda")}>
            Cancelar
          </Button>
          <Button type="submit" loading={saving} className="flex-1">
            {saving ? "Salvando..." : "Criar agendamento"}
          </Button>
        </div>
      </form>

      <SimultaneousDialog
        open={pendingOverlap !== null}
        existing={pendingOverlap ?? []}
        clientName={clients.find((c) => c.id === clientId)?.name ?? ""}
        busy={saving}
        onConfirm={confirmSimultaneous}
        onCancel={() => setPendingOverlap(null)}
      />
    </div>
  );
}
