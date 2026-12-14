// Gestão da chave de conexão Sócia + Muse (tela Configurações › Muse).
// Autenticação por sessão do app; SOMENTE a dona da empresa gera/revoga.
// A chave em texto puro aparece uma única vez, na resposta do POST.
import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveMembership } from "@/lib/hive/membership";
import { hashKey } from "@/lib/hive/claude-api";

export const dynamic = "force-dynamic";

async function requireOwner() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const membership = await getActiveMembership(supabase);
  if (!membership || membership.role !== "owner") return null;
  return { user, membership };
}

export async function GET() {
  const ctx = await requireOwner();
  if (!ctx) return NextResponse.json({ ok: false, erro: "Apenas a dona da empresa." }, { status: 403 });
  const admin = createAdminClient();
  const { data } = await admin
    .from("claude_connection_keys")
    .select("created_at, last_used_at")
    .eq("company_id", ctx.membership.companyId)
    .is("revoked_at", null)
    .maybeSingle();
  return NextResponse.json({
    ok: true,
    conectada: Boolean(data),
    criada_em: data?.created_at ?? null,
    ultimo_uso: data?.last_used_at ?? null,
  });
}

export async function POST() {
  const ctx = await requireOwner();
  if (!ctx) return NextResponse.json({ ok: false, erro: "Apenas a dona da empresa." }, { status: 403 });
  const admin = createAdminClient();
  const companyId = ctx.membership.companyId;

  // Gerar nova chave revoga a anterior (uma ativa por empresa).
  await admin
    .from("claude_connection_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("company_id", companyId)
    .is("revoked_at", null);

  const key = `socia_claude_${randomBytes(24).toString("hex")}`;
  const { error } = await admin.from("claude_connection_keys").insert({
    company_id: companyId,
    key_hash: hashKey(key),
    created_by: ctx.user.id,
  });
  if (error) {
    return NextResponse.json({ ok: false, erro: "Não foi possível gerar a chave." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, chave: key });
}

export async function DELETE() {
  const ctx = await requireOwner();
  if (!ctx) return NextResponse.json({ ok: false, erro: "Apenas a dona da empresa." }, { status: 403 });
  const admin = createAdminClient();
  await admin
    .from("claude_connection_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("company_id", ctx.membership.companyId)
    .is("revoked_at", null);
  return NextResponse.json({ ok: true, desconectada: true });
}
