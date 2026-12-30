"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Bell, CalendarClock, CalendarCheck2, CalendarSync } from "lucide-react";

// Área de notificações da profissional (30/12/2026): tudo que acontece pelo
// link — marcação direta, pedido aguardando aprovação e remarcação — fica
// registrado aqui, além do aviso no WhatsApp do negócio. Abrir a tela marca
// como lidas (o sino zera); o pedido em si continua no Início até decidir.

type Notification = {
  id: string;
  kind: "marcacao_link" | "pedido_aprovacao" | "remarcacao_link";
  title: string;
  body: string;
  appointment_id: string | null;
  read_at: string | null;
  created_at: string;
};

const ICONS = {
  marcacao_link: CalendarCheck2,
  pedido_aprovacao: CalendarClock,
  remarcacao_link: CalendarSync,
} as const;

export default function NotificacoesPage() {
  const { companyId } = useCompany();
  const [items, setItems] = useState<Notification[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await createClient()
      .from("company_notifications")
      .select("id, kind, title, body, appointment_id, read_at, created_at")
      .eq("company_id", companyId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) {
      setUnavailable(true);
      setItems([]);
      return;
    }
    setItems((data as Notification[]) ?? []);
    // Viu a lista = leu. O sino zera; pedidos seguem no Início até decidir.
    await createClient().rpc("mark_company_notifications_read", { p_company_id: companyId });
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title flex items-center gap-2">
          <Bell className="size-6 text-ink-400" /> Notificações
        </h1>
        <p className="text-sm text-ink-400">
          Marcações, pedidos e remarcações pelo link aparecem aqui e no WhatsApp do negócio.
        </p>
      </div>

      {items === null ? (
        <div className="space-y-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : unavailable ? (
        <Card>
          <p className="text-sm text-ink-600">
            Disponível após a atualização do banco (migration 0067).
          </p>
        </Card>
      ) : items.length === 0 ? (
        <Card>
          <p className="text-sm text-ink-600">
            Nenhuma notificação por aqui ainda. Quando uma cliente marcar, pedir ou remarcar pelo link,
            você fica sabendo aqui e no WhatsApp do negócio.
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((n) => {
            const Icon = ICONS[n.kind] ?? Bell;
            const content = (
              <div className="flex gap-3">
                <span
                  className={
                    "mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full " +
                    (n.read_at ? "bg-ink-50 text-ink-400" : "bg-gold-100 text-gold-700")
                  }
                >
                  <Icon className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink-800">
                    {n.title}
                    {!n.read_at && <span className="ml-2 rounded-full bg-danger px-1.5 py-0.5 text-[10px] font-bold text-cream">nova</span>}
                  </p>
                  <p className="mt-0.5 text-sm text-ink-600">{n.body}</p>
                  <p className="mt-1 text-xs text-ink-400">
                    {new Date(n.created_at).toLocaleString("pt-BR", {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZone: "America/Sao_Paulo",
                    })}
                    {n.kind === "pedido_aprovacao" ? " · aprove ou recuse no Início" : ""}
                  </p>
                </div>
              </div>
            );
            return (
              <Card key={n.id} className={n.read_at ? undefined : "border-gold-300"}>
                {n.appointment_id ? (
                  <Link href={`/agenda/${n.appointment_id}`} className="block">
                    {content}
                  </Link>
                ) : (
                  content
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
