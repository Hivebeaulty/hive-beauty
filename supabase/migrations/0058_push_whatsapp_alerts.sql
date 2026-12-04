-- ---------------------------------------------------------------------------
-- 0058 — Aviso no celular quando o WhatsApp da empresa está DESCONECTADO ou INATIVO.
--
-- Vai para quem é dono (owner) ou administrador (admin) ativo da empresa e tem aparelho inscrito
-- (Configurações → Avisos no celular). Roda no mesmo caminho dos outros avisos: o pg_cron chama a
-- Edge Function `push-appointment-alerts` a cada minuto, que chama push_claim_whatsapp_alerts().
--
-- O que conta como problema (só empresas que JÁ conectaram o WhatsApp alguma vez, empresa ativa):
--   * 'error'      status "erro": o worker desistiu depois de várias tentativas;            aviso imediato
--   * 'logged_out' o celular removeu o aparelho (last_error preenchido; exige novo QR);     aviso imediato
--                  (desconectar pelo app termina em 'disconnected' sem erro: NÃO avisa)
--   * 'stale'      "conectado/conectando" mas sem sinal do worker (last_seen_at antigo) ou sem posse
--                  vigente (lease_until vencido) = worker parado/travado;                   aviso após 5 min
--   O "inativo" espera 5 min para não avisar em reinício/deploy do worker (leva ~1-2 min).
--
-- Quando avisa: uma vez por ocorrência; se continuar fora do ar, repete a cada 6 h. Quando volta ao
-- normal (e já tinha avisado), manda um aviso curto "WhatsApp reconectado" e limpa o registro.
-- Se ninguém da empresa tem aparelho inscrito, o aviso não é gasto (quem inscrever depois ainda recebe).
--
-- Tudo é idempotente e NÃO altera dados existentes. Duas execuções ao mesmo tempo não reservam o mesmo aviso.
--   push_whatsapp_alert_state : uma linha por empresa com problema em aberto (desde quando, motivo, último aviso).
--   push_prefs.whatsapp_alert : permite desligar por membro (padrão ligado; sem tela por enquanto).
-- ---------------------------------------------------------------------------

alter table push_prefs add column if not exists whatsapp_alert boolean not null default true;

create table if not exists push_whatsapp_alert_state (
  company_id  uuid primary key references companies(id) on delete cascade,
  reason      text not null check (reason in ('stale', 'error', 'logged_out')),
  down_since  timestamptz not null default now(),
  notified_at timestamptz,
  updated_at  timestamptz not null default now()
);
alter table push_whatsapp_alert_state enable row level security;
revoke all on push_whatsapp_alert_state from public, anon, authenticated;

create or replace function push_claim_whatsapp_alerts()
returns table (out_company_id uuid, out_company_name text, out_kind text, out_reason text,
               out_down_minutes integer, subs jsonb)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- 1) Quem está com problema agora → abre/atualiza a ocorrência (motivo novo = aviso novo).
  insert into push_whatsapp_alert_state as st (company_id, reason)
  select s.company_id,
         case
           when s.status = 'error' then 'error'
           when s.status = 'logged_out' and s.last_error is not null then 'logged_out'
           when s.status in ('connected', 'connecting')
                and (s.last_seen_at is null or s.last_seen_at < now() - cfg.stale_after
                     or s.lease_until is null or s.lease_until <= now()) then 'stale'
         end
  from whatsapp_private.sessions s
  cross join whatsapp_private.settings cfg
  join companies co on co.id = s.company_id and co.status <> 'inativa'
  where s.connected_at is not null
    and (s.status = 'error'
         or (s.status = 'logged_out' and s.last_error is not null)
         or (s.status in ('connected', 'connecting')
             and (s.last_seen_at is null or s.last_seen_at < now() - cfg.stale_after
                  or s.lease_until is null or s.lease_until <= now())))
  on conflict (company_id) do update
    set reason      = excluded.reason,
        notified_at = case when st.reason is distinct from excluded.reason then null else st.notified_at end,
        updated_at  = now();

  -- 2) Voltou ao normal: fecha a ocorrência; se já tinha avisado, devolve o aviso de "reconectado".
  return query
  with healthy as (
    delete from push_whatsapp_alert_state st
    where not exists (
      select 1 from whatsapp_private.sessions s
      cross join whatsapp_private.settings cfg
      where s.company_id = st.company_id and s.connected_at is not null
        and (s.status = 'error'
             or (s.status = 'logged_out' and s.last_error is not null)
             or (s.status in ('connected', 'connecting')
                 and (s.last_seen_at is null or s.last_seen_at < now() - cfg.stale_after
                      or s.lease_until is null or s.lease_until <= now()))))
    returning st.company_id, st.reason, st.down_since, st.notified_at
  )
  select h.company_id, co.name, 'recovered'::text, h.reason,
         greatest(0, (extract(epoch from (now() - h.down_since)) / 60)::integer),
         (select jsonb_agg(jsonb_build_object('id', ps.id, 'endpoint', ps.endpoint, 'p256dh', ps.p256dh, 'auth_key', ps.auth_key))
            from company_members m
            left join push_prefs pp on pp.member_id = m.id
            join push_subscriptions ps on ps.user_id = m.user_id
            where m.company_id = h.company_id and m.active and m.role in ('owner', 'admin')
              and coalesce(pp.whatsapp_alert, true))
  from healthy h
  join companies co on co.id = h.company_id
  where h.notified_at is not null;

  -- 3) Reserva os avisos de "fora do ar" que venceram a espera (e os lembretes de 6 em 6 h).
  return query
  with due as (
    update push_whatsapp_alert_state st
    set notified_at = now(), updated_at = now()
    where (st.reason <> 'stale' or st.down_since <= now() - interval '5 minutes')
      and (st.notified_at is null or st.notified_at <= now() - interval '6 hours')
      and exists (
        select 1 from company_members m
        left join push_prefs pp on pp.member_id = m.id
        join push_subscriptions ps on ps.user_id = m.user_id
        where m.company_id = st.company_id and m.active and m.role in ('owner', 'admin')
          and coalesce(pp.whatsapp_alert, true))
    returning st.company_id, st.reason, st.down_since
  )
  select d.company_id, co.name, 'down'::text, d.reason,
         greatest(0, (extract(epoch from (now() - d.down_since)) / 60)::integer),
         (select jsonb_agg(jsonb_build_object('id', ps.id, 'endpoint', ps.endpoint, 'p256dh', ps.p256dh, 'auth_key', ps.auth_key))
            from company_members m
            left join push_prefs pp on pp.member_id = m.id
            join push_subscriptions ps on ps.user_id = m.user_id
            where m.company_id = d.company_id and m.active and m.role in ('owner', 'admin')
              and coalesce(pp.whatsapp_alert, true))
  from due d
  join companies co on co.id = d.company_id;
end;
$$;

revoke all on function push_claim_whatsapp_alerts() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function push_claim_whatsapp_alerts() to service_role;
  end if;
end $$;
