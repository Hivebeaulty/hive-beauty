"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { Link2 } from "lucide-react";

// Botão de habilitar a cliente a agendar pelo link (30/12/2026). Ao habilitar,
// o banco enfileira a mensagem com o link no WhatsApp da profissional
// (set_client_online_booking, migration 0066). Sem a migration, o cartão
// simplesmente não aparece como erro — a profissional vê o aviso discreto.
export function ClienteAgendamentoLink({
  clientId,
  initialAllowed,
  archived,
}: {
  clientId: string;
  initialAllowed: boolean;
  archived: boolean;
}) {
  const toast = useToast();
  const [allowed, setAllowed] = useState(initialAllowed);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  async function toggle(next: boolean) {
    if (busy) return;
    setBusy(true);
    const { data, error } = await createClient().rpc("set_client_online_booking", {
      p_client_id: clientId,
      p_allowed: next,
    });
    setBusy(false);
    if (error) {
      setUnavailable(true);
      toast.error("Disponível após a atualização do banco (migration 0066).");
      return;
    }
    setAllowed(next);
    const res = data as { message_queued?: boolean; reason?: string } | null;
    if (next && res?.message_queued) {
      toast.success("Cliente habilitada — link enviado no WhatsApp dela.");
    } else if (next && res?.reason === "whatsapp_off") {
      toast.error("Cliente habilitada, mas o WhatsApp está desligado: envie o link manualmente.");
    } else if (next && res?.reason === "recipient_blocked") {
      toast.error("Cliente habilitada, mas ela não pode receber WhatsApp agora: envie o link manualmente.");
    } else {
      toast.success(next ? "Cliente habilitada a agendar pelo link." : "Cliente não agenda mais direto pelo link.");
    }
  }

  if (archived) return null;

  return (
    <Card className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-ink-700">
            <Link2 className="size-4 text-ink-400" />
            Agendamento pelo link
          </h2>
          <p className="mt-0.5 text-xs text-ink-400">
            {allowed
              ? "Ela agenda sozinha pelo link, nos horários colados na sua agenda — mesmo com o link fechado nas Configurações."
              : "Habilite para ela agendar sozinha pelo link, mesmo com o link fechado nas Configurações. Ao habilitar, ela recebe o link no WhatsApp."}
          </p>
        </div>
        <Switch
          checked={allowed}
          onChange={(v) => void toggle(v)}
          disabled={busy || unavailable}
          label="Habilitar agendamento pelo link"
        />
      </div>
      {unavailable && (
        <p className="text-xs text-ink-400">Disponível após a atualização do banco (migration 0066).</p>
      )}
    </Card>
  );
}
