"use client";

// Edição de agendamento. Mesmos campos e regras da criação (agenda/novo):
// horários livres da profissional (ignorando o próprio agendamento), duração e
// valor do serviço quando o serviço muda. A autoridade é o banco
// (update_appointment, migration 0022): RLS, conflito de horário, agendamento
// em aberto e "alterado por outra pessoa".
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { format } from "date-fns";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { getActiveProfessionals, getSlotGrid, type Professional, type SlotInfo } from "@/lib/hive/schedule";
import { findOverlaps, needsOverlapConfirmation, OCCUPIED_SLOT_HINT, type OverlapInfo } from "@/lib/hive/simultaneous";
import { SimultaneousDialog } from "@/components/agenda/simultaneous-dialog";
import { formatDuration } from "@/lib/hive/format";
import {
  canEditAppointment,
  canManageConcluded,
  concludedErrorMessage,
  concludedExpectedFrom,
  durationMinutesOf,
  editErrorMessage,
  editTimeOptions,
  expectedFrom,
  hasChanges,
  isValidTime,
  type AppointmentSnapshot,
} from "@/lib/hive/appointment-edit";
import { describeChangeNotice, parseChangeNotice, type ChangeNoticeView } from "@/lib/hive/whatsapp-change-notice";
import { PAYMENT_METHOD_LABEL, SELECTABLE_PAYMENT_METHODS } from "@/lib/hive/payment-methods";
import { ExtraServicesEditor } from "@/components/agenda/extra-services-editor";
import { extraItemsProblem, sameExtras, totals, type ExtraItem } from "@/lib/hive/extra-services";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CheckCircle2, Clock, Info, MessageCircle } from "lucide-react";
import { useToast } from "@/components/ui/toast";

type Option = { id: string; name: string };
type ServiceOption = { id: string; name: string; duration_minutes: number; price: number; active: boolean };
type Done = { changed: boolean; notice: ChangeNoticeView | null; clientChanged: boolean; concluded?: boolean };

const SELECT = "client_id, service_id, professional_member_id, scheduled_start, scheduled_end, price, status, notes";

export default function EditarAgendamentoPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { companyId, role } = useCompany();
  const toast = useToast();

  const [original, setOriginal] = useState<AppointmentSnapshot | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [clients, setClients] = useState<Option[]>([]);
  const [services, setServices] = useState<ServiceOption[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);

  const [clientId, setClientId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [professionalId, setProfessionalId] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [duration, setDuration] = useState(60);
  const [price, setPrice] = useState(0);
  const [notes, setNotes] = useState("");
  // atendimento concluído (0030): recebimento junto
  const [origPay, setOrigPay] = useState<{ status: string; method: string } | null>(null);
  const [payStatus, setPayStatus] = useState("pago");
  const [payMethod, setPayMethod] = useState("pix");
  // serviços adicionais (0033): a tela edita o PRINCIPAL + a lista; grava o total
  const [extras, setExtras] = useState<ExtraItem[]>([]);
  const [origExtras, setOrigExtras] = useState<ExtraItem[]>([]);
  const [primaryOrig, setPrimaryOrig] = useState({ minutes: 60, price: 0 });

  // Grade do dia (0053: com "mais de uma cliente no mesmo horário" ligado, os ocupados também entram, com pergunta).
  const [grid, setGrid] = useState<SlotInfo[]>([]);
  const [allowSimul, setAllowSimul] = useState(false);
  const [pendingOverlap, setPendingOverlap] = useState<OverlapInfo[] | null>(null);
  const slots = (allowSimul ? grid : grid.filter((g) => !g.occupied)).map((g) => g.time);
  const occupiedTimes = new Set(grid.filter((g) => g.occupied).map((g) => g.time));
  // "Outro horário": digitar a hora livremente (o banco ainda recusa conflito com outro atendimento)
  const [manualTime, setManualTime] = useState(false);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  // Carrega o agendamento e preenche o formulário com o que está salvo.
  const loadAppointment = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase.from("appointments").select(SELECT).eq("id", id).maybeSingle();
    if (!data) {
      setNotFound(true);
      return null;
    }
    const a = { ...(data as AppointmentSnapshot), price: Number((data as AppointmentSnapshot).price) };
    const start = new Date(a.scheduled_start);
    setOriginal(a);
    setClientId(a.client_id);
    setServiceId(a.service_id);
    setProfessionalId(a.professional_member_id);
    setDate(format(start, "yyyy-MM-dd"));
    setTime(format(start, "HH:mm"));
    const { data: ex } = await supabase
      .from("appointment_extra_services")
      .select("service_id, price, duration_minutes")
      .eq("appointment_id", id)
      .order("position");
    const exs = ((ex ?? []) as ExtraItem[]).map((e) => ({ service_id: e.service_id, price: Number(e.price), duration_minutes: e.duration_minutes }));
    const exTot = totals({ price: 0, minutes: 0 }, exs);
    const prim = { minutes: Math.max(5, durationMinutesOf(a) - exTot.minutes), price: Math.max(0, Math.round((a.price - exTot.price) * 100) / 100) };
    setExtras(exs);
    setOrigExtras(exs);
    setPrimaryOrig(prim);
    setDuration(prim.minutes);
    setPrice(prim.price);
    setNotes(a.notes ?? "");
    if (a.status === "concluido") {
      const { data: pay } = await supabase.from("payments").select("status, method").eq("appointment_id", id).maybeSingle();
      const pp = (pay as { status: string; method: string } | null) ?? null;
      setOrigPay(pp);
      if (pp) {
        setPayStatus(pp.status);
        setPayMethod(pp.method);
      }
    }
    return a;
  }, [id]);

  // Listas: ativos + o que o agendamento já usa (mesmo se arquivado/inativo depois).
  useEffect(() => {
    let alive = true;
    (async () => {
      const a = await loadAppointment();
      if (!alive || !a) return;
      const supabase = createClient();
      const [{ data: cl }, { data: sv }, profs] = await Promise.all([
        supabase.from("clients").select("id, name, archived_at").eq("company_id", companyId).order("name"),
        supabase.from("services").select("id, name, duration_minutes, price, active").eq("company_id", companyId).order("name"),
        getActiveProfessionals(supabase, companyId),
      ]);
      if (!alive) return;
      setClients(
        ((cl as (Option & { archived_at: string | null })[]) ?? []).filter((c) => !c.archived_at || c.id === a.client_id)
      );
      setServices(((sv as ServiceOption[]) ?? []).filter((s) => s.active || s.id === a.service_id));
      setProfessionals(profs);
    })();
    return () => {
      alive = false;
    };
  }, [companyId, loadAppointment]);

  function handleServiceChange(newId: string) {
    setServiceId(newId);
    const svc = services.find((s) => s.id === newId);
    // mesma regra da criação: serviço novo => duração e valor do serviço
    if (svc && newId !== original?.service_id) {
      setDuration(svc.duration_minutes);
      setPrice(Number(svc.price));
    } else if (original && newId === original.service_id) {
      setDuration(primaryOrig.minutes);
      setPrice(primaryOrig.price);
    }
  }

  // Horários livres (aviso antecipado; o banco continua sendo a autoridade).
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
      excludeAppointmentId: id,
    });
    setGrid(list);
    setSlotsLoading(false);
  }, [companyId, professionalId, date, duration, id, extras]);

  useEffect(() => {
    reloadSlots();
  }, [reloadSlots]);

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

  // O horário atual continua disponível no mesmo dia e com a mesma profissional, mesmo que a
  // duração ou o serviço mudem (se a nova duração bater em outro atendimento, o banco recusa).
  const originalTime = original ? format(new Date(original.scheduled_start), "HH:mm") : "";
  const keepsOriginalSlot =
    !!original &&
    date === format(new Date(original.scheduled_start), "yyyy-MM-dd") &&
    professionalId === original.professional_member_id;
  const timeOptions = editTimeOptions(slots, originalTime, keepsOriginalSlot);

  const concluded = original?.status === "concluido";
  useEffect(() => {
    if (!concluded && !manualTime && time && !timeOptions.includes(time)) setTime("");
  }, [timeOptions, time, concluded, manualTime]);

  // Serviços adicionais (0033): troca a lista de uma vez; false = deu erro (mensagem na tela).
  async function saveExtras(): Promise<boolean> {
    const { error: e } = await createClient().rpc("set_appointment_extra_services", { p_appointment_id: id, p_items: extras });
    if (e) {
      setSaving(false);
      setError(
        e.code === "AUE04" || e.code === "AUE06" || e.code === "42501"
          ? e.message
          : "Os dados principais foram salvos, mas a lista de serviços não. Tente salvar de novo."
      );
      await loadAppointment();
      return false;
    }
    return true;
  }

  // Concluído (0030): atendimento + recebimento juntos; nenhuma mensagem sai.
  async function saveConcluded(start: Date) {
    if (!original || !origPay) return;
    const tot = totals({ price, minutes: duration }, extras);
    const form = { clientId, serviceId, professionalId, start, durationMinutes: tot.minutes, price: tot.price, notes };
    const extrasChanged = !sameExtras(extras, origExtras);
    const mainChanged = hasChanges(original, form) || payStatus !== origPay.status || payMethod !== origPay.method;
    if (!mainChanged && !extrasChanged) {
      setDone({ changed: false, notice: null, clientChanged: false, concluded: true });
      return;
    }
    setSaving(true);
    setError(null);
    const { data, error: err } = !mainChanged ? { data: { changed: false }, error: null } : await createClient().rpc("edit_concluded_appointment", {
      p_appointment_id: id,
      p_service_id: serviceId,
      p_professional_member_id: professionalId,
      p_scheduled_start: start.toISOString(),
      p_scheduled_end: new Date(start.getTime() + tot.minutes * 60000).toISOString(),
      p_price: tot.price,
      p_payment_status: payStatus,
      p_method: payMethod,
      p_notes: notes,
      p_expected: concludedExpectedFrom(original, origPay.status),
      // correção da cliente (0034): atendimento e recebimento mudam juntos
      p_client_id: clientId,
    });
    if (err) {
      setSaving(false);
      const m = concludedErrorMessage(err.code, err.message);
      setError(m.message);
      if (m.reload) await loadAppointment();
      return;
    }
    if (extrasChanged && !(await saveExtras())) return;
    setSaving(false);
    const changedC = !!(data as { changed?: boolean } | null)?.changed || extrasChanged;
    if (changedC) toast.success("Alterações salvas. O Financeiro já reflete a mudança.");
    setDone({ changed: changedC, notice: null, clientChanged: false, concluded: true });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!original) return;
    if (!time || !isValidTime(time)) {
      setError(manualTime || concluded ? "Informe o horário." : "Escolha um horário disponível.");
      return;
    }
    const problem = extraItemsProblem(extras);
    if (problem) {
      setError(problem);
      return;
    }
    const start = new Date(`${date}T${time}:00`);
    const tot = totals({ price, minutes: duration }, extras);
    const form = { clientId, serviceId, professionalId, start, durationMinutes: tot.minutes, price: tot.price, notes };
    if (concluded) {
      await saveConcluded(start);
      return;
    }
    const extrasChanged = !sameExtras(extras, origExtras);
    const mainChanged = hasChanges(original, form);
    if (!mainChanged && !extrasChanged) {
      setDone({ changed: false, notice: null, clientChanged: false });
      return;
    }
    // 0053: mudou horário/duração/profissional e já tem cliente no horário (opção ligada) -> pergunta antes.
    const scheduleChanged =
      start.getTime() !== new Date(original.scheduled_start).getTime() ||
      tot.minutes !== Math.round((new Date(original.scheduled_end).getTime() - new Date(original.scheduled_start).getTime()) / 60000) ||
      professionalId !== original.professional_member_id;
    if (allowSimul && mainChanged && scheduleChanged) {
      const overlaps = await loadOverlaps(start, new Date(start.getTime() + tot.minutes * 60000));
      if (overlaps.length > 0) {
        setPendingOverlap(overlaps);
        return;
      }
    }
    await persist(false);
  }

  // Quem já está no horário escolhido (sem contar este atendimento), para a pergunta.
  async function loadOverlaps(start: Date, end: Date): Promise<OverlapInfo[]> {
    const dayStart = new Date(`${date}T00:00:00`);
    const dayEnd = new Date(`${date}T23:59:59`);
    const { data } = await createClient()
      .from("appointments")
      .select("id, scheduled_start, scheduled_end, status, clients(name)")
      .eq("company_id", companyId)
      .eq("professional_member_id", professionalId)
      .gte("scheduled_start", dayStart.toISOString())
      .lt("scheduled_start", dayEnd.toISOString());
    return findOverlaps((data as unknown as Parameters<typeof findOverlaps>[0]) ?? [], start, end, id);
  }

  async function persist(allowOverlap: boolean) {
    if (!original) return;
    const start = new Date(`${date}T${time}:00`);
    const tot = totals({ price, minutes: duration }, extras);
    const form = { clientId, serviceId, professionalId, start, durationMinutes: tot.minutes, price: tot.price, notes };
    const extrasChanged = !sameExtras(extras, origExtras);
    const mainChanged = hasChanges(original, form);
    setSaving(true);
    setError(null);
    const supabase = createClient();
    const { data, error: err } = !mainChanged ? { data: { changed: false }, error: null } : await supabase.rpc("update_appointment", {
      p_appointment_id: id,
      p_client_id: clientId,
      p_service_id: serviceId,
      p_professional_member_id: professionalId,
      p_scheduled_start: start.toISOString(),
      p_scheduled_end: new Date(start.getTime() + tot.minutes * 60000).toISOString(),
      p_price: tot.price,
      p_notes: notes,
      p_expected: expectedFrom(original),
      ...(allowOverlap ? { p_allow_overlap: true } : {}),
    });
    if (err) {
      setSaving(false);
      setPendingOverlap(null);
      if (needsOverlapConfirmation(err.code)) {
        // o banco pediu a confirmação (a tela ainda não tinha perguntado): pergunta agora
        setPendingOverlap(await loadOverlaps(start, new Date(start.getTime() + tot.minutes * 60000)));
        return;
      }
      const m = editErrorMessage(err.code);
      setError(m.message);
      if (m.reload) await loadAppointment();
      if (m.reloadSlots) reloadSlots();
      return;
    }
    if (extrasChanged && !(await saveExtras())) return;
    const r = (data ?? {}) as { changed?: boolean; client_changed?: boolean };
    // Aviso à cliente (remarcação), decidido pelo banco junto com a alteração.
    // Ausente (migration não aplicada) ou erro => nada é mostrado.
    let notice: ChangeNoticeView | null = null;
    if (r.changed) {
      const { data: n, error: nErr } = await supabase.rpc("wa_get_change_notice", { p_appointment_id: id });
      if (!nErr) notice = describeChangeNotice(parseChangeNotice(n), "reschedule");
    }
    setSaving(false);
    if (r.changed || extrasChanged) toast.success("Alterações salvas.");
    setDone({ changed: !!r.changed || extrasChanged, notice, clientChanged: !!r.client_changed });
  }

  if (notFound) {
    return <p className="py-10 text-center text-sm text-ink-500">Agendamento não encontrado.</p>;
  }
  if (!original) {
    return <p className="py-10 text-center text-sm text-ink-400">Carregando...</p>;
  }
  if (!canEditAppointment(original.status) && !(concluded && canManageConcluded(role) && origPay)) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <h1 className="page-title">Editar agendamento</h1>
        <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm text-ink-600">
          <Info className="mt-0.5 size-4 shrink-0 text-ink-400" />
          <span>
            {concluded
              ? "Atendimento concluído: só a administração da empresa pode editar."
              : "Só agendamentos em aberto ou concluídos podem ser editados. Este foi cancelado ou marcado como falta."}
          </span>
        </div>
        <Button variant="secondary" className="w-full" onClick={() => router.push(`/agenda/${id}`)}>
          Voltar
        </Button>
      </div>
    );
  }

  if (done) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <div className="flex flex-col items-center gap-2 py-4 text-center">
          <CheckCircle2 className="size-10 text-success" />
          <h1 className="text-xl font-semibold text-ink-800">{done.changed ? "Agendamento atualizado" : "Nada foi alterado"}</h1>
        </div>
        {done.concluded && done.changed && (
          <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm text-ink-600" role="status">
            <Info className="mt-0.5 size-4 shrink-0 text-ink-400" />
            <span>O Financeiro já reflete a mudança. Nenhuma mensagem foi enviada para a cliente.</span>
          </div>
        )}
        {done.notice && (
          <Card>
            <div className="flex items-start gap-2.5 text-sm" role="status" data-testid="wa-change-notice">
              <MessageCircle className="mt-0.5 size-4 shrink-0 text-ink-400" aria-hidden="true" />
              <p className="text-ink-600">{done.notice.text}</p>
            </div>
          </Card>
        )}
        {done.clientChanged && (
          <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-ink-50/60 px-4 py-3 text-sm text-ink-600">
            <Info className="mt-0.5 size-4 shrink-0 text-ink-400" />
            <span>A cliente foi trocada. Nenhuma mensagem automática é enviada nesse caso; avise as duas, se precisar.</span>
          </div>
        )}
        <Button className="w-full" onClick={() => { router.push(`/agenda/${id}`); router.refresh(); }}>
          Ver agendamento
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 pb-4">
      <h1 className="page-title">Editar agendamento</h1>

      {concluded && (
        <div className="flex items-start gap-2.5 rounded-lg border border-ink-200 bg-sand px-4 py-3 text-sm text-ink-700">
          <Info className="mt-0.5 size-4 shrink-0 text-gold-700" />
          <span>Atendimento concluído: as mudanças (inclusive trocar a cliente, para corrigir um lançamento) atualizam também o Financeiro. Nenhuma mensagem é enviada.</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Select label="Cliente" required value={clientId} onChange={(e) => setClientId(e.target.value)}>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>

        <Select label="Serviço" required value={serviceId} onChange={(e) => handleServiceChange(e.target.value)}>
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {formatDuration(s.duration_minutes)}
              {s.active ? "" : " (inativo)"}
            </option>
          ))}
        </Select>

        {(professionals.length > 1 || !professionals.some((p) => p.id === professionalId)) && (
          <Select label="Profissional" required value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
            {!professionals.some((p) => p.id === professionalId) && (
              <option value={professionalId} disabled>
                Profissional inativa — escolha outra
              </option>
            )}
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
            max={concluded ? format(new Date(), "yyyy-MM-dd") : undefined}
            onChange={(e) => setDate(e.target.value)}
          />
          <NumberInput integer label="Duração (minutos)" required value={duration} onChange={setDuration} />
        </div>

        {concluded ? (
          <Input type="time" label="Horário" required value={time} onChange={(e) => setTime(e.target.value)} />
        ) : (
        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-ink-700">
            <Clock className="size-3.5" />
            Horário
          </label>
          {manualTime ? (
            <div className="space-y-1.5">
              <Input type="time" aria-label="Horário" required value={time} onChange={(e) => setTime(e.target.value)} />
              <p className="text-xs text-ink-400">Use para um horário fora da grade. Se bater com outro atendimento, a Sócia avisa ao salvar.</p>
            </div>
          ) : slotsLoading ? (
            <p className="text-sm text-ink-400">Calculando horários livres...</p>
          ) : timeOptions.length === 0 ? (
            <p className="text-sm text-ink-400">Nenhum horário livre nesse dia. Tente outra data.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {timeOptions.map((s) => {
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
                    {keepsOriginalSlot && s === originalTime ? " · atual" : ""}
                  </button>
                );
              })}
            </div>
          )}
          <button
            type="button"
            className="mt-2 text-xs font-medium text-ink-500 underline-offset-2 hover:text-ink-700 hover:underline"
            onClick={() => {
              setManualTime((m) => !m);
              if (manualTime && time && !timeOptions.includes(time)) setTime("");
            }}
          >
            {manualTime ? "Escolher entre os horários livres" : "Outro horário"}
          </button>
        </div>

        )}

        <NumberInput label="Valor (R$)" required value={price} onChange={setPrice} />

        <ExtraServicesEditor services={services} value={extras} onChange={setExtras} total={totals({ price, minutes: duration }, extras)} />

        {concluded && (
          <div className="grid grid-cols-2 gap-3">
            <Select label="Recebimento" required value={payStatus} onChange={(e) => setPayStatus(e.target.value)}>
              <option value="pago">Pago</option>
              <option value="pendente">Pendente</option>
              {payStatus === "parcial" && <option value="parcial" disabled>Parcial (ajuste no Financeiro)</option>}
            </Select>
            <Select label="Forma de pagamento" required value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
              {!SELECTABLE_PAYMENT_METHODS.includes(payMethod as (typeof SELECTABLE_PAYMENT_METHODS)[number]) && (
                <option value={payMethod}>{PAYMENT_METHOD_LABEL[payMethod] ?? payMethod}</option>
              )}
              {SELECTABLE_PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABEL[m]}
                </option>
              ))}
            </Select>
          </div>
        )}

        <Textarea label="Observação (opcional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />

        {error && (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <Button type="button" variant="secondary" className="flex-1" onClick={() => router.push(`/agenda/${id}`)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" loading={saving} className="flex-1">
            {saving ? "Salvando..." : "Salvar alterações"}
          </Button>
        </div>
      </form>

      <SimultaneousDialog
        open={pendingOverlap !== null}
        existing={pendingOverlap ?? []}
        clientName={clients.find((c) => c.id === clientId)?.name ?? ""}
        busy={saving}
        onConfirm={() => persist(true)}
        onCancel={() => setPendingOverlap(null)}
      />
    </div>
  );
}
