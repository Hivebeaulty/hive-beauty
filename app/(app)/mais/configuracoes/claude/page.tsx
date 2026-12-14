import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getActiveMembership } from "@/lib/hive/membership";
import { ClaudeContent } from "./claude-content";

// Conexão com o Muse: só a dona da empresa gera e revoga a chave —
// regra conferida aqui no servidor e de novo na rota /api/claude/key.
export default async function ClaudePage() {
  const supabase = await createClient();
  const membership = await getActiveMembership(supabase);
  if (!membership) redirect("/mais");
  if (membership.role !== "owner") redirect("/mais/configuracoes");
  return <ClaudeContent />;
}
