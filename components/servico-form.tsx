"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { formatDuration, formatMoney } from "@/lib/hive/format";

type ServiceFormData = {
  id: string;
  name: string;
  categoryName: string;
  duration_minutes: number;
  price: number;
  active: boolean;
  image_url?: string | null;
}

/** Uso do serviço (só na edição): valores e horários dos atendimentos antigos não mudam. */
export type ServicoUsage = { done: number; upcoming: number };

// Mesma lógica de sempre: categoria é texto livre que busca-ou-cria em
// service_categories (case-insensitive). A <datalist> só ajuda a reaproveitar
// o nome de uma categoria já existente sem digitar de novo — não é um
// sistema novo, é o mesmo "resolveCategoryId" de antes com uma sugestão.
export function ServicoForm({ initial, usage }: { initial?: ServiceFormData; usage?: ServicoUsage }) {
  const router = useRouter();
  const { companyId } = useCompany();
  const [name, setName] = useState(initial?.name ?? "");
  const [categoryName, setCategoryName] = useState(initial?.categoryName ?? "");
  const [existingCategories, setExistingCategories] = useState<string[]>([]);
  const [duration, setDuration] = useState(initial?.duration_minutes ?? 60);
  const [price, setPrice] = useState(initial?.price ?? 0);
  const [active, setActive] = useState(initial?.active ?? true);
  const [imageUrl, setImageUrl] = useState<string | null>(initial?.image_url ?? null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(initial?.image_url ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    createClient()
      .from("service_categories")
      .select("name")
      .eq("company_id", companyId)
      .then(({ data }) => setExistingCategories((data ?? []).map((c) => c.name)));
  }, [companyId]);

  async function resolveCategoryId(supabase: ReturnType<typeof createClient>) {
    const trimmed = categoryName.trim();
    if (!trimmed) return null;

    const { data: existing } = await supabase
      .from("service_categories")
      .select("id")
      .eq("company_id", companyId)
      .ilike("name", trimmed)
      .maybeSingle();
    if (existing) return existing.id;

    const { data: created, error } = await supabase
      .from("service_categories")
      .insert({ company_id: companyId, name: trimmed })
      .select("id")
      .single();
    if (error) throw error;
    return created.id;
  }

  function handleImageChange(file: File | null) {
    setImageFile(file);
    if (file) setImagePreview(URL.createObjectURL(file));
  }

  async function uploadImage(supabase: ReturnType<typeof createClient>): Promise<string | null> {
    if (!imageFile) return imageUrl;
    const ext = imageFile.name.split(".").pop()?.toLowerCase() || "jpg";
    const path = `${companyId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await supabase.storage.from("service-images").upload(path, imageFile, {
      contentType: imageFile.type || undefined,
    });
    if (error) throw error;
    return supabase.storage.from("service-images").getPublicUrl(path).data.publicUrl;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const supabase = createClient();

    try {
      const category_id = await resolveCategoryId(supabase);
      const image_url = await uploadImage(supabase);
      const payload = {
        company_id: companyId,
        category_id,
        name,
        duration_minutes: duration,
        price,
        active,
        image_url,
      };

      // Importante: isso NUNCA toca em appointments já criados. price e
      // duração (via scheduled_start/end) ficam gravados no próprio
      // atendimento na hora da criação — editar o serviço aqui não altera
      // histórico, só passa a valer para os próximos agendamentos.
      const { error } = initial
        ? await supabase.from("services").update(payload).eq("id", initial.id)
        : await supabase.from("services").insert(payload);

      if (error) throw error;
      router.push("/mais/servicos");
      router.refresh();
    } catch {
      setError("Não foi possível salvar. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Input
        label="Nome do serviço"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Ex: Alongamento em gel"
      />

      <div>
        <Input
          label="Categoria (opcional)"
          list="categorias-existentes"
          value={categoryName}
          onChange={(e) => setCategoryName(e.target.value)}
          placeholder="Ex: Unhas"
        />
        <datalist id="categorias-existentes">
          {existingCategories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <NumberInput
          integer
          label="Duração (min)"
          required
          value={duration}
          onChange={setDuration}
          hint={formatDuration(duration)}
        />
        <NumberInput
          label="Preço (R$)"
          required
          value={price}
          onChange={setPrice}
        />
      </div>
      {initial?.id && (
        <p className="-mt-2 text-xs text-ink-400">
          Mudar o preço ou a duração vale para os próximos agendamentos: os atendimentos já marcados ou realizados mantêm os
          valores e horários deles. Mudar o nome atualiza também como o serviço aparece nos atendimentos antigos.
        </p>
      )}

      {/* Imagem do procedimento (opcional): mostra o resultado para a
          cliente escolher, inclusive no agendamento online. */}
      <div className="rounded-lg border border-ink-100 p-4">
        <p className="text-sm font-medium text-ink-800">Foto do procedimento (opcional)</p>
        <p className="mt-0.5 text-xs text-ink-400">Aparece na lista de serviços e na página de agendamento online.</p>
        {imagePreview ? (
          <div className="mt-3 flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imagePreview} alt="" className="h-20 w-20 shrink-0 rounded-md object-cover" />
            <div className="flex flex-col gap-2">
              <label className="cursor-pointer text-sm font-medium text-ink-700 underline">
                Trocar foto
                <input type="file" accept="image/*" className="hidden"
                  onChange={(e) => handleImageChange(e.target.files?.[0] ?? null)} />
              </label>
              <button type="button" className="text-left text-sm text-danger"
                onClick={() => { setImageFile(null); setImageUrl(null); setImagePreview(null); }}>
                Remover foto
              </button>
            </div>
          </div>
        ) : (
          <label className="mt-3 inline-block cursor-pointer rounded-md border border-ink-200 px-3 py-2 text-sm font-medium text-ink-700">
            Adicionar foto
            <input type="file" accept="image/*" className="hidden"
              onChange={(e) => handleImageChange(e.target.files?.[0] ?? null)} />
          </label>
        )}
      </div>

      {/* Prévia — "informação operacional", não só campos soltos */}
      {name && (
        <div className="rounded-lg border border-ink-100 bg-ink-50/50 px-4 py-3 text-sm">
          <p className="font-semibold text-ink-800">{name}</p>
          <p className="text-ink-500">
            {formatMoney(price)} · {formatDuration(duration)}
          </p>
        </div>
      )}

      <div className="flex items-center gap-3 rounded-lg border border-ink-100 p-4">
        <Switch checked={active} onChange={setActive} label="Serviço ativo" />
        <div>
          <p className="text-sm font-medium text-ink-800">Serviço ativo</p>
          <p className="text-xs text-ink-400">Desativado, some das opções de novo atendimento — o histórico continua intacto.</p>
        </div>
      </div>

      {usage && (
        <div className="rounded-lg bg-sand px-4 py-3 text-xs text-ink-600" data-testid="servico-uso">
          <p>
            {usage.done === 0
              ? "Ainda não há atendimentos realizados com este serviço."
              : `${usage.done} atendimento${usage.done === 1 ? "" : "s"} realizado${usage.done === 1 ? "" : "s"} com este serviço — continua${usage.done === 1 ? "" : "m"} no histórico e nos relatórios.`}
          </p>
          {usage.upcoming > 0 && (
            <p className={!active && initial?.active ? "mt-1 font-medium text-ink-800" : "mt-1"}>
              {usage.upcoming} agendamento{usage.upcoming === 1 ? "" : "s"} futuro{usage.upcoming === 1 ? "" : "s"} com este serviço
              {!active && initial?.active ? " continuam valendo mesmo com o serviço desativado." : "."}
            </p>
          )}
        </div>
      )}

      {error && <p className="text-sm text-danger">{error}</p>}

      <Button type="submit" loading={saving} className="w-full">
        {saving ? "Salvando..." : "Salvar serviço"}
      </Button>
    </form>
  );
}
