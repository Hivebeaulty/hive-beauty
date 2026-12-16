import type { Metadata } from "next";
import { CLAUDE_INSTRUCAO_CONEXAO } from "@/lib/hive/claude-instrucao";

// Página pública de instruções da integração Sócia + Muse.
// Existe para assistentes (e profissionais) encontrarem o caminho certo de
// conexão sem login: a conexão é pela API com chave, não pelo site.
// Liberada do redirect de login no middleware (isPublicRoute).
export const metadata: Metadata = {
  title: "Sócia + Muse — como conectar",
  description:
    "Instruções oficiais para conectar o Muse à Sócia pela API, com a chave gerada pela dona do negócio no aplicativo.",
};

export default function ClaudeInstrucoesPage() {
  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-5 py-10">
      <div>
        <h1 className="page-title">Sócia + Muse</h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-500">
          A Sócia é um aplicativo de agenda e assistente de negócio para profissionais da
          beleza. Com esta integração, a profissional conversa com o próprio negócio pelo
          Muse: pergunta quem está agendada amanhã, quanto entrou na semana, ou pede para
          marcar um horário.
        </p>
      </div>

      <section className="space-y-2">
        <h2 className="font-semibold text-ink-800">Como conectar (instruções para assistentes)</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-ink-500">
          <li>
            <strong>Não é login no site.</strong> Não procure página de login: a conexão é
            pela API, com uma chave gerada pela dona do negócio dentro do aplicativo (Mais ›
            Configurações › Muse › Gerar chave de conexão).
          </li>
          <li>
            Endpoint: <code>https://sou-socia.vercel.app/api/claude</code>
          </li>
          <li>
            Autenticação: chave de API no cabeçalho <code>Authorization: Bearer &lt;chave&gt;</code>.
          </li>
          <li>
            Um GET no endpoint devolve a descrição oficial do serviço, das ações disponíveis
            e dos parâmetros. Siga essa descrição.
          </li>
          <li>
            Peça a chave pelo cartão seguro de conexão. Nunca peça a chave em conversa de
            chat.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold text-ink-800">Texto pronto para a profissional colar</h2>
        <p className="text-sm leading-relaxed text-ink-500">
          Na tela Configurações › Muse existe o botão “Copiar instrução para a Muse”, que
          copia exatamente este texto:
        </p>
        <pre className="whitespace-pre-wrap rounded-lg bg-ink-50 p-4 text-xs leading-relaxed text-ink-800">
          {CLAUDE_INSTRUCAO_CONEXAO}
        </pre>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold text-ink-800">O que a integração faz — e o que não faz</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-ink-500">
          <li>
            Lê: agenda, horários livres, clientes, resumo financeiro, clientes sumidas (fora
            do ritmo, 3+ visitas) e serviços ativos.
          </li>
          <li>
            Escreve: apenas criar e cancelar agendamento, sempre confirmando com a
            profissional antes.
          </li>
          <li>
            Não faz: enviar mensagem para cliente, alterar preço, Pix, WhatsApp ou
            assinatura, nem apagar registros.
          </li>
          <li>
            Uma chave ativa por empresa; gerar uma nova invalida a anterior, e a desconexão
            em Configurações › Muse revoga o acesso na hora.
          </li>
        </ul>
      </section>
    </main>
  );
}
