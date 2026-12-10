"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useSettingsSave, useSaveAllSettings } from "@/components/settings/settings-save";

// Dados da empresa: nome do negócio (companies.name — o único nome da
// empresa no sistema), telefone e e-mail (migration 0007).
// O botão de salvar é o único da página (ver settings-save.tsx).
export function CompanyNameCard({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  // false = a migration 0007 ainda não foi aplicada neste banco; a tela
  // continua funcionando só com o nome, em vez de quebrar.
  const [contactAvailable, setContactAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const saveAll = useSaveAllSettings();

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const full = await supabase.from("companies").select("name, phone, email").eq("id", companyId).single();
      if (!full.error) {
        setName(full.data?.name ?? "");
        setPhone(full.data?.phone ?? "");
        setEmail(full.data?.email ?? "");
      } else {
        setContactAvailable(false);
        const basic = await supabase.from("companies").select("name").eq("id", companyId).single();
        setName(basic.data?.name ?? "");
      }
      setLoading(false);
    })();
  }, [companyId]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    const payload = contactAvailable
      ? { name: name.trim(), phone: phone.trim() || null, email: email.trim() || null }
      : { name: name.trim() };
    const { error } = await createClient().from("companies").update(payload).eq("id", companyId);
    if (error) {
      toast.error("Não foi possível salvar os dados da empresa.");
      return false;
    }
    return true;
  }, [companyId, contactAvailable, name, phone, email, toast]);

  // Salva junto com as outras seções, pelo botão único da página.
  useSettingsSave("empresa", handleSave, !loading);

  // Telefone e e-mail vazios: é o número da empresa que o WhatsApp usa.
  const missingContact = !loading && contactAvailable && !phone.trim() && !email.trim();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveAll();
      }}
      className="space-y-3 rounded-lg border border-ink-100 bg-surface p-5"
    >
      <h2 className="text-sm font-semibold text-ink-700">Dados da empresa</h2>
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : (
        <>
          <Input label="Nome do negócio" value={name} onChange={(e) => setName(e.target.value)} />
          {contactAvailable && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Telefone / WhatsApp"
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="(11) 99999-0000"
                hint="Número do negócio — será usado na integração com WhatsApp."
              />
              <Input
                label="E-mail"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="contato@seunegocio.com"
              />
            </div>
          )}
          {missingContact && (
            <p className="rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">
              Adicione o telefone e o e-mail da empresa — é o número que o WhatsApp usa.
            </p>
          )}
        </>
      )}
    </form>
  );
}
