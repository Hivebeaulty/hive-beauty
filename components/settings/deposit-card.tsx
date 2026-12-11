"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { NumberInput } from "@/components/ui/number-input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useSettingsSave, useSaveAllSettings } from "@/components/settings/settings-save";
import { DEFAULT_CANCELLATION_POLICY } from "@/lib/hive/deposit";

// Sinal via Pix + política de cancelamento (Onda 1, migration 0060).
// ATIVÁVEL/DESATIVÁVEL por negócio, por decisão do Patrick: desligado,
// nenhum sinal é pedido. Ligado, o sinal é SELETIVO — só quando as regras
// abaixo combinam (cliente nova, valor e duração mínimos). A política aparece
// na reserva, na confirmação e no lembrete.
// O botão de salvar é o único da página (ver settings-save.tsx).
export function DepositCard({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [enabled, setEnabled] = useState(false);
  const [percent, setPercent] = useState(30);
  const [newClientsOnly, setNewClientsOnly] = useState(true);
  const [minPrice, setMinPrice] = useState(0);
  const [minDuration, setMinDuration] = useState(0);
  const [policy, setPolicy] = useState("");
  // false = a migration 0060 ainda não foi aplicada neste banco.
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const saveAll = useSaveAllSettings();

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("deposit_enabled, deposit_percent, deposit_new_clients_only, deposit_min_price, deposit_min_duration, cancellation_policy")
        .eq("id", companyId)
        .single();
      if (!error) {
        setEnabled(data?.deposit_enabled ?? false);
        setPercent(Number(data?.deposit_percent ?? 30));
        setNewClientsOnly(data?.deposit_new_clients_only ?? true);
        setMinPrice(Number(data?.deposit_min_price ?? 0));
        setMinDuration(Number(data?.deposit_min_duration ?? 0));
        setPolicy(data?.cancellation_policy ?? "");
      } else {
        setAvailable(false);
      }
      setLoading(false);
    })();
  }, [companyId]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!available) return true;
    const { error } = await createClient()
      .from("companies")
      .update({
        deposit_enabled: enabled,
        deposit_percent: Math.min(Math.max(percent, 1), 100),
        deposit_new_clients_only: newClientsOnly,
        deposit_min_price: minPrice > 0 ? minPrice : null,
        deposit_min_duration: minDuration > 0 ? minDuration : null,
        cancellation_policy: policy.trim() || null,
      })
      .eq("id", companyId);
    if (error) {
      toast.error("Não foi possível salvar o sinal e a política de cancelamento.");
      return false;
    }
    return true;
  }, [companyId, available, enabled, percent, newClientsOnly, minPrice, minDuration, policy, toast]);

  useSettingsSave("sinal-politica", handleSave, !loading);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveAll();
      }}
      className="space-y-3 rounded-lg border border-ink-100 bg-surface p-5"
    >
      <h2 className="text-sm font-semibold text-ink-700">Sinal via Pix e cancelamento</h2>
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : !available ? (
        <p className="text-sm text-ink-400">
          Disponível após a atualização do banco (migration 0060 da Onda 1).
        </p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink-800">Pedir sinal via Pix</p>
              <p className="text-xs text-ink-400">
                Desligado, nenhum sinal é pedido. Ligado, o sinal só é pedido quando as regras abaixo combinam.
              </p>
            </div>
            <Switch checked={enabled} onChange={setEnabled} label="Pedir sinal via Pix" />
          </div>
          {enabled && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <NumberInput
                  label="Sinal (% do serviço)"
                  value={percent}
                  onChange={setPercent}
                  hint="1 a 100"
                />
                <NumberInput
                  label="Só a partir de (R$)"
                  value={minPrice}
                  onChange={setMinPrice}
                  hint="0 = sem mínimo"
                />
                <NumberInput
                  label="Só a partir de (min)"
                  integer
                  value={minDuration}
                  onChange={setMinDuration}
                  hint="0 = sem mínimo"
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink-800">Só para clientes novas</p>
                  <p className="text-xs text-ink-400">Quem já foi atendida não paga sinal.</p>
                </div>
                <Switch checked={newClientsOnly} onChange={setNewClientsOnly} label="Só para clientes novas" />
              </div>
              <Textarea
                label="Política de cancelamento"
                value={policy}
                onChange={(e) => setPolicy(e.target.value)}
                placeholder={DEFAULT_CANCELLATION_POLICY}
                hint="Aparece na reserva, na confirmação e no lembrete. Vazio = texto padrão."
                rows={2}
              />
            </>
          )}
        </>
      )}
    </form>
  );
}
