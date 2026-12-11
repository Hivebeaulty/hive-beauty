"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useSettingsSave } from "@/components/settings/settings-save";

// Agendamento online pela cliente (Onda 1, migration 0060).
// OPCIONAL por negócio, por decisão do Patrick: desligado, a página pública
// não abre e nada muda — a profissional continua marcando tudo. Ligado, a
// cliente agenda sozinha pelo link (que vai na bio do Instagram).
// O botão de salvar é o único da página (ver settings-save.tsx).
export function OnlineBookingCard({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [enabled, setEnabled] = useState(false);
  // false = a migration 0060 ainda não foi aplicada neste banco.
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("online_booking_enabled")
        .eq("id", companyId)
        .single();
      if (!error) setEnabled(data?.online_booking_enabled ?? false);
      else setAvailable(false);
      setLoading(false);
    })();
  }, [companyId]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!available) return true;
    const { error } = await createClient()
      .from("companies")
      .update({ online_booking_enabled: enabled })
      .eq("id", companyId);
    if (error) {
      toast.error("Não foi possível salvar o agendamento online.");
      return false;
    }
    return true;
  }, [companyId, available, enabled, toast]);

  useSettingsSave("agendamento-online", handleSave, !loading);

  const publicUrl =
    typeof window !== "undefined" ? `${window.location.origin}/agendar/${companyId}` : `/agendar/${companyId}`;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      toast.success("Link copiado.");
      window.setTimeout(() => setCopied(false), 3000);
    } catch {
      toast.error("Não foi possível copiar. Copie o link abaixo.");
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-ink-100 bg-surface p-5">
      <h2 className="text-sm font-semibold text-ink-700">Agendamento online</h2>
      {loading ? (
        <Skeleton className="h-10 w-full" />
      ) : !available ? (
        <p className="text-sm text-ink-400">
          Disponível após a atualização do banco (migration 0060 da Onda 1).
        </p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink-800">Permitir agendamento online</p>
              <p className="text-xs text-ink-400">
                A cliente agenda sozinha pelo link do estúdio, sem app e sem login. Desligado, só você marca horários.
              </p>
            </div>
            <Switch checked={enabled} onChange={setEnabled} label="Permitir agendamento online" />
          </div>
          {enabled && (
            <div className="space-y-2 rounded-md bg-ink-50/60 px-3 py-2.5">
              <p className="break-all text-xs text-ink-600">{publicUrl}</p>
              <Button variant="secondary" className="w-full" onClick={() => void copyLink()}>
                {copied ? "Link copiado!" : "Copiar link do estúdio"}
              </Button>
              <p className="text-xs text-ink-400">Esse é o link para a bio do Instagram e o QR do estúdio.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
