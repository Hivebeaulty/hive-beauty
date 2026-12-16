"use client";

// Onda 2, item 7 — Resumo da manhã: um card compacto, só apresentação.
// A página Início busca os números e passa por props; aqui não há regra nova.
// Cada linha só aparece quando há algo a mostrar.
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { useMoneyFormatter } from "@/components/money-privacy";
import { CalendarClock, Wallet, Cake, Clock3, ArrowRight } from "lucide-react";

export type MorningSummaryProps = {
  appointmentsToday: { name: string; time: string }[];
  appointmentsTodayTotal: number;
  todayRevenue: number;
  pendingCount: number;
  birthdaysToday: { id: string; name: string }[];
  firstGapLabel: string | null; // ex.: "hoje às 14h"
};

export function MorningSummary({
  appointmentsToday,
  appointmentsTodayTotal,
  todayRevenue,
  pendingCount,
  birthdaysToday,
  firstGapLabel,
}: MorningSummaryProps) {
  const formatMoney = useMoneyFormatter();
  const shown = appointmentsToday.slice(0, 3);
  const extra = appointmentsTodayTotal - shown.length;
  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold text-ink-700">Resumo da manhã</h2>
      <div className="space-y-3 text-sm">
        {appointmentsTodayTotal > 0 && (
          <div className="flex items-start gap-2.5">
            <CalendarClock className="mt-0.5 size-4 shrink-0 text-ink-400" />
            <div className="min-w-0">
              <p className="font-medium text-ink-800">
                {appointmentsTodayTotal} {appointmentsTodayTotal === 1 ? "atendimento" : "atendimentos"} hoje · entram{" "}
                {formatMoney(todayRevenue)}
              </p>
              <p className="truncate text-xs text-ink-400">
                {shown.map((a) => `${a.name} (${a.time})`).join(", ")}
                {extra > 0 ? ` e mais ${extra}` : ""}
              </p>
            </div>
          </div>
        )}
        {pendingCount > 0 && (
          <div className="flex items-start gap-2.5">
            <Wallet className="mt-0.5 size-4 shrink-0 text-ink-400" />
            <p className="min-w-0 flex-1 text-ink-700">
              {pendingCount} {pendingCount === 1 ? "pendência" : "pendências"} em aberto —{" "}
              <Link href="/financeiro" className="font-medium text-ink-800 underline">
                ver no Financeiro
              </Link>
            </p>
          </div>
        )}
        {birthdaysToday.length > 0 && (
          <div className="flex items-start gap-2.5">
            <Cake className="mt-0.5 size-4 shrink-0 text-ink-400" />
            <p className="min-w-0 flex-1 text-ink-700">
              Aniversário hoje:{" "}
              {birthdaysToday.map((b, i) => (
                <span key={b.id}>
                  {i > 0 ? ", " : ""}
                  <Link href={`/clientes/${b.id}`} className="font-medium text-ink-800 underline">
                    {b.name}
                  </Link>
                </span>
              ))}
            </p>
          </div>
        )}
        {firstGapLabel && (
          <div className="flex items-start gap-2.5">
            <Clock3 className="mt-0.5 size-4 shrink-0 text-ink-400" />
            <p className="min-w-0 flex-1 text-ink-700">
              Buraco {firstGapLabel} — dá pra encaixar alguém.{" "}
              <Link href="/agenda/novo" className="inline-flex items-center gap-0.5 font-medium text-ink-800 underline">
                Novo agendamento <ArrowRight className="size-3.5" />
              </Link>
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}
