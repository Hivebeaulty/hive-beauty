-- 0057 — Posse (lease) do WhatsApp: geração (fencing), takeover seguro por reinício e estado de saúde real.
--
-- NÃO destrutiva: nada é apagado ou reescrito em dados; as assinaturas das funções existentes não mudam
-- (o worker atual continua funcionando). Aplicar ANTES de subir o worker novo.
--
-- O que muda
--  1. sessions.lease_epoch (bigint, default 0): geração da posse; soma 1 a cada troca de dono.
--  2. acquire_lease: o dono de uma NOVA execução do mesmo grupo de worker (id "<grupo>~<boot>-<rand>",
--     boot de 13 dígitos) assume na hora a posse de uma execução ANTERIOR do mesmo grupo (reinício/redeploy,
--     sem esperar o TTL). A execução antiga passa a receber AUW10 em qualquer gravação (assert_lease
--     intacto) = cerca contra processo duplicado/zumbi. Ids sem "~" (formato antigo) seguem a regra antiga.
--  3. wa_get_status / session_ready: "conectado" exige posse vigente (lease_until > now()); antes bastava
--     last_seen_at recente.
--  4. v_session_health: leitura de diagnóstico (só dono do schema), para conferir a posse em produção.
--
-- Rollback: ver o final do arquivo.

alter table whatsapp_private.sessions
  add column if not exists lease_epoch bigint not null default 0;

create or replace function whatsapp_private.acquire_lease(p_company_id uuid, p_worker_id text, p_ttl_seconds integer default 60)
returns boolean
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_ok boolean;
begin
  update whatsapp_private.sessions
  set lease_epoch = case when lease_owner is distinct from p_worker_id then lease_epoch + 1 else lease_epoch end,
      lease_owner = p_worker_id,
      lease_until = now() + make_interval(secs => greatest(10, least(p_ttl_seconds, 300))),
      last_seen_at = now(), updated_at = now()
  where company_id = p_company_id
    and (
      lease_owner is null
      or lease_owner = p_worker_id
      or lease_until is null
      or lease_until <= now()
      -- reinício do MESMO grupo: a execução mais nova (boot maior) substitui a anterior
      or (position('~' in p_worker_id) > 0
          and position('~' in lease_owner) > 0
          and split_part(lease_owner, '~', 1) = split_part(p_worker_id, '~', 1)
          and lease_owner < p_worker_id)
    )
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$function$;

create or replace function whatsapp_private.session_ready(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select exists (
    select 1 from whatsapp_private.sessions s, whatsapp_private.settings st
    where s.company_id = p_company_id and s.status = 'connected'
      and s.last_seen_at >= now() - st.stale_after
      and s.lease_until is not null and s.lease_until > now()
  )
$function$;

create or replace function public.wa_get_status(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_role member_role;
  s whatsapp_private.sessions%rowtype;
  st whatsapp_private.settings%rowtype;
  v_status text;
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  v_role := whatsapp_private.caller_role(p_company_id);
  if v_role is null then raise exception 'Empresa não encontrada.' using errcode = 'P0002'; end if;
  select * into st from whatsapp_private.settings where id;
  select * into s from whatsapp_private.sessions where company_id = p_company_id;
  if not found then
    return jsonb_build_object('status', 'disconnected', 'can_manage', v_role in ('owner', 'admin'),
                              'can_send', false, 'qr_available', false);
  end if;
  v_status := s.status;
  if s.status in ('connected', 'connecting', 'qr_pending')
     and (s.last_seen_at is null or s.last_seen_at < now() - st.stale_after
          or s.lease_until is null or s.lease_until <= now()) then
    v_status := 'stale';   -- sem sinal do worker OU sem posse vigente: tratar como desconectado (fallback wa.me)
  end if;
  return jsonb_build_object(
    'status', v_status,
    'phone', s.phone,
    'connected_at', s.connected_at,
    'last_seen_at', s.last_seen_at,
    'last_error', case when v_role in ('owner', 'admin') then s.last_error end,
    'can_manage', v_role in ('owner', 'admin'),
    'can_send', v_status = 'connected' and v_role in ('owner', 'admin', 'professional'),
    'qr_available', v_role in ('owner', 'admin')
                    and exists (select 1 from whatsapp_private.qr q where q.company_id = p_company_id and q.expires_at > now()));
end;
$function$;

-- Diagnóstico: uma linha por empresa. "lease_ok" = há dono e a posse não expirou.
create or replace view whatsapp_private.v_session_health as
select s.company_id, s.status, s.lease_owner, s.lease_epoch,
       s.lease_until, round(extract(epoch from (s.lease_until - now()))::numeric, 1) as lease_remaining_s,
       round(extract(epoch from (now() - s.last_seen_at))::numeric, 1) as seen_ago_s,
       (s.lease_owner is not null and s.lease_until > now()) as lease_ok,
       (s.status = 'connected' and s.lease_owner is not null and s.lease_until > now()
         and s.last_seen_at >= now() - st.stale_after) as operational,
       (select count(*) from whatsapp_private.auth a where a.company_id = s.company_id) as auth_rows
from whatsapp_private.sessions s, whatsapp_private.settings st;
revoke all on whatsapp_private.v_session_health from public, anon, authenticated;

-- ROLLBACK (manual, se necessário; não apaga dados):
--   1) recriar acquire_lease, session_ready e wa_get_status com as definições da migration 0017 (sem lease_epoch/lease_until);
--   2) drop view whatsapp_private.v_session_health;
--   3) a coluna lease_epoch pode permanecer (inofensiva).
