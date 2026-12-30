"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { CalendarClock } from "lucide-react";

// Pedidos pelo link aguardando aprovação (30/12/2026): cliente não habilitada
// pediu um horário, ou qualquer cliente pediu horário em dia sem atendimento
// (tarde inclusive — dia vazio nunca é marcação livre).
// O horário fica reservado até a profissional aprovar ou recusar aqui (ou na
// tela do agendamento). Sem a migration 0066, o cartão não aparece.

type Request = {
  id: string;
  scheduled_start: string;
  clients: { name: string } | { name: string }[] | null;
  services: { name: string } | { name: string }[] | null;
};

function nameOf(v: Request["clients"]): string {
  if (!v) return "Cliente";
  return (Array.isArray(v) ? v[0]?.name : v.name) ?? "Cliente";
}
function serviceOf(v: Request["services"]): string {
  if (!v) return "Atendimento";
  return (Array.isArray(v) ? v[0]?.name : v.name) ?? "Atendimento";
}

export function BookingRequestsCard({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [requests, setRequests] = useState<Request[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await createClient()
      .from("appointments")
      .select("id, scheduled_start, clients(name), services(name)")
      .eq("company_id", companyId)
      .eq("status", "aguardando_aprovacao")
      .gte("scheduled_start", new Date().toISOString())
      .order("scheduled_start", { ascending: true })
      .limit(10);
    if (!error) setRequests((data as Request[]) ?? []);
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, approve: boolean) {
    if (busyId) return;
    setBusyId(id);
    const { data, error } = await createClient().rpc("decide_booking_request", {
      p_appointment_id: id,
      p_approve: approve,
    });
    setBusyId(null);
    if (error) {
      toast.error("Não foi possível concluir. Tente novamente.");
      return;
    }
    const res = data as { decided?: boolean } | null;
    if (!res?.decided) {
      toast.error("Esse pedido já foi decidido.");
    } else {
      toast.success(approve ? "Horário aprovado — confirmação enviada no WhatsApp dela." : "Pedido recusado — avisamos a cliente no WhatsApp.");
    }
    void load();
  }

  if (requests.length === 0) return null;

  return (
    <Card className="border-warning/40">
      <h2 className="flex items-center gap-1.5 text-sm font-semibold text-ink-700">
        <CalendarClock className="size-4 text-warning" />
        Pedidos pelo link aguardando você ({requests.length})
      </h2>
      <p className="mt-1 text-xs text-ink-400">
        O horário fica reservado até você aprovar ou recusar.
      </p>
      <div className="mt-3 space-y-3">
        {requests.map((r) => (
          <div key={r.id} className="rounded-lg border border-ink-100 px-3 py-2.5">
            <Link href={`/agenda/${r.id}`} className="block">
              <p className="text-sm font-medium text-ink-800">
                {nameOf(r.clients)} · {serviceOf(r.services)}
              </p>
              <p className="text-xs text-ink-400">
                {new Date(r.scheduled_start).toLocaleString("pt-BR", {
                  weekday: "long",
                  day: "2-digit",
                  month: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "America/Sao_Paulo",
                })}
              </p>
            </Link>
            <div className="mt-2 flex gap-2">
              <Button size="sm" className="flex-1" disabled={busyId === r.id} onClick={() => void decide(r.id, true)}>
                Aprovar
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                disabled={busyId === r.id}
                onClick={() => void decide(r.id, false)}
              >
                Recusar
              </Button>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
