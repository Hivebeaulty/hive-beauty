"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useCompany } from "@/components/company-provider";
import { Bell } from "lucide-react";

// Sino de notificações da profissional (30/12/2026): marcação/pedido/
// remarcação pelo link gera aviso aqui e no WhatsApp do negócio, para ela
// nunca descobrir uma cliente nova só ao abrir a agenda. Contador de não
// lidas, atualizado ao trocar de tela, ao voltar o foco e a cada minuto.
// Sem a migration 0067, o sino simplesmente não aparece.
export function NotificationsBell({ className = "" }: { className?: string }) {
  const { companyId } = useCompany();
  const pathname = usePathname();
  const [unread, setUnread] = useState<number | null>(null);

  const load = useCallback(async () => {
    const { count, error } = await createClient()
      .from("company_notifications")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .is("read_at", null);
    if (error) {
      setUnread(null);
      return;
    }
    setUnread(count ?? 0);
  }, [companyId]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 60000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [load, pathname]);

  if (unread === null) return null;

  return (
    <Link
      href="/notificacoes"
      aria-label={unread > 0 ? `Notificações (${unread} não lidas)` : "Notificações"}
      className={
        "relative inline-flex size-9 items-center justify-center rounded-full text-ink-500 transition-colors hover:bg-sand hover:text-ink-800 " +
        className
      }
    >
      <Bell className="size-5" />
      {unread > 0 && (
        <span className="absolute -right-0.5 -top-0.5 inline-flex min-h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold leading-4 text-cream">
          {unread > 9 ? "9+" : unread}
        </span>
      )}
    </Link>
  );
}
