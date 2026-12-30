import Image from "next/image";
import Link from "next/link";
import { NotificationsBell } from "@/components/notifications-bell";

// Barra de app do mobile: logo original (ícone + wordmark, os mesmos arquivos
// da sidebar) sempre visível, fixa no topo enquanto a página rola, com o nome
// do negócio à direita. Altura contida (~52px) para não roubar área útil.
// No desktop a sidebar já cumpre esse papel (md:hidden).
export function MobileHeader({ companyName }: { companyName: string }) {
  return (
    <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-sand-200 bg-cream/95 backdrop-blur px-4 pb-2.5 pt-[calc(0.625rem+env(safe-area-inset-top,0px))] md:hidden">
      <Link href="/inicio" aria-label="Sócia — início" className="flex items-center gap-2">
        <Image src="/logo-icon.png" alt="" width={28} height={28} priority className="dark:hidden" />
        <Image src="/logo-icon-dark.png" alt="" width={28} height={28} priority className="hidden dark:block" />
        <Image src="/logo-wordmark.png" alt="Sócia" width={84} height={26} priority className="dark:hidden" />
        <Image src="/logo-wordmark-dark.png" alt="Sócia" width={84} height={26} priority className="hidden dark:block" />
      </Link>
      <span className="flex min-w-0 items-center gap-1">
        <span className="max-w-[38vw] truncate text-xs font-medium text-ink-500">{companyName}</span>
        <NotificationsBell />
      </span>
    </header>
  );
}
