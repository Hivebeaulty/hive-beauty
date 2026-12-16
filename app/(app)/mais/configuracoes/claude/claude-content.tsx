"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, Copy, Check, Sparkles } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CLAUDE_INSTRUCAO_CONEXAO } from "@/lib/hive/claude-instrucao";

type Status = { conectada: boolean; criada_em: string | null; ultimo_uso: string | null };

function fmtDate(iso: string | null): string {
  if (!iso) return "ainda não usado";
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ClaudeContent() {
  const [status, setStatus] = useState<Status | null>(null);
  const [chave, setChave] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [instrucaoCopiada, setInstrucaoCopiada] = useState(false);
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/claude/key");
    const data = await res.json().catch(() => null);
    if (data?.ok) setStatus(data);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function gerar() {
    setBusy(true);
    setErro(null);
    const res = await fetch("/api/claude/key", { method: "POST" });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (data?.ok) {
      setChave(data.chave);
      setCopiado(false);
      load();
    } else {
      setErro(data?.erro ?? "Não foi possível gerar a chave. Tente de novo.");
    }
  }

  async function desconectar() {
    setBusy(true);
    setErro(null);
    await fetch("/api/claude/key", { method: "DELETE" });
    setBusy(false);
    setChave(null);
    load();
  }

  async function copiar() {
    if (!chave) return;
    await navigator.clipboard.writeText(chave);
    setCopiado(true);
  }

  // A instrução ensina o Muse a conectar pela API (sem a chave no texto —
  // ela vai só no cartão seguro). Sem ela, o Muse procura login e dá 404.
  async function copiarInstrucao() {
    await navigator.clipboard.writeText(CLAUDE_INSTRUCAO_CONEXAO);
    setInstrucaoCopiada(true);
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 pb-4">
      <a
        href="/mais/configuracoes"
        className="flex items-center gap-1 text-sm font-medium text-ink-500 hover:text-ink-800"
      >
        <ChevronLeft className="size-4" />
        Configurações
      </a>

      <div>
        <h1 className="page-title flex items-center gap-2">
          <Sparkles className="size-6" /> Muse
        </h1>
        <p className="mt-1 text-sm text-ink-500">
          Conecte a Sócia ao seu Muse e converse com o seu negócio: pergunte quem está agendada
          amanhã, quanto entrou na semana, ou peça para marcar um horário — inclusive pelo
          WhatsApp.
        </p>
      </div>

      <Card className="space-y-4">
        {status?.conectada && !chave ? (
          <>
            <p className="font-semibold text-ink-800">Conexão ativa</p>
            <p className="text-sm text-ink-500">
              Chave criada em {fmtDate(status.criada_em)} · último uso: {fmtDate(status.ultimo_uso)}.
            </p>
            <p className="text-sm text-ink-500">
              Perdeu a chave ou desconfia de uso estranho? Gere uma nova — a anterior deixa de
              funcionar na hora.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={gerar} disabled={busy}>
                Gerar nova chave
              </Button>
              <Button variant="secondary" onClick={desconectar} disabled={busy}>
                Desconectar
              </Button>
            </div>
          </>
        ) : chave ? (
          <>
            <p className="font-semibold text-ink-800">Sua chave de conexão</p>
            <p className="text-sm text-ink-500">
              Ela aparece <strong>só agora</strong>. Copie e cole na página segura de conexão do
              seu Muse — nunca mande a chave em conversa de chat.
            </p>
            <div className="flex items-center gap-2 rounded-lg bg-ink-50 p-3">
              <code className="flex-1 break-all text-xs text-ink-800">{chave}</code>
              <Button variant="secondary" onClick={copiar} aria-label="Copiar chave">
                {copiado ? <Check className="size-4" /> : <Copy className="size-4" />}
              </Button>
            </div>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-500">
              <li>Toque em “Copiar instrução para a Muse”, aqui embaixo.</li>
              <li>Cole a instrução no seu Muse — ele abre a página segura de conexão.</li>
              <li>Cole a chave lá e teste: “Quais são meus agendamentos dessa semana?”</li>
            </ol>
            <Button variant="secondary" onClick={desconectar} disabled={busy}>
              Desconectar
            </Button>
          </>
        ) : (
          <>
            <p className="font-semibold text-ink-800">Ainda não conectado</p>
            <p className="text-sm text-ink-500">
              Ao conectar, o seu Muse passa a enxergar agenda, clientes e financeiro da sua
              empresa, e pode marcar e cancelar horários sempre confirmando com você antes. Ele
              não envia mensagem para cliente, não mexe em preço, Pix ou WhatsApp — e você
              desconecta quando quiser.
            </p>
            <Button onClick={gerar} disabled={busy}>
              Gerar chave de conexão
            </Button>
          </>
        )}
        {erro && <p className="text-sm text-red-600">{erro}</p>}
      </Card>

      <Card className="space-y-3">
        <p className="font-semibold text-ink-800">Conectar em 2 passos</p>
        <p className="text-sm text-ink-500">
          Copie a instrução pronta e cole no seu Muse. Ela ensina o Muse a conectar do jeito
          certo — a sua chave não vai no texto, ela é colada só na página segura que ele
          apresenta.
        </p>
        <Button variant="secondary" onClick={copiarInstrucao}>
          {instrucaoCopiada ? <Check className="size-4" /> : <Copy className="size-4" />}
          {instrucaoCopiada ? "Instrução copiada" : "Copiar instrução para a Muse"}
        </Button>
      </Card>
    </div>
  );
}
