import Link from "next/link";
import { ServicoForm } from "@/components/servico-form";
import { ChevronLeft } from "lucide-react";

export default function NovoServicoPage() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 pb-4">
      <Link href="/mais/servicos" className="flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-800">
        <ChevronLeft className="size-4" />
        Serviços
      </Link>
      <h1 className="page-title">Novo serviço</h1>
      <ServicoForm />
    </div>
  );
}
