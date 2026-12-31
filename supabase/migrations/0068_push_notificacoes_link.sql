-- ---------------------------------------------------------------------------
-- 0068 — Push no celular das notificações do link (marcação direta, pedido
-- aguardando aprovação e remarcação — company_notifications, da 0067).
--
-- ARQUIVO APENAS: esta migration NÃO foi aplicada em produção. Aplicar exige
-- aprovação do Patrick (ordem: migration primeiro, depois a Edge Function
-- push-appointment-alerts atualizada).
--
-- Até aqui os eventos do link geravam só o sino dentro da Sócia e o aviso no
-- WhatsApp do negócio. Agora a mesma Edge Function que já roda a cada minuto
-- (push-appointment-alerts) reserva as notificações novas com
-- push_claim_link_notifications() e envia Web Push para os aparelhos
-- inscritos, com toque abrindo /notificacoes.
--
-- Regras da reserva:
--   * uma vez só: push_sent_at marca o que já foi reservado para push; duas
--     execuções ao mesmo tempo não reservam a mesma notificação
--     (FOR UPDATE SKIP LOCKED + update na mesma instrução);
--   * destinatária: a profissional do atendimento (professional_member_id)
--     com aparelho inscrito; se ela não tiver aparelho (ou a notificação não
--     tiver profissional), dono/admin ativo da empresa com aparelho;
--   * empresa sem aparelho inscrito: nada é reservado e nada quebra — o
--     aviso não é gasto, quem inscrever o aparelho depois ainda recebe;
--   * só notificações das últimas 24 h: aviso velho não chega atrasado
--     (o sino e o WhatsApp já cobriram); o que passar de 24 h sem aparelho
--     é marcado como vencido na própria reserva, para não acumular.
-- Aditiva: uma coluna nova e uma função. Nada é apagado.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from information_schema.tables
                  where table_schema = 'public'
                    and table_name = 'company_notifications') then
    raise exception '0068 ABORTADA — nada foi alterado. Aplique antes a 0067.' using errcode = '55000';
  end if;
end $$;

alter table public.company_notifications
  add column if not exists push_sent_at timestamptz;

create index if not exists company_notifications_push_pending_idx
  on public.company_notifications (created_at)
  where push_sent_at is null;

-- Reserva (na mesma instrução) as notificações do link que ainda não foram
-- para o push e devolve o que enviar, com os aparelhos da destinatária.
create or replace function public.push_claim_link_notifications()
returns table (out_notification_id uuid, out_company_id uuid, out_kind text,
               out_title text, out_body text, subs jsonb)
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  -- Vencidas (mais de 24 h sem aparelho inscrito): marca para não acumular
  -- nem chegar atrasado quando um aparelho for inscrito depois.
  update public.company_notifications n
     set push_sent_at = now()
   where n.push_sent_at is null
     and n.created_at <= now() - interval '24 hours';

  return query
  with pending as (
    select n.id
      from public.company_notifications n
      join companies co on co.id = n.company_id and co.status <> 'inativa'
     where n.push_sent_at is null
       and n.created_at > now() - interval '24 hours'
       and exists (
         select 1
           from company_members m
           join push_subscriptions ps on ps.user_id = m.user_id
          where m.company_id = n.company_id and m.active
            and (m.id = n.professional_member_id
                 or (m.role in ('owner', 'admin')
                     and not exists (
                       select 1
                         from company_members pm
                         join push_subscriptions pps on pps.user_id = pm.user_id
                        where pm.id = n.professional_member_id and pm.active))))
     order by n.created_at
     limit 50
     for update of n skip locked
  ), claimed as (
    update public.company_notifications n
       set push_sent_at = now()
      from pending p
     where n.id = p.id
    returning n.id, n.company_id, n.professional_member_id, n.kind, n.title, n.body
  )
  select c.id, c.company_id, c.kind, c.title, c.body,
         (select jsonb_agg(jsonb_build_object(
                   'id', s.id, 'endpoint', s.endpoint,
                   'p256dh', s.p256dh, 'auth_key', s.auth_key))
            from (
              select distinct ps.id, ps.endpoint, ps.p256dh, ps.auth_key
                from company_members m
                join push_subscriptions ps on ps.user_id = m.user_id
               where m.company_id = c.company_id and m.active
                 and (m.id = c.professional_member_id
                      or (m.role in ('owner', 'admin')
                          and not exists (
                            select 1
                              from company_members pm
                              join push_subscriptions pps on pps.user_id = pm.user_id
                             where pm.id = c.professional_member_id and pm.active)))
            ) s)
    from claimed c;
end;
$$;

revoke all on function public.push_claim_link_notifications() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.push_claim_link_notifications() to service_role;
  end if;
end $$;
