"use client";

// Olhinho de privacidade dos ganhos + formatador que respeita a preferência.
// Estado compartilhado entre telas sem provider: localStorage (persistente)
// + evento na janela (troca na hora em todos os cards montados) + evento
// "storage" (outra aba). Ver lib/hive/privacy.ts para as regras.
import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { displayMoney, readMoneyHidden, saveMoneyHidden } from "@/lib/hive/privacy";
import { cn } from "@/lib/utils";

const EVENT = "socia:money-privacy";

export function useMoneyHidden(): [boolean, () => void] {
  // Começa visível no primeiro render (igual ao servidor) e lê a preferência
  // ao montar — sem piscar layout, só troca o texto do valor.
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setHidden(readMoneyHidden());
    const sync = () => setHidden(readMoneyHidden());
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const toggle = useCallback(() => {
    const next = !readMoneyHidden();
    saveMoneyHidden(next);
    setHidden(next);
    window.dispatchEvent(new Event(EVENT));
  }, []);

  return [hidden, toggle];
}

/** formatMoney que encobre (••••) quando a privacidade está ligada. */
export function useMoneyFormatter(): (value: number | null | undefined) => string {
  const [hidden] = useMoneyHidden();
  return useCallback((value) => displayMoney(value, hidden), [hidden]);
}

/** Botão discreto do olhinho. `onDark` para o card cacau da home. */
export function MoneyPrivacyToggle({ onDark, className }: { onDark?: boolean; className?: string }) {
  const [hidden, toggle] = useMoneyHidden();
  const Icon = hidden ? EyeOff : Eye;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={hidden}
      aria-label={hidden ? "Mostrar valores" : "Ocultar valores"}
      title={hidden ? "Mostrar valores" : "Ocultar valores"}
      data-testid="money-privacy-toggle"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-colors",
        onDark ? "text-feature-soft hover:bg-feature-line/40 hover:text-feature-ink" : "text-ink-400 hover:bg-ink-50 hover:text-ink-700",
        className
      )}
    >
      <Icon className="size-[18px]" />
    </button>
  );
}
