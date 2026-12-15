"use client";

import { useCompany } from "@/components/company-provider";
import { ProfileNameCard } from "@/components/settings/profile-name-card";
import { PushAlertsCard } from "@/components/settings/push-alerts-card";
import { SimultaneousCard } from "@/components/settings/simultaneous-card";
import { CompanyNameCard } from "@/components/settings/company-name-card";
import { BusinessHoursCard } from "@/components/settings/business-hours-card";
import { PixReviewCard } from "@/components/settings/pix-review-card";
import { OnlineBookingCard } from "@/components/settings/online-booking-card";
import { DepositCard } from "@/components/settings/deposit-card";
import { TeamCard } from "@/components/settings/team-card";
import { Card } from "@/components/ui/card";
import { ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import { BrandIcon } from "@/components/ui/brand-illustration";
import { AppearanceCard } from "@/components/settings/appearance-card";

import { SettingsSaveProvider, SettingsSaveButton } from "@/components/settings/settings-save";

export function ConfiguracoesContent({ isAdmin, isOwner }: { isAdmin: boolean; isOwner: boolean }) {
  const { companyId, memberId } = useCompany();

  return (
    <SettingsSaveProvider>
      {/* No PC os cartões de configuração ficam em duas colunas; no celular
          é a mesma coluna única de sempre (gap = space-y de antes). */}
      <div className="grid grid-cols-1 gap-5 pb-4 lg:grid-cols-2 lg:items-start">
        <a href="/mais" className="flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-800 lg:col-span-2">
          <ChevronLeft className="size-4" />
          Mais
        </a>

        <h1 className="page-title lg:col-span-2">Configurações</h1>

        <AppearanceCard />

        <ProfileNameCard />

        {/* Aviso no celular antes do atendimento: pessoal, vale para qualquer papel (0048) */}
        <PushAlertsCard />

        {/* Mais de uma cliente no mesmo horário: pessoal, desligado por padrão (0053) */}
        <SimultaneousCard />

        {/* WhatsApp: todas veem o status; conectar e desconectar só a administração.
            Âncora comum (não next/link): em 14/12/2026 o clique neste card não
            navegava em produção — a navegação client-side da tela de
            Configurações falhava e a profissional não conseguia conectar o
            WhatsApp. A âncora navega mesmo se a hidratação da página falhar. */}
        <a href="/mais/configuracoes/whatsapp" className="block cursor-pointer">
          <Card interactive className="flex items-center gap-3">
            <BrandIcon name="whatsapp" className="text-ink-700" />
            <div className="flex-1">
              <p className="font-semibold text-ink-800">WhatsApp</p>
              <p className="text-sm text-ink-400">
                {isAdmin ? "Conecte o número de WhatsApp da empresa." : "Veja se o WhatsApp da empresa está conectado."}
              </p>
            </div>
            <ChevronRight className="size-4 shrink-0 text-ink-300" />
          </Card>
        </a>
        {/* Muse: só a dona gera/revoga a chave de conexão (0065).
            Âncora comum pelo mesmo motivo do card do WhatsApp acima. */}
        {isOwner && (
          <a href="/mais/configuracoes/claude" className="block cursor-pointer">
            <Card interactive className="flex items-center gap-3">
              <Sparkles className="size-6 shrink-0 text-ink-700" />
              <div className="flex-1">
                <p className="font-semibold text-ink-800">Muse</p>
                <p className="text-sm text-ink-400">
                  Conecte a Sócia ao seu Muse e converse com o seu negócio.
                </p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-ink-300" />
            </Card>
          </a>
        )}
        {isAdmin && (
          <>
            <CompanyNameCard companyId={companyId} />
            <PixReviewCard companyId={companyId} />
            <BusinessHoursCard companyId={companyId} />
            <OnlineBookingCard companyId={companyId} />
            <DepositCard companyId={companyId} />
            <TeamCard companyId={companyId} currentMemberId={memberId} />
          </>
        )}

        {/* Um botão Salvar único para as seções editáveis (nome, empresa,
            horários) — cada seção registra o próprio salvamento no provider. */}
        <div className="lg:col-span-2">
          <SettingsSaveButton />
        </div>
      </div>
    </SettingsSaveProvider>
  );
}
