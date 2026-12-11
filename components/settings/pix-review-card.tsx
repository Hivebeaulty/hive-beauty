"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useSettingsSave, useSaveAllSettings } from "@/components/settings/settings-save";

// Pix e avaliações (Onda 1, migration 0060): chave Pix do negócio e link do
// Google Perfil da Empresa.
//   * A chave Pix é usada na cobrança de pendências e no sinal. É a chave
//     PARA RECEBER — feita para ser compartilhada com a cliente.
//   * O link do Google é o OPT-IN do pedido de avaliação: 1h depois do
//     atendimento, a Sócia manda o link no WhatsApp. Sem link, nada é enviado.
// O botão de salvar é o único da página (ver settings-save.tsx).
export function PixReviewCard({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [pixKey, setPixKey] = useState("");
  const [googleUrl, setGoogleUrl] = useState("");
  // false = a migration 0060 ainda não foi aplicada neste banco; a seção
  // mostra o aviso em vez de quebrar.
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const saveAll = useSaveAllSettings();

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("pix_key, google_review_url")
        .eq("id", companyId)
        .single();
      if (!error) {
        setPixKey(data?.pix_key ?? "");
        setGoogleUrl(data?.google_review_url ?? "");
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
      .update({ pix_key: pixKey.trim() || null, google_review_url: googleUrl.trim() || null })
      .eq("id", companyId);
    if (error) {
      toast.error("Não foi possível salvar o Pix e o link do Google.");
      return false;
    }
    return true;
  }, [companyId, available, pixKey, googleUrl, toast]);

  // Sem migration, não há nada para salvar — não bloqueia o botão único.
  useSettingsSave("pix-avaliacoes", handleSave, !loading);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveAll();
      }}
      className="space-y-3 rounded-lg border border-ink-100 bg-surface p-5"
    >
      <h2 className="text-sm font-semibold text-ink-700">Pix e avaliações</h2>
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
          <Input
            label="Chave Pix do negócio"
            value={pixKey}
            onChange={(e) => setPixKey(e.target.value)}
            placeholder="CPF, CNPJ, e-mail, telefone ou chave aleatória"
            hint="Usada na cobrança de pendências e no sinal. É a chave para receber — ela aparece para a cliente."
          />
          <Input
            label="Link do Google (avaliações)"
            value={googleUrl}
            onChange={(e) => setGoogleUrl(e.target.value)}
            placeholder="https://g.page/..."
            hint="Link do Perfil da Empresa no Google. 1h depois do atendimento, a Sócia manda esse link no WhatsApp da cliente. Sem link, o pedido não é enviado."
          />
        </>
      )}
    </form>
  );
}
