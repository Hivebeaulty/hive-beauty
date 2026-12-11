// Onda 3, item 1 — Reativação de sumidas: o bloco de sugestão que aparece
// onde a profissional já olha (card Relacionamento no Início e aba Sumidas
// em Clientes). Fluxo: a sugestão aparece -> a profissional aprova (o texto
// exato é mostrado) -> ela confirma o envio no WhatsApp. Nada é enviado sem
// essa aprovação explícita. Descartar registra a decisão para a sugestão não
// reaparecer. Sem a migration 0063, o registro falha e a tela avisa, sem
// quebrar — o envio não acontece sem registro.
"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { sendErrorMessage } from "@/lib/hive/upcoming-message";
import {
  reactivationSendKey,
  suggestionLine,
  type ExistingReactivationRow,
  type ReactivationSuggestion,
} from "@/lib/hive/reactivation";

export function ReactivationSuggestionCard({
  suggestion,
  existing,
  companyId,
  onDone,
}: {
  suggestion: ReactivationSuggestion;
  existing: ExistingReactivationRow | null;
  companyId: string;
  onDone: () => void;
}) {
  const toast = useToast();
  const [phase, setPhase] = useState<"idle" | "approved">(existing?.status === "aprovada" ? "approved" : "idle");
  const [rowId, setRowId] = useState<string | null>(existing?.id ?? null);
  const [busy, setBusy] = useState(false);
  const messageText = existing?.status === "aprovada" ? existing.message_text : suggestion.messageText;

  async function saveDecision(status: "aprovada" | "descartada"): Promise<string | null> {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("reactivation_suggestions")
      .upsert(
        {
          company_id: companyId,
          client_id: suggestion.clientId,
          suggested_date: suggestion.slot.dateStr,
          suggested_time: suggestion.slot.time,
          service_id: suggestion.serviceId,
          service_name: suggestion.serviceName,
          message_text: suggestion.messageText,
          status,
          decided_at: new Date().toISOString(),
        },
        { onConflict: "client_id,suggested_date,suggested_time" }
      )
      .select("id")
      .single();
    if (error) {
      if (error.code === "42P01") {
        toast.error("Não foi possível registrar. A atualização do banco ainda não foi aplicada.");
      } else {
        toast.error("Não foi possível registrar. Tente novamente.");
      }
      return null;
    }
    return (data as { id: string } | null)?.id ?? null;
  }

  async function approve() {
    if (busy) return;
    setBusy(true);
    const id = await saveDecision("aprovada");
    setBusy(false);
    if (!id) return;
    setRowId(id);
    setPhase("approved");
  }

  async function dismiss() {
    if (busy) return;
    setBusy(true);
    const id = await saveDecision("descartada");
    setBusy(false);
    if (!id) return;
    onDone();
  }

  async function send() {
    if (busy || !rowId) return;
    if (!suggestion.phoneNormalized) {
      toast.error("Esta cliente não tem um celular válido para WhatsApp.");
      return;
    }
    setBusy(true);
    const { error } = await createClient().rpc("wa_send_message", {
      p_client_id: suggestion.clientId,
      p_body: messageText,
      p_idempotency_key: reactivationSendKey(rowId),
    });
    if (error) {
      setBusy(false);
      toast.error(sendErrorMessage(error.code, error.message));
      return;
    }
    const { error: updError } = await createClient()
      .from("reactivation_suggestions")
      .update({ status: "enviada", sent_at: new Date().toISOString(), send_key: reactivationSendKey(rowId) })
      .eq("id", rowId);
    setBusy(false);
    if (updError) {
      toast.error("A mensagem foi enviada, mas não consegui registrar o envio. Avise o suporte se ela reaparecer.");
      return;
    }
    toast.success("Mensagem enviada no WhatsApp.");
    onDone();
  }

  if (phase === "approved") {
    return (
      <div className="rounded-md border border-ink-200 bg-sand/40 p-3">
        <p className="text-xs font-medium text-ink-500">Mensagem para enviar — revise antes de confirmar:</p>
        <p className="mt-1.5 whitespace-pre-wrap text-sm text-ink-800">{messageText}</p>
        {!suggestion.phoneNormalized && (
          <p className="mt-2 text-xs text-warning">Sem celular válido para WhatsApp — o envio não vai funcionar.</p>
        )}
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button size="sm" onClick={send} disabled={busy}>
            Enviar no WhatsApp
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setPhase("idle")} disabled={busy}>
            Voltar
          </Button>
          <Button size="sm" variant="secondary" onClick={dismiss} disabled={busy}>
            Descartar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-md border border-ink-200 bg-sand/40 p-3">
      <p className="text-sm text-ink-700">{suggestionLine(suggestion)}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" onClick={approve} disabled={busy}>
          Aprovar
        </Button>
        <Button size="sm" variant="secondary" onClick={dismiss} disabled={busy}>
          Descartar
        </Button>
      </div>
    </div>
  );
}
