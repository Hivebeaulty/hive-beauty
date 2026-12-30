"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useSettingsSave } from "@/components/settings/settings-save";

// Agendamento online pela cliente (Onda 1, migration 0060).
// OPCIONAL por negócio, por decisão do Patrick: a chave geral abre o link
// para o público. Desligada, só clientes habilitadas no cadastro (e
// remarcação liberada) usam o link — habilitar uma cliente já ativa o
// link para ela, sem depender desta chave (ajuste de 30/12 à noite).
// O botão de salvar é o único da página (ver settings-save.tsx).
export function OnlineBookingCard({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<"todas" | "habilitadas">("todas");
  // false = a migration 0060 ainda não foi aplicada neste banco.
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("online_booking_enabled, online_booking_mode")
        .eq("id", companyId)
        .single();
      if (!error) {
        setEnabled(data?.online_booking_enabled ?? false);
        setMode(data?.online_booking_mode === "habilitadas" ? "habilitadas" : "todas");
      } else {
        // Banco sem a 0066: tenta só a coluna da 0060.
        const { data: legacy, error: legacyError } = await supabase
          .from("companies")
          .select("online_booking_enabled")
          .eq("id", companyId)
          .single();
        if (!legacyError) setEnabled(legacy?.online_booking_enabled ?? false);
        else setAvailable(false);
      }
      setLoading(false);
    })();
  }, [companyId]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!available) return true;
    const { error } = await createClient()
      .from("companies")
      .update({ online_booking_enabled: enabled, online_booking_mode: mode })
      .eq("id", companyId);
    if (error) {
      // Banco sem a 0066: salva só o liga/desliga da 0060.
      const { error: legacyError } = await createClient()
        .from("companies")
        .update({ online_booking_enabled: enabled })
        .eq("id", companyId);
      if (legacyError) {
        toast.error("Não foi possível salvar o agendamento online.");
        return false;
      }
    }
    return true;
  }, [companyId, available, enabled, mode, toast]);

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
              <p className="text-sm font-medium text-ink-800">Abrir o link para todas</p>
              <p className="text-xs text-ink-400">
                Ligado, qualquer cliente agenda pelo link do estúdio. Desligado, só clientes habilitadas
                no cadastro usam o link — habilitar uma cliente já ativa o link para ela.
              </p>
            </div>
            <Switch checked={enabled} onChange={setEnabled} label="Abrir o link para todas" />
          </div>
          {enabled && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-ink-800">Quem pode agendar pelo link</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setMode("todas")}
                  aria-pressed={mode === "todas"}
                  className={
                    "rounded-lg border px-3 py-2.5 text-left transition-colors " +
                    (mode === "todas"
                      ? "border-ink-800 bg-ink-800 text-cream"
                      : "border-ink-200 bg-surface text-ink-700 hover:border-ink-400")
                  }
                >
                  <span className="block text-sm font-semibold">Todas as clientes</span>
                  <span className={"mt-0.5 block text-xs " + (mode === "todas" ? "text-cream/80" : "text-ink-400")}>
                    Qualquer cliente marca direto pelo link.
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("habilitadas")}
                  aria-pressed={mode === "habilitadas"}
                  className={
                    "rounded-lg border px-3 py-2.5 text-left transition-colors " +
                    (mode === "habilitadas"
                      ? "border-ink-800 bg-ink-800 text-cream"
                      : "border-ink-200 bg-surface text-ink-700 hover:border-ink-400")
                  }
                >
                  <span className="block text-sm font-semibold">Só as habilitadas</span>
                  <span className={"mt-0.5 block text-xs " + (mode === "habilitadas" ? "text-cream/80" : "text-ink-400")}>
                    Você habilita cliente a cliente no cadastro. As outras pedem pelo link e você aprova.
                  </span>
                </button>
              </div>
              <p className="text-xs text-ink-400">
                Pelo link, os horários oferecidos são só os colados em um atendimento já marcado — sem abrir buraco
                na sua agenda. Dia sem atendimento sempre depende da sua aprovação. Toda marcação, pedido e
                remarcação pelo link te avisa aqui na Sócia e no WhatsApp do negócio.
              </p>
            </div>
          )}
          <div className="space-y-2 rounded-md bg-ink-50/60 px-3 py-2.5">
              <p className="break-all text-xs text-ink-600">{publicUrl}</p>
              <Button variant="secondary" className="w-full" onClick={() => void copyLink()}>
                {copied ? "Link copiado!" : "Copiar link do estúdio"}
              </Button>
              <p className="text-xs text-ink-400">
                {enabled
                  ? "Esse é o link para a bio do Instagram e o QR do estúdio."
                  : "Com a chave desligada, esse link só funciona para clientes habilitadas no cadastro."}
              </p>
          </div>
        </>
      )}
    </div>
  );
}
