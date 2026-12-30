"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { resolveBusinessWindows, type BusinessHourRow } from "@/lib/hive/schedule";
import { computeLinkSlots, type BookingMode } from "@/lib/hive/booking-window";
import { formatMoney } from "@/lib/hive/format";
import { parseBrazilPhone, formatBrazilPhone } from "@/lib/hive/phone";
import { DEFAULT_CANCELLATION_POLICY } from "@/lib/hive/deposit";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { CheckCircle2, Clock, CalendarDays, MessageCircle, Copy } from "lucide-react";

// Página pública do estúdio (Onda 1): a cliente agenda sozinha, sem app e
// sem login. Só abre quando o agendamento online está ligado nas Configurações
// do negócio (get_public_studio devolve null quando desligado). Nada aqui lê
// tabela de tenant diretamente — tudo passa pelas RPCs públicas da 0060.

const TZ = "America/Sao_Paulo";
const SP_OFFSET = "-03:00"; // Brasília, sem horário de verão desde 2019

type StudioService = { id: string; name: string; duration_minutes: number; price: number; image_url?: string | null };
type StudioProfessional = { id: string; name: string };
type Studio = {
  id: string;
  name: string;
  phone: string | null;
  online_booking_enabled?: boolean;
  online_booking_mode?: BookingMode;
  deposit_enabled: boolean;
  pix_key: string | null;
  cancellation_policy: string | null;
  services: StudioService[];
  professionals: StudioProfessional[];
  hours: BusinessHourRow[];
};

type DayRange = { start: string; end: string; status?: string };

function spYmd(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function spMinutes(iso: string): number {
  const d = new Date(iso);
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d)) {
    p[x.type] = x.value;
  }
  return Number(p.hour) * 60 + Number(p.minute);
}

function spNowMinutes(): number {
  return spMinutes(new Date().toISOString());
}

function weekdayShort(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00${SP_OFFSET}`);
  return new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, weekday: "short" }).format(d).replace(".", "");
}

function dayLabel(ymd: string, today: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const label = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
  if (ymd === today) return `Hoje · ${label}`;
  const [ty, tm, td] = today.split("-").map(Number);
  const tomorrow = new Date(Date.UTC(ty, tm - 1, td + 1));
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getTime() === tomorrow.getTime()) return `Amanhã · ${label}`;
  return `${weekdayShort(ymd)} · ${label}`;
}

function nextDays(n: number): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = 0; i < n; i++) {
    const d = new Date(now.getTime() + i * 86400000);
    out.push(spYmd(d));
  }
  return out;
}

export default function AgendarPage() {
  const params = useParams();
  const companyId = String(params.companyId ?? "");
  const toast = useToast();

  const [studio, setStudio] = useState<Studio | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [serviceId, setServiceId] = useState("");
  const [professionalId, setProfessionalId] = useState("");
  const [date, setDate] = useState(() => spYmd(new Date()));
  const [dayBlocked, setDayBlocked] = useState<DayRange[]>([]);
  const [dayBusy, setDayBusy] = useState<DayRange[]>([]);
  const [bookingStatus, setBookingStatus] = useState<{
    can_book_directly: boolean;
    can_request: boolean;
    client_allowed: boolean;
    master_enabled: boolean;
  } | null>(null);
  const [grant, setGrant] = useState<{ client_first_name: string | null; service_id: string | null; professional_member_id: string | null } | null>(null);
  const [rebookingToken, setRebookingToken] = useState<string | null>(null);
  const [requestMorning, setRequestMorning] = useState(false);
  const [emptyDayRequest, setEmptyDayRequest] = useState(false);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [time, setTime] = useState("");

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const [step, setStep] = useState<"form" | "confirm" | "done" | "requested" | "waitlist-done">("form");
  const [depositPreview, setDepositPreview] = useState<{ required: boolean; amount: number | null } | null>(null);
  const [booking, setBooking] = useState(false);
  const [bookError, setBookError] = useState<string | null>(null);
  const [booked, setBooked] = useState<{ depositRequired: boolean; depositAmount: number | null; pixKey: string | null } | null>(null);
  const [waitlistJoining, setWaitlistJoining] = useState(false);
  const [copiedPix, setCopiedPix] = useState(false);

  const days = useMemo(() => nextDays(14), []);
  const today = days[0];

  const service = studio?.services.find((s) => s.id === serviceId) ?? null;
  const professional = studio?.professionals.find((p) => p.id === professionalId) ?? null;

  // Estúdio: nome, serviços, profissionais e horários — só quando ligado.
  useEffect(() => {
    if (!companyId) return;
    createClient()
      .rpc("get_public_studio", { p_company_id: companyId })
      .then(({ data, error }) => {
        setLoading(false);
        if (error || !data) {
          setLoadError("Agendamento online indisponível neste estúdio.");
          return;
        }
        const st = data as Studio;
        setStudio(st);
        if (st.professionals.length === 1) setProfessionalId(st.professionals[0].id);
      });
  }, [companyId]);

  // Token de remarcação pós-cancelamento (?remarcar=...): libera esta
  // remarcação direto e pré-seleciona serviço/profissional.
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("remarcar");
    if (!token || !companyId) return;
    setRebookingToken(token);
    createClient()
      .rpc("get_rebooking_grant", { p_company_id: companyId, p_token: token })
      .then(({ data }) => {
        if (!data) return;
        const g = data as typeof grant;
        setGrant(g);
        if (g?.service_id) setServiceId(g.service_id);
        if (g?.professional_member_id) setProfessionalId(g.professional_member_id);
        if (g?.client_first_name) setName((prev) => prev || g.client_first_name || "");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  // A cliente deste celular marca direto ou pede aprovação? (modo restrito)
  useEffect(() => {
    const parsed = parseBrazilPhone(phone);
    if (!companyId || !parsed.ok || parsed.kind !== "mobile") {
      setBookingStatus(null);
      return;
    }
    const t = window.setTimeout(() => {
      createClient()
        .rpc("get_public_booking_status", { p_company_id: companyId, p_phone: phone })
        .then(({ data }) => setBookingStatus((data as typeof bookingStatus) ?? null));
    }, 400);
    return () => window.clearTimeout(t);
  }, [companyId, phone]);

  // Grade do dia: bloqueios + ocupados; a janela colada é calculada aqui
  // (computeLinkSlots) e conferida de novo no banco ao confirmar.
  const loadDay = useCallback(async () => {
    if (!studio || !professionalId || !date) return;
    setSlotsLoading(true);
    const { data } = await createClient().rpc("get_public_day", {
      p_company_id: companyId,
      p_professional_member_id: professionalId,
      p_date: date,
    });
    const day = (data ?? null) as { blocked: DayRange[]; busy: DayRange[] } | null;
    setDayBlocked(day?.blocked ?? []);
    setDayBusy(day?.busy ?? []);
    setSlotsLoading(false);
  }, [studio, professionalId, date, companyId]);

  useEffect(() => {
    setTime("");
    setRequestMorning(false);
    setEmptyDayRequest(false);
    void loadDay();
  }, [loadDay]);

  const mode: BookingMode = studio?.online_booking_mode ?? "todas";
  const masterEnabled = studio?.online_booking_enabled ?? true;
  // Habilitada marca direto mesmo com a chave geral desligada (o servidor
  // já devolve isso em can_book_directly); remarcação liberada também.
  const canDirect =
    !!grant ||
    (bookingStatus?.can_book_directly ?? (masterEnabled && mode === "todas"));
  // Sem chave geral, só habilitada/remarcação usa o link. Com a chave
  // ligada, qualquer cliente pode ao menos pedir (modo restrito aprova).
  const canUseLink = !!grant || masterEnabled || (bookingStatus?.can_request ?? false);
  const linkBlockedForClient = !canUseLink && bookingStatus !== null;
  // Dia vazio nunca é livre: tarde e manhã desse dia dependem de aprovação.
  const needsApproval = requestMorning || emptyDayRequest || !canDirect;

  const linkSlots = useMemo(() => {
    if (!studio || !service || !professionalId || !date) {
      return { direct: [] as string[], emptyDayRequest: [] as string[], morningRequest: [] as string[], emptyDay: false };
    }
    const weekday = new Date(`${date}T12:00:00${SP_OFFSET}`).getDay();
    const windows = resolveBusinessWindows(studio.hours, weekday, professionalId);
    const toRange = (r: DayRange) => ({ start: spMinutes(r.start), end: spMinutes(r.end) });
    const anchors = dayBusy
      .filter((r) => ["agendado", "confirmado", "em_atendimento", "concluido"].includes(r.status ?? "agendado"))
      .map(toRange);
    const all = computeLinkSlots({
      windows,
      appointments: dayBusy.map(toRange),
      blocked: dayBlocked.map(toRange),
      durationMinutes: service.duration_minutes,
      anchors,
      canRequestMorning: canDirect,
    });
    if (date === today) {
      const now = spNowMinutes();
      const future = (t: string) => {
        const [h, m] = t.split(":").map(Number);
        return h * 60 + m > now;
      };
      return {
        ...all,
        direct: all.direct.filter(future),
        emptyDayRequest: all.emptyDayRequest.filter(future),
        morningRequest: all.morningRequest.filter(future),
      };
    }
    return all;
  }, [studio, service, professionalId, date, dayBusy, dayBlocked, today, canDirect]);
  const slots = linkSlots.direct;
  const hasAnySlot =
    slots.length > 0 || linkSlots.emptyDayRequest.length > 0 || linkSlots.morningRequest.length > 0;

  function validateContact(): boolean {
    const parsed = parseBrazilPhone(phone);
    if (!name.trim()) {
      setPhoneError("Informe seu nome.");
      return false;
    }
    if (!parsed.ok) {
      setPhoneError(parsed.message);
      return false;
    }
    if (parsed.kind !== "mobile") {
      setPhoneError("Informe um celular com DDD, para receber a confirmação no WhatsApp.");
      return false;
    }
    setPhoneError(null);
    return true;
  }

  async function goToConfirm() {
    setBookError(null);
    if (!service || !professional || !time) return;
    if (!validateContact()) return;
    // Prévia do sinal, para a cliente ver o valor ANTES de confirmar.
    setDepositPreview(null);
    if (studio?.deposit_enabled && !needsApproval) {
      const { data } = await createClient().rpc("preview_deposit", {
        p_company_id: companyId,
        p_phone: phone,
        p_service_id: service.id,
        p_duration_minutes: service.duration_minutes,
      });
      const prev = data as { required: boolean; amount: number | null } | null;
      setDepositPreview(prev ?? { required: false, amount: null });
    }
    setStep("confirm");
  }

  async function confirmBooking() {
    if (!service || !professional || !time) return;
    setBooking(true);
    setBookError(null);
    const start = new Date(`${date}T${time}:00${SP_OFFSET}`);
    const end = new Date(start.getTime() + service.duration_minutes * 60000);
    const { data, error } = await createClient().rpc("book_online_appointment", {
      p_company_id: companyId,
      p_client_name: name.trim(),
      p_phone: phone,
      p_service_id: service.id,
      p_professional_member_id: professional.id,
      p_start: start.toISOString(),
      p_end: end.toISOString(),
      p_rebooking_token: grant ? rebookingToken : null,
      p_request_morning: requestMorning,
    });
    setBooking(false);
    if (error) {
      if (error.code === "23P01") {
        setBookError("Esse horário acabou de ser ocupado. Escolha outro horário.");
        setStep("form");
        void loadDay();
      } else {
        setBookError(error.message || "Não foi possível concluir o agendamento. Tente novamente.");
      }
      return;
    }
    const res = data as {
      deposit_required: boolean;
      deposit_amount: number | null;
      pix_key: string | null;
      needs_approval?: boolean;
    };
    setBooked({
      depositRequired: res.deposit_required,
      depositAmount: res.deposit_amount,
      pixKey: res.pix_key,
    });
    setStep(res.needs_approval ? "requested" : "done");
  }

  async function joinWaitlist() {
    if (!validateContact()) return;
    setWaitlistJoining(true);
    setBookError(null);
    const { error } = await createClient().rpc("join_waitlist_public", {
      p_company_id: companyId,
      p_client_name: name.trim(),
      p_phone: phone,
      p_service_id: serviceId || null,
      p_professional_member_id: professionalId || null,
      p_desired_date: date,
    });
    setWaitlistJoining(false);
    if (error) {
      setBookError(error.message || "Não foi possível entrar na lista de espera. Tente novamente.");
      return;
    }
    setStep("waitlist-done");
  }

  async function copyPix() {
    const pix = booked?.pixKey ?? studio?.pix_key ?? "";
    if (!pix) return;
    try {
      await navigator.clipboard.writeText(pix);
      setCopiedPix(true);
      toast.success("Chave Pix copiada.");
      window.setTimeout(() => setCopiedPix(false), 3000);
    } catch {
      toast.error("Não foi possível copiar. Anote a chave acima.");
    }
  }

  const policy = (studio?.cancellation_policy ?? "").trim() || DEFAULT_CANCELLATION_POLICY;
  const waLink = studio?.phone
    ? `https://wa.me/${studio.phone.replace(/\D/g, "")}`
    : null;

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-4 px-4 py-8">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  if (loadError || !studio) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-8">
        <Card className="space-y-2 text-center">
          <p className="font-semibold text-ink-800">Agendamento online indisponível</p>
          <p className="text-sm text-ink-400">
            Este estúdio não está com o agendamento online ligado. Fale com o estúdio pelo WhatsApp para marcar seu horário.
          </p>
        </Card>
      </div>
    );
  }

  // --- Confirmado ------------------------------------------------------------
  if (step === "done" && service && professional) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-5 px-4 py-8">
        <div className="flex items-center gap-2.5">
          <CheckCircle2 className="size-6 text-success" />
          <h1 className="page-title">Agendamento confirmado</h1>
        </div>
        <Card className="space-y-3">
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Estúdio</span>
            <span className="text-right font-medium text-ink-800">{studio.name}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Serviço</span>
            <span className="text-right font-medium text-ink-800">{service.name}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Profissional</span>
            <span className="text-right font-medium text-ink-800">{professional.name}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Data</span>
            <span className="font-medium text-ink-800">{dayLabel(date, today).replace(" · ", ", ")}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Horário</span>
            <span className="font-medium text-ink-800">{time}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Valor</span>
            <span className="font-medium text-ink-800">{formatMoney(service.price)}</span>
          </div>
        </Card>
        {booked?.depositRequired && booked.depositAmount !== null && (
          <Card className="space-y-2">
            <p className="text-sm font-semibold text-ink-800">Sinal de {formatMoney(booked.depositAmount)} via Pix</p>
            <p className="text-sm text-ink-600">
              Para confirmar seu horário, envie o sinal via Pix. Depois é só aguardar a confirmação no WhatsApp.
            </p>
            {booked.pixKey && (
              <>
                <p className="break-all rounded-md bg-ink-50/60 px-3 py-2 text-sm font-medium text-ink-800">
                  Chave Pix: {booked.pixKey}
                </p>
                <Button variant="secondary" className="w-full" onClick={() => void copyPix()}>
                  <Copy className="size-4" /> {copiedPix ? "Chave copiada!" : "Copiar chave Pix"}
                </Button>
              </>
            )}
            <p className="text-xs text-ink-400">{policy}</p>
          </Card>
        )}
        <p className="text-center text-sm text-ink-400">
          Você vai receber a confirmação no WhatsApp.
        </p>
        {waLink && (
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded bg-ink-800 px-5 text-base font-semibold text-cream transition-colors hover:bg-ink-900"
          >
            <MessageCircle className="size-5" />
            Falar com o estúdio no WhatsApp
          </a>
        )}
      </div>
    );
  }

  if (step === "requested" && service && professional) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-5 px-4 py-8">
        <div className="flex items-center gap-2.5">
          <Clock className="size-6 text-warning" />
          <h1 className="page-title">Pedido enviado</h1>
        </div>
        <Card className="space-y-2">
          <p className="text-sm text-ink-600">
            Você pediu {service.name} com {professional.name} em {dayLabel(date, today).replace(" · ", ", ")} às {time}.
          </p>
          <p className="text-sm text-ink-600">
            O horário fica reservado para você enquanto o estúdio confirma. Assim que aprovar, a confirmação chega
            no seu WhatsApp.
          </p>
        </Card>
        {waLink && (
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded bg-ink-800 px-5 text-base font-semibold text-cream transition-colors hover:bg-ink-900"
          >
            <MessageCircle className="size-5" />
            Falar com o estúdio no WhatsApp
          </a>
        )}
      </div>
    );
  }

  if (step === "waitlist-done") {
    return (
      <div className="mx-auto w-full max-w-lg space-y-5 px-4 py-8">
        <div className="flex items-center gap-2.5">
          <CheckCircle2 className="size-6 text-success" />
          <h1 className="page-title">Você entrou na lista de espera</h1>
        </div>
        <Card>
          <p className="text-sm text-ink-600">
            Quando abrir um horário{service ? ` de ${service.name}` : ""} em {dayLabel(date, today)}, a gente te avisa no WhatsApp.
            Quem responder primeiro fica com o horário.
          </p>
        </Card>
        {waLink && (
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded bg-ink-800 px-5 text-base font-semibold text-cream transition-colors hover:bg-ink-900"
          >
            <MessageCircle className="size-5" />
            Falar com o estúdio no WhatsApp
          </a>
        )}
      </div>
    );
  }

  // --- Confirmar ---------------------------------------------------------------
  if (step === "confirm" && service && professional && time) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-5 px-4 py-8">
        <h1 className="page-title">{needsApproval ? "Confira seu pedido" : "Confira seu agendamento"}</h1>
        <Card className="space-y-3">
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Estúdio</span>
            <span className="text-right font-medium text-ink-800">{studio.name}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Serviço</span>
            <span className="text-right font-medium text-ink-800">{service.name}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Profissional</span>
            <span className="text-right font-medium text-ink-800">{professional.name}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Data</span>
            <span className="font-medium text-ink-800">{dayLabel(date, today).replace(" · ", ", ")}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Horário</span>
            <span className="font-medium text-ink-800">{time}</span>
          </div>
          <div className="flex justify-between gap-4 text-sm">
            <span className="text-ink-400">Valor</span>
            <span className="font-medium text-ink-800">{formatMoney(service.price)}</span>
          </div>
        </Card>
        {needsApproval && (
          <Card>
            <p className="text-sm text-ink-600">
              {emptyDayRequest || requestMorning
                ? "Neste dia ainda não há atendimento marcado, então este horário depende da confirmação do estúdio. Ele fica reservado para você enquanto isso, e a resposta chega no seu WhatsApp."
                : "Este horário depende da confirmação do estúdio. Ele fica reservado para você enquanto isso, e a resposta chega no seu WhatsApp."}
            </p>
          </Card>
        )}
        {studio.deposit_enabled && depositPreview?.required && depositPreview.amount !== null && (
          <Card className="space-y-2">
            <p className="text-sm font-semibold text-ink-800">Sinal de {formatMoney(depositPreview.amount)} via Pix</p>
            <p className="text-sm text-ink-600">
              Para confirmar seu horário, envie o sinal após agendar. A chave Pix aparece na próxima tela.
            </p>
            <p className="text-xs text-ink-400">{policy}</p>
          </Card>
        )}
        {studio.deposit_enabled && !depositPreview?.required && (
          <p className="text-xs text-ink-400">{policy}</p>
        )}
        {bookError && (
          <p className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{bookError}</p>
        )}
        <div className="space-y-2">
          <Button className="w-full" loading={booking} onClick={() => void confirmBooking()}>
            {needsApproval ? "Enviar pedido" : "Confirmar agendamento"}
          </Button>
          <Button variant="secondary" className="w-full" onClick={() => setStep("form")}>
            Voltar
          </Button>
        </div>
      </div>
    );
  }

  // --- Formulário ---------------------------------------------------------------
  return (
    <div className="mx-auto w-full max-w-lg space-y-5 px-4 py-8">
      <div>
        <h1 className="page-title">{studio.name}</h1>
        <p className="text-sm text-ink-400">Agende seu horário online, sem baixar aplicativo.</p>
        {grant && (
          <p className="mt-2 rounded-md bg-gold-100 px-3 py-2 text-sm text-gold-700">
            Sua remarcação está liberada{grant.client_first_name ? `, ${grant.client_first_name}` : ""}: escolha um
            dos horários disponíveis abaixo.
          </p>
        )}
        {!grant && !masterEnabled && (
          <p className="mt-2 rounded-md bg-ink-50/60 px-3 py-2 text-sm text-ink-600">
            Neste estúdio, o agendamento pelo link é só para clientes habilitadas. Informe seu celular
            abaixo: se você for habilitada, é só escolher o horário.
          </p>
        )}
        {!grant && masterEnabled && mode === "habilitadas" && bookingStatus && !bookingStatus.can_book_directly && (
          <p className="mt-2 rounded-md bg-ink-50/60 px-3 py-2 text-sm text-ink-600">
            Escolha o horário e envie o pedido: o estúdio confirma e te avisa no WhatsApp. O horário fica reservado
            para você enquanto isso.
          </p>
        )}
      </div>

      <div className="space-y-3">
        <Select label="Serviço" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
          <option value="">Escolha o serviço</option>
          {studio.services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {formatMoney(s.price)} · {s.duration_minutes} min
            </option>
          ))}
        </Select>

        {service?.image_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={service.image_url} alt={service.name} className="h-44 w-full rounded-lg object-cover" />
        )}

        {studio.professionals.length > 1 && (
          <Select label="Profissional" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
            <option value="">Escolha a profissional</option>
            {studio.professionals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )}
        {studio.professionals.length === 1 && professional && (
          <p className="text-sm text-ink-400">
            Profissional: <span className="font-medium text-ink-700">{professional.name}</span>
          </p>
        )}

        {service && professionalId && (
          <>
            <div className="space-y-1.5">
              <p className="block text-sm font-medium text-ink-700">Dia</p>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {days.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDate(d)}
                    className={
                      "shrink-0 rounded-lg border px-3 py-2 text-sm transition-colors " +
                      (d === date
                        ? "border-ink-800 bg-ink-800 text-cream"
                        : "border-ink-200 bg-surface text-ink-700 hover:border-ink-400")
                    }
                  >
                    {dayLabel(d, today)}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="flex items-center gap-1.5 text-sm font-medium text-ink-700">
                <Clock className="size-4" /> Horário
              </p>
              {slotsLoading ? (
                <Skeleton className="h-10 w-full" />
              ) : !hasAnySlot ? (
                <Card className="space-y-2">
                  <p className="text-sm text-ink-600">Sem horários disponíveis neste dia.</p>
                  <p className="text-xs text-ink-400">
                    Deixe seu nome e telefone abaixo e entre na lista de espera — te avisamos no WhatsApp quando abrir um horário.
                  </p>
                </Card>
              ) : (
                <div className="space-y-3">
                  {slots.length > 0 && (
                    <div className="grid grid-cols-4 gap-2">
                      {slots.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => {
                            setTime(t);
                            setRequestMorning(false);
                            setEmptyDayRequest(false);
                          }}
                          className={
                            "rounded-lg border px-2 py-2 text-sm transition-colors " +
                            (t === time && !requestMorning && !emptyDayRequest
                              ? "border-ink-800 bg-ink-800 text-cream"
                              : "border-ink-200 bg-surface text-ink-700 hover:border-ink-400")
                          }
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  )}
                  {linkSlots.emptyDay && linkSlots.emptyDayRequest.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs text-ink-400">
                        Neste dia ainda não há atendimento marcado. Escolha um horário e envie o pedido:
                        o estúdio confirma e te avisa no WhatsApp. O horário fica reservado para você.
                      </p>
                      <div className="grid grid-cols-4 gap-2">
                        {linkSlots.emptyDayRequest.map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => {
                              setTime(t);
                              setRequestMorning(false);
                              setEmptyDayRequest(true);
                            }}
                            className={
                              "rounded-lg border border-dashed px-2 py-2 text-sm transition-colors " +
                              (t === time && emptyDayRequest
                                ? "border-ink-800 bg-ink-800 text-cream"
                                : "border-ink-300 bg-surface text-ink-700 hover:border-ink-400")
                            }
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {linkSlots.emptyDay && linkSlots.morningRequest.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs text-ink-400">
                        Prefere de manhã? Solicite um horário — o estúdio confirma e te avisa no WhatsApp.
                      </p>
                      <div className="grid grid-cols-4 gap-2">
                        {linkSlots.morningRequest.map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => {
                              setTime(t);
                              setRequestMorning(true);
                              setEmptyDayRequest(false);
                            }}
                            className={
                              "rounded-lg border border-dashed px-2 py-2 text-sm transition-colors " +
                              (t === time && requestMorning
                                ? "border-ink-800 bg-ink-800 text-cream"
                                : "border-ink-300 bg-surface text-ink-700 hover:border-ink-400")
                            }
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {linkSlots.emptyDay && !canDirect && (
                    <p className="text-xs text-ink-400">
                      Informe seu celular abaixo: se você for cliente habilitada, a opção de solicitar a
                      manhã também aparece aqui.
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        <Input
          label="Seu nome"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Como você quer ser chamada?"
          autoComplete="name"
        />
        <Input
          label="Seu celular (WhatsApp)"
          type="tel"
          inputMode="tel"
          value={phone}
          onChange={(e) => {
            setPhone(e.target.value);
            setPhoneError(null);
          }}
          onBlur={() => {
            const parsed = parseBrazilPhone(phone);
            if (phone.trim() && parsed.ok) setPhone(formatBrazilPhone(phone));
          }}
          placeholder="(11) 99999-0000"
          hint="É por aqui que você recebe a confirmação."
          error={phoneError ?? undefined}
          autoComplete="tel"
        />

        {bookError && (
          <p className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{bookError}</p>
        )}
        {linkBlockedForClient && (
          <p className="rounded-md bg-ink-50/60 px-3 py-2 text-sm text-ink-600">
            Este celular ainda não está habilitado a agendar pelo link neste estúdio. Fale com o estúdio
            pelo WhatsApp para marcar seu horário.
          </p>
        )}

        {!hasAnySlot && service && professionalId ? (
          <Button className="w-full" loading={waitlistJoining} onClick={() => void joinWaitlist()}>
            <CalendarDays className="size-4" /> Entrar na lista de espera
          </Button>
        ) : (
          <Button
            className="w-full"
            disabled={!service || !professionalId || !time || !canUseLink}
            onClick={() => void goToConfirm()}
          >
            {needsApproval ? "Ver resumo e enviar pedido" : "Ver resumo e confirmar"}
          </Button>
        )}
        {!masterEnabled && !grant && !bookingStatus && (
          <p className="text-center text-xs text-ink-400">
            Informe seu celular para liberar a confirmação: o link é só para clientes habilitadas.
          </p>
        )}
        <p className="text-center text-xs text-ink-400">
          Ao agendar, você concorda em receber a confirmação e os lembretes no WhatsApp.
        </p>
      </div>
    </div>
  );
}
