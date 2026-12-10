"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

// Botão Salvar único das Configurações (A5): em vez de um "Salvar" em cada
// seção editável (nome, empresa, horários), cada seção registra aqui a sua
// função de salvar e o botão no fim da página chama todas, numa só ação.
// Cada seção continua dona do próprio estado e da própria gravação; aqui só
// mora a coordenação (o que está pronto, o que está salvando).

type SaveFn = () => Promise<boolean>;

type SettingsSaveContextValue = {
  registerSave: (key: string, fn: SaveFn | null) => void;
  setReady: (key: string, ready: boolean) => void;
  saveAll: () => Promise<void>;
  saving: boolean;
  allReady: boolean;
};

const SettingsSaveContext = createContext<SettingsSaveContextValue | null>(null);

export function SettingsSaveProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const savesRef = useRef(new Map<string, SaveFn>());
  const [readyMap, setReadyMap] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  const registerSave = useCallback((key: string, fn: SaveFn | null) => {
    if (fn) savesRef.current.set(key, fn);
    else savesRef.current.delete(key);
  }, []);

  const setReady = useCallback((key: string, ready: boolean) => {
    setReadyMap((prev) => (prev[key] === ready ? prev : { ...prev, [key]: ready }));
  }, []);

  const saveAll = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    try {
      let ok = true;
      for (const fn of [...savesRef.current.values()]) {
        if (!(await fn())) ok = false;
      }
      // O sucesso é um só (cada seção só avisa quando falha).
      if (ok) toast.success("Configurações salvas.");
    } finally {
      setSaving(false);
    }
  }, [saving, toast]);

  const keys = Object.keys(readyMap);
  const allReady = keys.length > 0 && keys.every((k) => readyMap[k]);

  return (
    <SettingsSaveContext.Provider value={{ registerSave, setReady, saveAll, saving, allReady }}>
      {children}
    </SettingsSaveContext.Provider>
  );
}

// Registra a função de salvar de uma seção e avisa quando os dados dela já
// chegaram (o botão único fica desabilitado enquanto alguma seção carrega —
// salvar antes disso gravaria valores vazios por cima dos reais).
export function useSettingsSave(key: string, save: SaveFn, ready: boolean) {
  const ctx = useContext(SettingsSaveContext);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    ctx?.registerSave(key, () => saveRef.current());
    return () => ctx?.registerSave(key, null);
  }, [ctx, key]);
  useEffect(() => {
    ctx?.setReady(key, ready);
    return () => ctx?.setReady(key, false);
  }, [ctx, key, ready]);
}

// O "Salvar tudo" de uma seção (ex.: Enter dentro do formulário dela).
export function useSaveAllSettings() {
  const ctx = useContext(SettingsSaveContext);
  return ctx?.saveAll ?? (async () => {});
}

export function SettingsSaveButton() {
  const ctx = useContext(SettingsSaveContext);
  if (!ctx) return null;
  return (
    <Button onClick={() => void ctx.saveAll()} loading={ctx.saving} disabled={!ctx.allReady || ctx.saving} className="w-full">
      {ctx.saving ? "Salvando..." : "Salvar configurações"}
    </Button>
  );
}
