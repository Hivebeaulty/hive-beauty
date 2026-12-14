-- ============================================================================
-- 0065 — Integração Sócia + Muse (v1)
-- Chave de conexão por empresa: o Muse da profissional consulta e age
-- conversando. Guardamos SÓ o hash da chave; uma ativa por empresa;
-- revogação imediata; log de uso para rate limit e "último uso".
-- As tabelas são acessadas apenas pelo servidor (service role) nas rotas
-- app/api/claude/* — RLS ligado e NENHUMA policy pública: nem a dona lê o
-- hash pelo cliente. Gerar/revogar passa pela rota autenticada por sessão,
-- que confere papel 'owner' no servidor.
-- ============================================================================

create table if not exists public.claude_connection_keys (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  key_hash text not null unique,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

-- Uma chave ativa por empresa (gerar nova revoga a anterior na rota).
create unique index if not exists claude_connection_keys_one_active
  on public.claude_connection_keys (company_id)
  where revoked_at is null;

create index if not exists claude_connection_keys_company_idx
  on public.claude_connection_keys (company_id, created_at desc);

create table if not exists public.claude_connection_log (
  id uuid primary key default gen_random_uuid(),
  key_id uuid not null references public.claude_connection_keys (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  action text not null,
  ok boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists claude_connection_log_key_time_idx
  on public.claude_connection_log (key_id, created_at desc);

alter table public.claude_connection_keys enable row level security;
alter table public.claude_connection_log enable row level security;

-- Sem policies de propósito: acesso só via service role no servidor.
-- (RLS ligado + nenhuma policy = cliente anon/authenticated não lê nem escreve.)

comment on table public.claude_connection_keys is
  'Chaves de conexão Sócia+Muse por empresa. Só hash; uma ativa por empresa; acesso apenas via service role nas rotas app/api/claude.';
comment on table public.claude_connection_log is
  'Log de uso da conexão Sócia+Muse (ação e hora, sem conteúdo sensível). Base do rate limit e do último uso.';
