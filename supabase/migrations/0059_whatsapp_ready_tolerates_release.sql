-- 0059 — Corrige a 0057: parada/reinício BREVE do worker não pode impedir confirmações de entrarem na fila.
--
-- A 0057 passou a exigir posse vigente (lease_until > now()) em session_ready e wa_get_status. Mas o worker, ao
-- encerrar de forma limpa (deploy/reinício), LIBERA a posse (lease_until = null) e a sessão continua "connected"
-- com sinal recente. Com a regra da 0057 isso fazia as confirmações não serem enfileiradas (e o app cair no wa.me)
-- durante cada reinício, quando o desenho é: ficam pendentes e saem quando o worker volta (teste AC4).
--
-- Regra nova: posse VENCIDA (dono que sumiu/travou: lease_until no passado) continua contando como "não pronto";
-- posse LIBERADA (lease_until nulo) volta a depender só do sinal recente (last_seen_at, "stale_after").
-- Só recria as duas funções (mesmas assinaturas, grants preservados). Não altera dados. Idempotente.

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
      and (s.lease_until is null or s.lease_until > now())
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
          or (s.lease_until is not null and s.lease_until <= now())) then
    v_status := 'stale';   -- sem sinal do worker OU posse vencida: tratar como desconectado (fallback wa.me)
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
