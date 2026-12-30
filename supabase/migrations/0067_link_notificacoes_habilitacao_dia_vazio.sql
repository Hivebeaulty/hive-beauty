-- ---------------------------------------------------------------------------
-- 0067 — Notificações do link, habilitação que ativa e dia vazio com
-- aprovação (ajustes do Patrick, noite de 30/12/2026).
--
-- ARQUIVO APENAS: esta migration NÃO foi aplicada em produção. Aplicar exige
-- aprovação do Patrick (ordem: migration primeiro, depois o código do PR).
--
-- Os três ajustes:
--   1. NOTIFICAÇÕES PARA A PROFISSIONAL nos dois canais: área de
--      notificações dentro da Sócia (company_notifications, sino/contador)
--      e aviso no WhatsApp do negócio (fila existente). Eventos: marcação
--      direta pelo link, pedido aguardando aprovação e remarcação
--      pós-cancelamento. Antes, marcação direta de habilitada não avisava
--      ninguém.
--   2. HABILITAÇÃO ATIVA O LINK: cliente habilitada no cadastro (e
--      remarcação liberada) usa o link mesmo com a chave geral das
--      Configurações desligada — quem recebeu o link nunca encontra link
--      morto. A chave geral continua abrindo o link para o público
--      (modo 'todas' marca direto; modo 'habilitadas' pede aprovação);
--      desligada, só habilitadas/remarcação entram.
--   3. DIA SEM ATENDIMENTO EXIGE APROVAÇÃO: qualquer marcação pelo link em
--      dia vazio (tarde inclusive) fica 'aguardando_aprovacao' reservando o
--      horário. Manhã de dia vazio continua só para quem marca direto.
--
-- Aditiva: uma tabela nova, relaxa a constraint da fila do WhatsApp para o
-- aviso à profissional (sem cliente) e substitui funções da 0066. Nada é
-- apagado. O worker do WhatsApp não muda: ele envia para to_phone.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'companies'
                    and column_name = 'online_booking_mode')
     or not exists (select 1 from information_schema.tables
                     where table_schema = 'public' and table_name = 'rebooking_grants') then
    raise exception '0067 ABORTADA — nada foi alterado. Aplique antes a 0066.' using errcode = '55000';
  end if;
end $$;


-- 1. NOTIFICAÇÕES DENTRO DA SÓCIA ---------------------------------------------
create table if not exists public.company_notifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id) on delete cascade,
  professional_member_id uuid references company_members (id) on delete set null,
  kind text not null check (kind in ('marcacao_link', 'pedido_aprovacao', 'remarcacao_link')),
  title text not null,
  body text not null,
  appointment_id uuid references appointments (id) on delete cascade,
  client_id uuid references clients (id) on delete set null,
  dedupe_key text not null,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (company_id, dedupe_key)
);
create index if not exists company_notifications_company_idx
  on public.company_notifications (company_id, created_at desc);
create index if not exists company_notifications_unread_idx
  on public.company_notifications (company_id) where read_at is null;
alter table public.company_notifications enable row level security;
-- Membro lê as notificações da empresa; criar/marcar lida só pelas RPCs
-- definer abaixo (sem policy de insert/update/delete).
drop policy if exists company_notifications_select on public.company_notifications;
create policy company_notifications_select on public.company_notifications
  for select using (is_company_member(company_id));

create or replace function public.mark_company_notifications_read(p_company_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_count int;
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  if whatsapp_private.caller_role(p_company_id) is null then
    raise exception 'Empresa não encontrada.' using errcode = 'P0002';
  end if;
  update public.company_notifications
     set read_at = now()
   where company_id = p_company_id and read_at is null;
  get diagnostics v_count = row_count;
  return jsonb_build_object('marked_read', v_count);
end;
$$;


-- 2. FILA DO WHATSAPP: AVISO À PROFISSIONAL NÃO TEM CLIENTE --------------------
-- A constraint da 0017 exigia client_id em todo envio. O aviso à
-- profissional vai para o telefone dela/do negócio, sem cliente: relaxa
-- para exigir só destino e texto. Envios para clientes não mudam.
alter table whatsapp_private.outbox drop constraint if exists wa_outbox_send_fields;
alter table whatsapp_private.outbox add constraint wa_outbox_send_fields
  check (kind <> 'send_text' or (to_phone is not null and body is not null));


-- 3. O LINK ESTÁ ABERTO PARA ALGUÉM? -------------------------------------------
-- Chave geral ligada, ou existe cliente habilitada (a página precisa abrir
-- para ela mesmo com a chave desligada). O acesso de cada cliente é
-- conferido de novo na marcação.
create or replace function whatsapp_private.link_open_for_company(p_company_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce((select c.online_booking_enabled from companies c where c.id = p_company_id), false)
      or exists (select 1 from clients cl
                  where cl.company_id = p_company_id
                    and coalesce(cl.online_booking_allowed, false)
                    and cl.archived_at is null)
$$;


-- 4. AVISAR A PROFISSIONAL (SINO + WHATSAPP DO NEGÓCIO) -------------------------
-- Espelha professionalNotificationTitle/Body/WhatsAppMessage de
-- lib/hive/booking-link-message.ts. Destino do WhatsApp, nesta ordem:
-- telefone do perfil da profissional, telefone do negócio (Configurações),
-- número conectado na sessão. Nunca desfaz a marcação: qualquer falha vira
-- warning e a notificação no app continua valendo.
create or replace function whatsapp_private.notify_professional_booking(
  p_appointment_id uuid, p_kind text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  a appointments%rowtype;
  v_client text;
  v_service text;
  v_when text;
  v_title text;
  v_body text;
  v_oque text;
  v_notif_id uuid;
  v_target text;
  wd constant text[] := array['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira',
                              'quinta-feira', 'sexta-feira', 'sábado'];
begin
  select * into a from appointments where id = p_appointment_id;
  if not found then return; end if;
  select nullif(btrim(coalesce(cl.name, '')), '') into v_client from clients cl where cl.id = a.client_id;
  select nullif(btrim(coalesce(s.name, '')), '') into v_service from services s where s.id = a.service_id;
  v_when := wd[extract(dow from (a.scheduled_start at time zone 'America/Sao_Paulo'))::int + 1]
    || ' (' || to_char(a.scheduled_start at time zone 'America/Sao_Paulo', 'DD/MM') || '), às '
    || to_char(a.scheduled_start at time zone 'America/Sao_Paulo', 'HH24:MI');
  v_oque := coalesce(v_client, 'Uma cliente')
    || case when v_service is not null then ' · ' || v_service else '' end;
  v_title := case p_kind
    when 'pedido_aprovacao' then 'Pedido pelo link aguardando você'
    when 'remarcacao_link' then 'Remarcação pelo link'
    else 'Nova marcação pelo link' end;
  v_body := case p_kind
    when 'pedido_aprovacao' then
      v_oque || ' pediu ' || v_when || ' pelo link. O horário está reservado: aprove ou recuse.'
    when 'remarcacao_link' then
      v_oque || ' remarcou pelo link para ' || v_when || '. Já está na sua agenda.'
    else
      v_oque || ' marcou pelo link para ' || v_when || '. Já está na sua agenda.' end;

  insert into public.company_notifications
    (company_id, professional_member_id, kind, title, body, appointment_id, client_id, dedupe_key)
  values (a.company_id, a.professional_member_id, p_kind, v_title, v_body, a.id, a.client_id,
          p_kind || ':' || a.id)
  on conflict (company_id, dedupe_key) do nothing
  returning id into v_notif_id;
  if v_notif_id is null then return; end if;  -- já avisado (idempotente)

  begin
    if not whatsapp_private.session_ready(a.company_id) then return; end if;
    select normalize_br_phone(p.phone) into v_target
      from company_members cm join profiles p on p.id = cm.user_id
     where cm.id = a.professional_member_id;
    if v_target is null or length(v_target) <> 13 then
      select normalize_br_phone(c.phone) into v_target from companies c where c.id = a.company_id;
    end if;
    if v_target is null or length(v_target) <> 13 then
      select normalize_br_phone(s.phone) into v_target
        from whatsapp_private.sessions s where s.company_id = a.company_id;
    end if;
    if v_target is null or length(v_target) <> 13 then return; end if;
    perform whatsapp_private.enqueue_send(
      a.company_id, null, a.id, v_target,
      '🔔 ' || v_title || E'\n\n' || v_body || E'\n'
        || case when p_kind = 'pedido_aprovacao'
             then 'É só abrir a Sócia para aprovar ou recusar.'
             else 'É só abrir a Sócia para ver na agenda.' end,
      'prof-notify:' || p_kind || ':' || a.id);
  exception when others then
    raise warning 'aviso WhatsApp à profissional não enfileirado (%)', sqlstate;
  end;
exception when others then
  raise warning 'notificação à profissional não criada (%)', sqlstate;
end;
$$;


-- 5. PÁGINA PÚBLICA E MARCAÇÃO (funções da 0066 com os ajustes) ----------------

create or replace function public.get_public_studio(p_company_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
begin
  select * into c from companies where id = p_company_id;
  if not found or not whatsapp_private.link_open_for_company(c.id) then return null; end if;
  return jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'phone', c.phone,
    'online_booking_enabled', coalesce(c.online_booking_enabled, false),
    'online_booking_mode', coalesce(c.online_booking_mode, 'todas'),
    'deposit_enabled', coalesce(c.deposit_enabled, false),
    'pix_key', case when coalesce(c.deposit_enabled, false) then c.pix_key else null end,
    'cancellation_policy', c.cancellation_policy,
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'duration_minutes', s.duration_minutes, 'price', s.price,
        'image_url', s.image_url)
        order by s.name)
      from services s where s.company_id = c.id and s.active = true), '[]'::jsonb),
    'professionals', coalesce((
      select jsonb_agg(jsonb_build_object('id', cm.id, 'name',
        coalesce(nullif(btrim(p.display_name), ''), split_part(btrim(coalesce(p.full_name, '')), ' ', 1), 'Profissional'))
        order by 2)
      from company_members cm join profiles p on p.id = cm.user_id
      where cm.company_id = c.id and cm.active = true), '[]'::jsonb),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object(
        'weekday', h.weekday, 'professional_member_id', h.professional_member_id,
        'start_time', h.start_time::text, 'end_time', h.end_time::text) order by h.weekday, h.start_time)
      from business_hours h where h.company_id = c.id), '[]'::jsonb));
end;
$$;

create or replace function public.get_public_day(
  p_company_id uuid, p_professional_member_id uuid, p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
  v_from timestamptz := (p_date::timestamp at time zone 'America/Sao_Paulo');
  v_to timestamptz := ((p_date + 1)::timestamp at time zone 'America/Sao_Paulo');
begin
  select * into c from companies where id = p_company_id;
  if not found or not whatsapp_private.link_open_for_company(c.id) then return null; end if;
  return jsonb_build_object(
    'blocked', coalesce((
      select jsonb_agg(jsonb_build_object('start', b.start_at, 'end', b.end_at) order by b.start_at)
      from blocked_times b
      where b.company_id = c.id and b.start_at < v_to and b.end_at > v_from
        and (b.professional_member_id is null or b.professional_member_id = p_professional_member_id)), '[]'::jsonb),
    'busy', coalesce((
      select jsonb_agg(jsonb_build_object('start', a.scheduled_start, 'end', a.scheduled_end,
                                          'status', a.status) order by a.scheduled_start)
      from appointments a
      where a.company_id = c.id and a.professional_member_id = p_professional_member_id
        and a.scheduled_start < v_to and a.scheduled_start >= v_from
        and a.status not in ('cancelado', 'nao_compareceu')), '[]'::jsonb));
end;
$$;

create or replace function public.get_public_booking_status(p_company_id uuid, p_phone text)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
  v_phone text;
  v_allowed boolean;
begin
  select * into c from companies where id = p_company_id;
  if not found or not whatsapp_private.link_open_for_company(c.id) then return null; end if;
  v_phone := normalize_br_phone(p_phone);
  select coalesce(cl.online_booking_allowed, false) into v_allowed
    from clients cl
   where cl.company_id = p_company_id and cl.phone_normalized = v_phone and cl.archived_at is null;
  return jsonb_build_object(
    'mode', coalesce(c.online_booking_mode, 'todas'),
    'master_enabled', coalesce(c.online_booking_enabled, false),
    'client_allowed', coalesce(v_allowed, false),
    -- Habilitada marca direto mesmo com a chave geral desligada (30/12 noite).
    'can_book_directly', coalesce(v_allowed, false)
      or (coalesce(c.online_booking_enabled, false)
          and coalesce(c.online_booking_mode, 'todas') = 'todas'),
    'can_request', coalesce(c.online_booking_enabled, false) or coalesce(v_allowed, false));
end;
$$;

create or replace function public.get_rebooking_grant(p_company_id uuid, p_token uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  g public.rebooking_grants%rowtype;
  v_nome text;
begin
  select * into g from public.rebooking_grants
   where id = p_token and company_id = p_company_id and used_at is null and expires_at > now();
  if not found then return null; end if;
  -- Remarcação liberada vale mesmo com a chave geral desligada (30/12 noite).
  select nullif((regexp_split_to_array(btrim(coalesce(cl.name, '')), '\s+'))[1], '')
    into v_nome from clients cl where cl.id = g.client_id;
  return jsonb_build_object(
    'client_first_name', v_nome,
    'service_id', g.service_id,
    'professional_member_id', g.professional_member_id);
end;
$$;

create or replace function whatsapp_private.cancel_notice_text(p_appointment_id uuid, p_now timestamptz default now())
returns text
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  p record; v_oi text; v_oitb text; v_greet text; v_body text;
  v_token uuid; v_company uuid; v_link text;
begin
  select * into p from whatsapp_private.notice_parts(p_appointment_id, p_now);
  if not found then return null; end if;
  v_oi := case when p.nome is not null then 'Oi, ' || p.nome || '!' else 'Oi!' end;
  v_oitb := case when p.nome is not null then 'Oi, ' || p.nome || ', tudo bem?' else 'Oi, tudo bem?' end;
  case (p.seed % 4)::int
    when 0 then v_greet := v_oi;
      v_body := 'Passando para avisar que seu agendamento' || case when p.sv <> '' then ' de ' || p.sv else '' end
                || ' ' || p.em || ', ' || p.hora || ', foi cancelado. Se quiser marcar um novo horário, é só me chamar por aqui.';
    when 1 then v_greet := v_oitb;
      v_body := 'Seu horário' || case when p.sv <> '' then ' de ' || p.sv else '' end
                || ' ' || p.em || ', ' || p.hora || ', foi cancelado. Quando quiser remarcar, estou por aqui. 💕';
    when 2 then v_greet := v_oi;
      v_body := 'Só para avisar: o seu agendamento ' || p.em || ', ' || p.hora
                || case when p.sv <> '' then ', para ' || p.sv else '' end
                || ', foi cancelado. Se precisar, é só me chamar por aqui para marcar outro horário.';
    else v_greet := v_oi;
      v_body := 'Seu agendamento' || case when p.sv <> '' then ' de ' || p.sv else '' end
                || ' ' || p.em || ', ' || p.hora || ', foi cancelado. Qualquer coisa, é só falar comigo por aqui.';
  end case;

  select a.company_id into v_company from appointments a where a.id = p_appointment_id;
  select g.id into v_token
    from public.rebooking_grants g
   where g.cancelled_appointment_id = p_appointment_id
     and g.used_at is null and g.expires_at > p_now;
  if v_token is not null then
    v_link := whatsapp_private.booking_link(v_company, v_token);
    v_body := v_body || E'\n\n'
      || 'Se quiser, você mesma pode remarcar pelo link — é só escolher um dos horários disponíveis:' || E'\n'
      || v_link;
  end if;
  return v_greet || E'\n\n' || v_body;
end;
$$;

create or replace function public.book_online_appointment(
  p_company_id uuid, p_client_name text, p_phone text, p_service_id uuid,
  p_professional_member_id uuid, p_start timestamptz, p_end timestamptz,
  p_rebooking_token uuid default null, p_request_morning boolean default false)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
  s services%rowtype;
  v_phone text;
  v_client clients%rowtype;
  v_grant public.rebooking_grants%rowtype;
  v_direct boolean;
  v_is_new boolean;
  v_deposit numeric;
  v_appt_id uuid;
  v_weekday int;
  v_start_local time;
  v_end_local time;
  v_has_own boolean;
  v_inside boolean;
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_has_anchor boolean;
  v_glued boolean;
  v_status appointment_status;
begin
  select * into c from companies where id = p_company_id;
  if not found then
    raise exception 'Agendamento online indisponível neste estúdio.' using errcode = 'P0002';
  end if;
  -- A chave geral desligada NÃO fecha o link para cliente habilitada nem
  -- para remarcação liberada (30/12 noite); o acesso é conferido abaixo,
  -- depois de identificar a cliente, sem criar cadastro de quem não pode.
  if p_end <= p_start or p_start <= now() then
    raise exception 'Horário inválido.' using errcode = '22000';
  end if;
  select * into s from services where id = p_service_id and company_id = p_company_id and active = true;
  if not found then
    raise exception 'Serviço não encontrado.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from company_members where id = p_professional_member_id
                 and company_id = p_company_id and active = true) then
    raise exception 'Profissional não encontrada.' using errcode = 'P0002';
  end if;

  -- dentro do funcionamento? (override da profissional tem prioridade)
  v_weekday := extract(dow from (p_start at time zone 'America/Sao_Paulo'))::int;
  v_start_local := (p_start at time zone 'America/Sao_Paulo')::time;
  v_end_local := (p_end at time zone 'America/Sao_Paulo')::time;
  v_has_own := exists (select 1 from business_hours h where h.company_id = p_company_id
    and h.weekday = v_weekday and h.professional_member_id = p_professional_member_id);
  v_inside := exists (select 1 from business_hours h where h.company_id = p_company_id
    and h.weekday = v_weekday
    and (case when v_has_own then h.professional_member_id = p_professional_member_id
              else h.professional_member_id is null end)
    and h.start_time <= v_start_local and h.end_time >= v_end_local);
  if not v_inside then
    raise exception 'Horário fora do funcionamento.' using errcode = '22000';
  end if;
  if exists (select 1 from blocked_times b where b.company_id = p_company_id
             and (b.professional_member_id is null or b.professional_member_id = p_professional_member_id)
             and b.start_at < p_end and b.end_at > p_start) then
    raise exception 'Horário bloqueado.' using errcode = '22000';
  end if;

  -- cliente: pelo token de remarcação, ou pelo telefone normalizado.
  if p_rebooking_token is not null then
    select * into v_grant from public.rebooking_grants
     where id = p_rebooking_token and company_id = p_company_id
       and used_at is null and expires_at > now()
     for update;
    if not found then
      raise exception 'Este link de remarcação não vale mais. Fale com o estúdio pelo WhatsApp.'
        using errcode = 'P0002';
    end if;
    select * into v_client from clients where id = v_grant.client_id and archived_at is null;
    if not found then
      raise exception 'Não foi possível concluir. Fale com o estúdio pelo WhatsApp.' using errcode = 'P0002';
    end if;
  else
    v_phone := normalize_br_phone(p_phone);
    if v_phone is null or length(v_phone) <> 13 then
      raise exception 'Informe um celular válido com DDD.' using errcode = '22000';
    end if;
    select * into v_client from clients
      where company_id = p_company_id and phone_normalized = v_phone and archived_at is null;
    if not found and not coalesce(c.online_booking_enabled, false) then
      raise exception 'Agendamento online indisponível neste estúdio.' using errcode = 'P0002';
    end if;
    if not found then
      if exists (select 1 from clients where company_id = p_company_id and phone_normalized = v_phone and archived_at is not null) then
        raise exception 'Não foi possível concluir. Fale com o estúdio pelo WhatsApp.' using errcode = 'P0002';
      end if;
      insert into clients (company_id, name, phone, phone_normalized)
      values (p_company_id, nullif(btrim(coalesce(p_client_name, '')), ''), p_phone, v_phone)
      returning * into v_client;
    end if;
  end if;

  if not coalesce(c.online_booking_enabled, false)
     and not coalesce(v_client.online_booking_allowed, false)
     and v_grant.id is null then
    raise exception 'Agendamento online indisponível neste estúdio.' using errcode = 'P0002';
  end if;

  v_direct := coalesce(v_client.online_booking_allowed, false)
    or v_grant.id is not null
    or (coalesce(c.online_booking_enabled, false)
        and coalesce(c.online_booking_mode, 'todas') = 'todas');

  -- janela colada / dia vazio
  v_day_start := ((p_start at time zone 'America/Sao_Paulo')::date::timestamp at time zone 'America/Sao_Paulo');
  v_day_end := v_day_start + interval '1 day';
  select exists (
    select 1 from appointments a
     where a.company_id = p_company_id and a.professional_member_id = p_professional_member_id
       and a.scheduled_start >= v_day_start and a.scheduled_start < v_day_end
       and a.status in ('agendado', 'confirmado', 'em_atendimento', 'concluido')
  ) into v_has_anchor;

  if not v_has_anchor then
    -- Dia sem atendimento NUNCA é marcação livre (30/12 noite): tarde e
    -- manhã viram solicitação para a profissional aprovar ou não. A manhã
    -- continua só para quem marca direto; não habilitada só pede a tarde.
    if v_start_local < time '12:00' and not v_direct then
      raise exception 'Neste dia os horários abrem à tarde. Para de manhã, fale com o estúdio.'
        using errcode = '22000';
    end if;
    v_status := 'aguardando_aprovacao';
  elsif coalesce(p_request_morning, false) then
    raise exception 'Horário indisponível para solicitação.' using errcode = '22000';
  else
    select exists (
      select 1 from appointments a
       where a.company_id = p_company_id and a.professional_member_id = p_professional_member_id
         and a.scheduled_start >= v_day_start and a.scheduled_start < v_day_end
         and a.status in ('agendado', 'confirmado', 'em_atendimento', 'concluido')
         and (a.scheduled_end = p_start or a.scheduled_start = p_end)
    ) into v_glued;
    if not v_glued then
      raise exception 'Escolha um horário colado em um atendimento já marcado.' using errcode = '22000';
    end if;
    v_status := case when v_direct then 'agendado'::appointment_status
                     else 'aguardando_aprovacao'::appointment_status end;
  end if;

  -- Sinal só quando já entra confirmado; pedido aguardando aprovação recebe
  -- o sinal (se houver) na aprovação (decide_booking_request).
  v_is_new := not exists (select 1 from appointments
    where client_id = v_client.id and status = 'concluido');
  v_deposit := case when v_status = 'agendado'
    then whatsapp_private.deposit_for(p_company_id, v_is_new, s.price,
           extract(epoch from (p_end - p_start))::int / 60)
    else null end;

  insert into appointments (company_id, client_id, service_id, professional_member_id,
    scheduled_start, scheduled_end, price, status, origin,
    deposit_required, deposit_amount, deposit_status)
  values (p_company_id, v_client.id, s.id, p_professional_member_id,
    p_start, p_end, s.price, v_status, 'online',
    v_deposit is not null, v_deposit, case when v_deposit is not null then 'pendente' else 'dispensado' end)
  returning id into v_appt_id;

  if v_grant.id is not null then
    update public.rebooking_grants
       set used_at = now(), used_appointment_id = v_appt_id
     where id = v_grant.id;
  end if;

  -- Avisa a profissional nos dois canais (sino na Sócia + WhatsApp do
  -- negócio). Nunca desfaz a marcação se o aviso falhar.
  perform whatsapp_private.notify_professional_booking(
    v_appt_id,
    case when v_status = 'aguardando_aprovacao' then 'pedido_aprovacao'
         when v_grant.id is not null then 'remarcacao_link'
         else 'marcacao_link' end);

  return jsonb_build_object(
    'appointment_id', v_appt_id,
    'status', v_status,
    'needs_approval', v_status = 'aguardando_aprovacao',
    'deposit_required', v_deposit is not null,
    'deposit_amount', v_deposit,
    'pix_key', case when v_deposit is not null then c.pix_key else null end);
exception when exclusion_violation then
  raise exception 'Esse horário acabou de ser ocupado. Escolha outro horário.' using errcode = '23P01';
end;
$$;

create or replace function public.decide_booking_request(p_appointment_id uuid, p_approve boolean)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  a appointments%rowtype;
  cl clients%rowtype;
  c companies%rowtype;
  v_is_new boolean;
  v_deposit numeric;
  v_nome text;
  v_when text;
  v_txt text;
  rr jsonb;
  wd constant text[] := array['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira',
                              'quinta-feira', 'sexta-feira', 'sábado'];
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  select * into a from appointments where id = p_appointment_id for update;
  if not found or whatsapp_private.caller_role(a.company_id) is null then
    raise exception 'Agendamento não encontrado.' using errcode = 'P0002';
  end if;
  if a.status <> 'aguardando_aprovacao' then
    return jsonb_build_object('decided', false, 'reason', 'not_pending', 'status', a.status);
  end if;
  select * into cl from clients where id = a.client_id;
  select * into c from companies where id = a.company_id;

  if coalesce(p_approve, false) then
    v_is_new := not exists (select 1 from appointments
      where client_id = a.client_id and status = 'concluido' and id <> a.id);
    v_deposit := whatsapp_private.deposit_for(a.company_id, v_is_new, a.price,
      extract(epoch from (a.scheduled_end - a.scheduled_start))::int / 60);
    update appointments
       set status = 'agendado',
           deposit_required = v_deposit is not null,
           deposit_amount = v_deposit,
           deposit_status = case when v_deposit is not null then 'pendente' else 'dispensado' end
     where id = a.id;
    -- confirmação automática, mesmo caminho do gatilho da 0018
    begin
      if whatsapp_private.recipient_block(cl) is null
         and whatsapp_private.session_ready(a.company_id) then
        v_txt := whatsapp_private.confirmation_text(a.id);
        rr := whatsapp_private.enqueue_send(a.company_id, cl.id, a.id, cl.phone_normalized, v_txt,
                                            'auto-confirmation:' || a.id);
        insert into whatsapp_private.appointment_confirmations (appointment_id, company_id, status, outbox_id)
        values (a.id, a.company_id, 'queued', (rr ->> 'outbox_id')::uuid)
        on conflict (appointment_id) do nothing;
      end if;
    exception when others then
      raise warning 'confirmação da aprovação não enfileirada (%)', sqlstate;
    end;
    return jsonb_build_object('decided', true, 'approved', true,
      'deposit_required', v_deposit is not null, 'deposit_amount', v_deposit);
  end if;

  update appointments set status = 'cancelado' where id = a.id;
  begin
    if whatsapp_private.recipient_block(cl) is null
       and whatsapp_private.session_ready(a.company_id) then
      v_nome := nullif((regexp_split_to_array(btrim(coalesce(cl.name, '')), '\s+'))[1], '');
      v_when := wd[extract(dow from (a.scheduled_start at time zone 'America/Sao_Paulo'))::int + 1]
        || ' (' || to_char(a.scheduled_start at time zone 'America/Sao_Paulo', 'DD/MM') || '), às '
        || to_char(a.scheduled_start at time zone 'America/Sao_Paulo', 'HH24:MI');
      v_txt := 'Oi' || case when v_nome is not null then ', ' || v_nome else '' end || '!' || E'\n\n'
        || 'Não consegui confirmar o horário que você pediu pelo link (' || v_when || ').'
        || case when coalesce(c.online_booking_enabled, false) or coalesce(cl.online_booking_allowed, false)
             then ' Se quiser, escolha outro horário disponível por aqui: '
                  || whatsapp_private.booking_link(a.company_id)
             else ' Me chama por aqui que a gente encontra outro horário pra você.' end;
      perform whatsapp_private.enqueue_send(a.company_id, cl.id, null, cl.phone_normalized, v_txt,
                                            'booking-rejected:' || a.id);
    end if;
  exception when others then
    raise warning 'aviso de recusa não enfileirado (%)', sqlstate;
  end;
  return jsonb_build_object('decided', true, 'approved', false);
end;
$$;


-- 6. PERMISSÕES ------------------------------------------------------------------
revoke all on function public.mark_company_notifications_read(uuid) from public;
grant execute on function public.mark_company_notifications_read(uuid) to authenticated;
revoke all on function whatsapp_private.link_open_for_company(uuid) from public;
revoke all on function whatsapp_private.notify_professional_booking(uuid, text) from public;
