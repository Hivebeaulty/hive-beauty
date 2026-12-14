"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { PageHeader } from "@/components/ui/page-header";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonListItem } from "@/components/ui/skeleton";
import { formatMoney, formatDuration } from "@/lib/hive/format";
import { getPeriodRange, periodBoundsISO } from "@/lib/hive/period";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { Search, Plus, Scissors, ChevronRight } from "lucide-react";

type Service = {
  id: string;
  name: string;
  duration_minutes: number;
  price: number;
  active: boolean;
  category_id: string | null;
  image_url: string | null;
};
type Category = { id: string; name: string; sort_order: number };

const SEM_CATEGORIA = "__none__";

export default function ServicosPage() {
  const { companyId } = useCompany();
  const toast = useToast();
  const [services, setServices] = useState<Service[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  // Desempenho no mês: mesma base do Financeiro ("Por serviço") — atendimentos
  // concluídos do mês, sem nova consulta de regra (só a leitura que já existe lá).
  const [performance, setPerformance] = useState<Map<string, { count: number; total: number }>>(new Map());

  useEffect(() => {
    const supabase = createClient();
    const { start, end } = getPeriodRange("mes");
    const bounds = periodBoundsISO(start, end);
    Promise.all([
      supabase
        .from("services")
        .select("id, name, duration_minutes, price, active, category_id, image_url")
        .eq("company_id", companyId)
        .order("name"),
      supabase.from("service_categories").select("id, name, sort_order").eq("company_id", companyId).order("sort_order"),
      supabase
        .from("appointments")
        .select("price, service_id")
        .eq("company_id", companyId)
        .eq("status", "concluido")
        .gte("scheduled_start", bounds.from)
        .lte("scheduled_start", bounds.to),
    ]).then(([{ data: s }, { data: c }, { data: a }]) => {
      setServices((s as Service[]) ?? []);
      setCategories((c as Category[]) ?? []);
      const perf = new Map<string, { count: number; total: number }>();
      for (const row of (a as { price: number; service_id: string }[] | null) ?? []) {
        const cur = perf.get(row.service_id) ?? { count: 0, total: 0 };
        cur.count += 1;
        cur.total += Number(row.price) || 0;
        perf.set(row.service_id, cur);
      }
      setPerformance(perf);
      setLoading(false);
    });
  }, [companyId]);

  // Ativar/desativar direto na lista (otimista; volta atrás se o banco recusar).
  async function toggleActive(s: Service) {
    const next = !s.active;
    setServices((prev) => prev.map((x) => (x.id === s.id ? { ...x, active: next } : x)));
    const { error } = await createClient().from("services").update({ active: next }).eq("id", s.id);
    if (error) {
      setServices((prev) => prev.map((x) => (x.id === s.id ? { ...x, active: s.active } : x)));
      toast.error("Não foi possível atualizar o serviço. Tente novamente.");
    }
  }

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? services.filter((s) => s.name.toLowerCase().includes(q)) : services;

    const byCategory = new Map<string, Service[]>();
    for (const s of filtered) {
      const key = s.category_id ?? SEM_CATEGORIA;
      byCategory.set(key, [...(byCategory.get(key) ?? []), s]);
    }

    const groups = categories
      .filter((c) => byCategory.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, services: byCategory.get(c.id)! }));
    if (byCategory.has(SEM_CATEGORIA)) {
      groups.push({ id: SEM_CATEGORIA, name: "Sem categoria", services: byCategory.get(SEM_CATEGORIA)! });
    }
    // Inativos por último dentro de cada grupo, sem sumir da lista.
    for (const g of groups) g.services.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "pt-BR"));
    return groups;
  }, [services, categories, query]);

  const hasAny = services.length > 0;
  const hasResults = grouped.some((g) => g.services.length > 0);

  return (
    <div className="space-y-5 pb-4">
      <PageHeader
        title="Serviços"
        description="Toque em um serviço para editar. Use o interruptor para ativar ou desativar. O histórico de atendimentos é sempre mantido."
        actions={
          <Link href="/mais/servicos/novo">
            <Button size="sm">
              <Plus className="size-4" />
              Novo
            </Button>
          </Link>
        }
      />

      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-300" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar serviço..."
          className="pl-10"
        />
      </div>

      {loading ? (
        <div className="space-y-2">
          <SkeletonListItem />
          <SkeletonListItem />
        </div>
      ) : !hasAny ? (
        <EmptyState
          icon={Scissors}
         
          title="Ainda não há serviços cadastrados"
          description="Cadastre o que você oferece para começar a agendar atendimentos."
          action={
            <Link href="/mais/servicos/novo">
              <Button variant="secondary" size="sm">
                Adicionar serviço
              </Button>
            </Link>
          }
        />
      ) : !hasResults ? (
        <EmptyState icon={Search} title="Nenhum serviço encontrado" description="Tente buscar por outro nome." />
      ) : (
        <div className="space-y-6">
          {grouped.map((g) => (
            <div key={g.id}>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">{g.name}</h2>
              <div className="grid grid-cols-1 gap-2 lg:grid-cols-2 lg:gap-3">
                {g.services.map((s) => {
                  const perf = performance.get(s.id);
                  return (
                    <Card key={s.id} padding="sm" className={`flex items-center justify-between gap-3 ${!s.active ? "opacity-60" : ""}`}>
                      <Link href={`/mais/servicos/${s.id}`} className="flex min-w-0 flex-1 items-center justify-between gap-3">
                        {s.image_url && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={s.image_url} alt="" className="size-11 shrink-0 rounded-md object-cover" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-ink-800">{s.name}</p>
                          <p className="truncate text-xs text-ink-400">
                            {formatDuration(s.duration_minutes)}
                            {perf
                              ? ` · ${perf.count} venda${perf.count !== 1 ? "s" : ""} · ${formatMoney(perf.total)} neste mês`
                              : " · Nenhuma venda neste mês"}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {!s.active && <Badge tone="muted">Inativo</Badge>}
                          <span className="font-semibold text-ink-800">{formatMoney(s.price)}</span>
                          <ChevronRight className="size-4 text-ink-300" aria-label="Editar serviço" />
                        </div>
                      </Link>
                      <Switch
                        checked={s.active}
                        onChange={() => void toggleActive(s)}
                        label={`${s.active ? "Desativar" : "Ativar"} o serviço ${s.name}`}
                      />
                    </Card>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
