"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { getActiveProfessionals, type Professional } from "@/lib/hive/schedule";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { ChevronLeft } from "lucide-react";

// Lista de espera (Onda 1, migration 0060): quem quer um horário quando
// abrir. Quando um agendamento é cancelado, a Sócia avisa a primeira da lista
// no WhatsApp (notify_waitlist_for_cancelled); a primeira que responder fica
// com o horário — a profissional agenda por aqui.
// Sem a migration 0060, a tela mostra o aviso em vez de quebrar.

type Entry = {
  id: string;
  client_id: string;
  service_id: string | null;
  professional_member_id: string | null;
  desired_date: string | null;
  status: string;
  notified_at: string | null;
  created_at: string;
  clients: { name: string; phone: string | null } | null;
  services: { name: string } | null;
};

const STATUS_LABEL: Record<string, string> = {
  pendente: "Na lista",
  avisado: "Avisado",
  agendado: "Agendado",
  cancelado: "Removido",
};

export default function ListaEsperaPage() {
  const { companyId } = useCompany();
  const toast = useToast();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  const [services, setServices] = useState<{ id: string; name: string }[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);

  const [clientId, setClientId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [professionalId, setProfessionalId] = useState("");
  const [desiredDate, setDesiredDate] = useState("");
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("waitlist")
      .select("id, client_id, service_id, professional_member_id, desired_date, status, notified_at, created_at, clients(name, phone), services(name)")
      .eq("company_id", companyId)
      .order("created_at", { ascending: true });
    if (error) {
      setAvailable(false);
      setLoading(false);
      return;
    }
    setEntries(((data as unknown as Entry[]) ?? []));
    const { data: cls } = await supabase
      .from("clients")
      .select("id, name")
      .eq("company_id", companyId)
      .is("archived_at", null)
      .order("name");
    setClients((cls as { id: string; name: string }[]) ?? []);
    const { data: svcs } = await supabase
      .from("services")
      .select("id, name")
      .eq("company_id", companyId)
      .eq("active", true)
      .order("name");
    setServices((svcs as { id: string; name: string }[]) ?? []);
    setProfessionals(await getActiveProfessionals(supabase, companyId));
    setLoading(false);
  }, [companyId]);

  useEffect(() => {
    load();
  }, [load]);

  async function addEntry() {
    if (!clientId) {
      toast.error("Escolha a cliente.");
      return;
    }
    setAdding(true);
    const { error } = await createClient().from("waitlist").insert({
      company_id: companyId,
      client_id: clientId,
      service_id: serviceId || null,
      professional_member_id: professionalId || null,
      desired_date: desiredDate || null,
    });
    setAdding(false);
    if (error) {
      toast.error("Não foi possível adicionar à lista de espera.");
      return;
    }
    toast.success("Cliente na lista de espera.");
    setClientId("");
    setServiceId("");
    setProfessionalId("");
    setDesiredDate("");
    load();
  }

  async function setStatus(entry: Entry, status: "agendado" | "cancelado") {
    setBusyId(entry.id);
    const { error } = await createClient().from("waitlist").update({ status }).eq("id", entry.id);
    setBusyId(null);
    if (error) {
      toast.error("Não foi possível atualizar.");
      return;
    }
    toast.success(status === "agendado" ? "Marcado como agendado." : "Removido da lista de espera.");
    load();
  }

  const profName = (id: string | null) => professionals.find((p) => p.id === id)?.name ?? "Qualquer uma";
  const open = entries.filter((e) => e.status === "pendente" || e.status === "avisado");
  const done = entries.filter((e) => e.status === "agendado" || e.status === "cancelado");

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 pb-4">
      <Link href="/agenda" className="flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-800">
        <ChevronLeft className="size-4" />
        Agenda
      </Link>
      <h1 className="page-title">Lista de espera</h1>

      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : !available ? (
        <Card>
          <p className="text-sm text-ink-400">
            Disponível após a atualização do banco (migration 0060 da Onda 1).
          </p>
        </Card>
      ) : (
        <>
          <Card className="space-y-3">
            <h2 className="text-sm font-semibold text-ink-700">Adicionar à lista</h2>
            <Select label="Cliente" required value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">Escolha a cliente</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select label="Serviço (opcional)" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              <option value="">Qualquer serviço</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Select label="Profissional (opcional)" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
              <option value="">Qualquer uma</option>
              {professionals.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Input
              type="date"
              label="Dia desejado (opcional)"
              value={desiredDate}
              onChange={(e) => setDesiredDate(e.target.value)}
            />
            <Button className="w-full" loading={adding} onClick={() => void addEntry()}>
              Adicionar à lista
            </Button>
          </Card>

          {open.length === 0 ? (
            <p className="text-sm text-ink-400">Ninguém na lista de espera agora.</p>
          ) : (
            <div className="space-y-2">
              {open.map((e, i) => (
                <Card key={e.id} className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-medium text-ink-800">
                      {i + 1}. {e.clients?.name ?? "Cliente"}
                    </p>
                    <Badge tone={e.status === "avisado" ? "warning" : "success"}>
                      {STATUS_LABEL[e.status] ?? e.status}
                    </Badge>
                  </div>
                  <p className="text-sm text-ink-400">
                    {e.services?.name ?? "Qualquer serviço"} · {profName(e.professional_member_id)}
                    {e.desired_date
                      ? ` · ${new Date(`${e.desired_date}T12:00:00-03:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}`
                      : " · qualquer dia"}
                  </p>
                  {e.status === "avisado" && e.notified_at && (
                    <p className="text-xs text-ink-400">
                      Avisado no WhatsApp em{" "}
                      {new Date(e.notified_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}.
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Link
                      href={`/agenda/novo?cliente=${e.client_id}${e.desired_date ? `&data=${e.desired_date}` : ""}`}
                      className="flex-1"
                    >
                      <Button variant="secondary" className="w-full">
                        Agendar
                      </Button>
                    </Link>
                    <Button
                      variant="secondary"
                      className="flex-1"
                      loading={busyId === e.id}
                      disabled={busyId !== null}
                      onClick={() => void setStatus(e, "agendado")}
                    >
                      Já agendado
                    </Button>
                    <Button
                      variant="secondary"
                      loading={busyId === e.id}
                      disabled={busyId !== null}
                      onClick={() => void setStatus(e, "cancelado")}
                    >
                      Remover
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}

          {done.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-ink-700">Resolvidas</h2>
              {done.slice(-10).map((e) => (
                <p key={e.id} className="text-sm text-ink-400">
                  {e.clients?.name ?? "Cliente"} — {STATUS_LABEL[e.status] ?? e.status}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
