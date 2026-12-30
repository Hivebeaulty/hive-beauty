-- ---------------------------------------------------------------------------
-- 0066 — Agendamento pelo link com controle por cliente e janela colada
-- (desenho do Patrick, 30/12/2026).
--
-- ARQUIVO APENAS: esta migration NÃO foi aplicada em produção. Aplicar exige
-- aprovação do Patrick (ordem: migration primeiro, depois o código do PR).
--
-- O desenho:
--   * A profissional liga/desliga o agendamento pelo link (já existia, 0060)
--     e escolhe o modo: 'todas' as clientes podem agendar pelo link, ou só
--     as 'habilitadas' uma a uma no cadastro.
--   * Ao habilitar uma cliente, ela recebe no WhatsApp (fila da profissional)
--     o link com a orientação de que está apta a agendar sozinha.
--   * Cliente habilitada marca direto. Cliente não habilitada (modo
--     restrito) pede pelo link e o pedido fica 'aguardando_aprovacao',
--     RESERVANDO o horário (a exclusion constraint já cobre o status novo),
--     até a profissional aprovar ou recusar.
--   * Janela colada: pelo link só entram horários imediatamente antes ou
--     depois de um atendimento existente naquele dia, dentro do expediente.
--     Dia sem nenhum atendimento abre a TARDE direto; cliente habilitada pode
--     SOLICITAR a manhã desse dia (aprovação da profissional). Cliente não
--     habilitada não tem a opção de pedir manhã.
--   * Cancelamento feito pela profissional: o aviso que já existia (0023)
--     passa a levar o link de remarcação, e a cliente fica habilitada a
--     remarcar AQUELE agendamento específico direto (token de uso único,
--     30 dias), mesmo sem estar habilitada no cadastro.
--
-- Aditiva: colunas com default que preserva o comportamento atual (modo
-- 'todas' = como a 0060 já funcionava), um valor novo no enum de status,
-- uma tabela de tokens e funções novas/substituídas. Nada é apagado.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'whatsapp_private' and p.proname = 'enqueue_send') then
    raise exception '0066 ABORTADA — nada foi alterado. Aplique antes a 0017/0018.' using errcode = '55000';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'companies'
                    and column_name = 'online_booking_enabled') then
    raise exception '0066 ABORTADA — nada foi alterado. Aplique antes a 0060.' using errcode = '55000';
  end if;
end $$;


-- 1. MODO + HABILITAÇÃO POR CLIENTE + STATUS DE APROVAÇÃO ---------------------
alter table companies
  add column if not exists online_booking_mode text not null default 'todas'
    check (online_booking_mode in ('todas', 'habilitadas'));

alter table clients
  add column if not exists online_booking_allowed boolean not null default false;

-- Pedido pelo link aguardando a profissional. Reserva o horário porque a
-- exclusion constraint (0001) só libera 'cancelado'/'nao_compareceu'.
alter type appointment_status add value if not exists 'aguardando_aprovacao';


-- 2. TOKEN DE REMARCAÇÃO PÓS-CANCELAMENTO -------------------------------------
-- Uso único, só para aquela remarcação. Sem policy: só as RPCs definer leem.
create table if not exists public.rebooking_grants (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id) on delete cascade,
  client_id uuid not null references clients (id) on delete cascade,
  cancelled_appointment_id uuid not null unique references appointments (id) on delete cascade,
  service_id uuid references services (id) on delete set null,
  professional_member_id uuid references company_members (id) on delete set null,
  expires_at timestamptz not null default (now() + interval '30 days'),
  used_at timestamptz,
  used_appointment_id uuid references appointments (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists rebooking_grants_company_idx on rebooking_grants (company_id, created_at desc);
alter table public.rebooking_grants enable row level security;
-- Sem policies de propósito: token só circula dentro das RPCs abaixo.

-- Gera o token quando a profissional cancela um agendamento futuro em aberto.
-- Nome com "aaa" para disparar ANTES do gatilho do aviso (0023), que monta o
-- texto já com o link. Nunca desfaz o cancelamento.
create or replace function whatsapp_private.on_appointment_cancelled_grant()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if old.status in ('agendado', 'confirmado') and new.status = 'cancelado'
     and old.scheduled_start > now() then
    begin
      insert into public.rebooking_grants
        (company_id, client_id, cancelled_appointment_id, service_id, professional_member_id)
      values (new.company_id, new.client_id, new.id, new.service_id, new.professional_member_id)
      on conflict (cancelled_appointment_id) do nothing;
    exception when others then
      raise warning 'token de remarcação não gerado (%)', sqlstate;
    end;
  end if;
  return null;
end;
$$;
drop trigger if exists trg_appointments_aaa_rebooking_grant on appointments;
create trigger trg_appointments_aaa_rebooking_grant
  after update of status on appointments
  for each row execute function whatsapp_private.on_appointment_cancelled_grant();


-- 3. LINK PÚBLICO (endereço fixo do app, igual ao usado na tela /claude) ------
create or replace function whatsapp_private.booking_link(p_company_id uuid, p_token uuid default null)
returns text
language sql immutable
as $$
  select 'https://sou-socia.vercel.app/agendar/' || p_company_id::text
    || case when p_token is not null then '?remarcar=' || p_token::text else '' end
$$;


-- 4. AVISO DE CANCELAMENTO COM LINK DE REMARCAÇÃO ------------------------------
-- Mesmas variações da 0024; quando o agendamento online está ligado e existe
-- token válido, o fecho troca "me chama por aqui" pelo link de remarcação.
-- Espelha rebookingParagraph de lib/hive/booking-link-message.ts.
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
    join companies c on c.id = g.company_id
   where g.cancelled_appointment_id = p_appointment_id
     and g.used_at is null and g.expires_at > p_now
     and coalesce(c.online_booking_enabled, false);
  if v_token is not null then
    v_link := whatsapp_private.booking_link(v_company, v_token);
    v_body := v_body || E'\n\n'
      || 'Se quiser, você mesma pode remarcar pelo link — é só escolher um dos horários disponíveis:' || E'\n'
      || v_link;
  end if;
  return v_greet || E'\n\n' || v_body;
end;
$$;


-- 5. HABILITAR/DESABILITAR CLIENTE (tela do cadastro) --------------------------
-- Ao habilitar (transição desligado -> ligado), enfileira a mensagem com o
-- link no WhatsApp da profissional. Espelha bookingEnabledMessage de
-- lib/hive/booking-link-message.ts. WhatsApp desligado não impede habilitar:
-- a tela avisa para mandar o link manualmente.
create or replace function public.set_client_online_booking(p_client_id uuid, p_allowed boolean)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  cl clients%rowtype;
  v_was boolean;
  v_company text;
  v_nome text;
  v_txt text;
  rr jsonb;
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  select * into cl from clients where id = p_client_id;
  if not found or whatsapp_private.caller_role(cl.company_id) is null then
    raise exception 'Cliente não encontrada.' using errcode = 'P0002';
  end if;
  v_was := coalesce(cl.online_booking_allowed, false);
  update clients set online_booking_allowed = coalesce(p_allowed, false) where id = cl.id;

  if coalesce(p_allowed, false) and not v_was then
    if whatsapp_private.recipient_block(cl) is not null then
      return jsonb_build_object('allowed', true, 'message_queued', false, 'reason', 'recipient_blocked');
    end if;
    if not whatsapp_private.session_ready(cl.company_id) then
      return jsonb_build_object('allowed', true, 'message_queued', false, 'reason', 'whatsapp_off');
    end if;
    select name into v_company from companies where id = cl.company_id;
    v_nome := nullif((regexp_split_to_array(btrim(coalesce(cl.name, '')), '\s+'))[1], '');
    v_txt := 'Oi' || case when v_nome is not null then ', ' || v_nome else '' end || '!' || E'\n\n'
      || 'Agora você pode agendar seu horário sozinha aqui na ' || coalesce(v_company, 'Sócia')
      || ', pelo link:' || E'\n'
      || whatsapp_private.booking_link(cl.company_id) || E'\n\n'
      || 'É só escolher o serviço, o dia e um dos horários disponíveis. '
      || 'A confirmação chega aqui no seu WhatsApp. 💕';
    begin
      rr := whatsapp_private.enqueue_send(cl.company_id, cl.id, null, cl.phone_normalized, v_txt,
        'booking-enabled:' || cl.id || ':' || extract(epoch from now())::bigint);
      return jsonb_build_object('allowed', true, 'message_queued', true, 'outbox_id', rr ->> 'outbox_id');
    exception when others then
      if sqlstate = 'AUW03' then
        return jsonb_build_object('allowed', true, 'message_queued', false, 'reason', 'rate_limited');
      end if;
      raise warning 'mensagem de habilitação não enfileirada (%)', sqlstate;
      return jsonb_build_object('allowed', true, 'message_queued', false, 'reason', 'error');
    end;
  end if;
  return jsonb_build_object('allowed', coalesce(p_allowed, false), 'message_queued', false, 'reason', 'no_transition');
end;
$$;


-- 6. PÁGINA PÚBLICA: modo + status da cliente + token --------------------------
-- get_public_studio ganha o modo (a página explica aprovação quando restrito).
create or replace function public.get_public_studio(p_company_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
begin
  select * into c from companies where id = p_company_id;
  if not found or not coalesce(c.online_booking_enabled, false) then return null; end if;
  return jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'phone', c.phone,
    'online_booking_enabled', true,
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

-- get_public_day: busy agora leva o status, para a página separar âncora
-- (atendimento real) de reserva aguardando aprovação (ocupa, não ancora).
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
  if not found or not coalesce(c.online_booking_enabled, false) then return null; end if;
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

-- A cliente deste telefone marca direto? (modo todas, ou habilitada)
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
  if not found or not coalesce(c.online_booking_enabled, false) then return null; end if;
  v_phone := normalize_br_phone(p_phone);
  select coalesce(cl.online_booking_allowed, false) into v_allowed
    from clients cl
   where cl.company_id = p_company_id and cl.phone_normalized = v_phone and cl.archived_at is null;
  return jsonb_build_object(
    'mode', coalesce(c.online_booking_mode, 'todas'),
    'client_allowed', coalesce(v_allowed, false),
    'can_book_directly', coalesce(c.online_booking_mode, 'todas') = 'todas' or coalesce(v_allowed, false));
end;
$$;

-- Token de remarcação: o que a página precisa para pré-selecionar e liberar.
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
  if not exists (select 1 from companies c where c.id = p_company_id
                  and coalesce(c.online_booking_enabled, false)) then
    return null;
  end if;
  select nullif((regexp_split_to_array(btrim(coalesce(cl.name, '')), '\s+'))[1], '')
    into v_nome from clients cl where cl.id = g.client_id;
  return jsonb_build_object(
    'client_first_name', v_nome,
    'service_id', g.service_id,
    'professional_member_id', g.professional_member_id);
end;
$$;


-- 7. AGENDAMENTO PELO LINK (janela colada conferida no servidor) ---------------
-- Substitui a RPC da 0060: mesmos parâmetros + token de remarcação e pedido
-- de manhã opcionais (chamadas antigas continuam válidas pelos defaults).
-- Espelha computeLinkSlots/canBookDirectly de lib/hive/booking-window.ts.
drop function if exists public.book_online_appointment(uuid, text, text, uuid, uuid, timestamptz, timestamptz);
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
  if not found or not coalesce(c.online_booking_enabled, false) then
    raise exception 'Agendamento online indisponível neste estúdio.' using errcode = 'P0002';
  end if;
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
    if not found then
      if exists (select 1 from clients where company_id = p_company_id and phone_normalized = v_phone and archived_at is not null) then
        raise exception 'Não foi possível concluir. Fale com o estúdio pelo WhatsApp.' using errcode = 'P0002';
      end if;
      insert into clients (company_id, name, phone, phone_normalized)
      values (p_company_id, nullif(btrim(coalesce(p_client_name, '')), ''), p_phone, v_phone)
      returning * into v_client;
    end if;
  end if;

  v_direct := coalesce(c.online_booking_mode, 'todas') = 'todas'
    or coalesce(v_client.online_booking_allowed, false)
    or v_grant.id is not null;

  -- janela colada / dia vazio
  v_day_start := ((p_start at time zone 'America/Sao_Paulo')::date::timestamp at time zone 'America/Sao_Paulo');
  v_day_end := v_day_start + interval '1 day';
  select exists (
    select 1 from appointments a
     where a.company_id = p_company_id and a.professional_member_id = p_professional_member_id
       and a.scheduled_start >= v_day_start and a.scheduled_start < v_day_end
       and a.status in ('agendado', 'confirmado', 'em_atendimento', 'concluido')
  ) into v_has_anchor;

  if coalesce(p_request_morning, false) then
    -- Solicitação de manhã: só cliente que marca direto, só em dia vazio,
    -- só de manhã. Sempre depende de aprovação.
    if not v_direct then
      raise exception 'Este horário precisa da confirmação do estúdio.' using errcode = '22000';
    end if;
    if v_has_anchor or v_start_local >= time '12:00' then
      raise exception 'Horário indisponível para solicitação.' using errcode = '22000';
    end if;
    v_status := 'aguardando_aprovacao';
  elsif v_has_anchor then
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
  else
    -- Dia vazio: tarde direto; manhã só como solicitação (acima).
    if v_start_local < time '12:00' then
      raise exception 'Neste dia os horários abrem à tarde. Para de manhã, use a opção de solicitar.'
        using errcode = '22000';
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


-- 8. APROVAR / RECUSAR PEDIDO PELO LINK -----------------------------------------
-- Aprovar: vira 'agendado', calcula o sinal e enfileira a confirmação
-- automática (o gatilho da 0018 só dispara no insert). Recusar: cancela,
-- libera o horário e avisa a cliente no WhatsApp com o link para outro
-- horário (espelha bookingRejectedMessage de lib/hive/booking-link-message.ts).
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
        || case when coalesce(c.online_booking_enabled, false)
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


-- 9. PERMISSÕES ------------------------------------------------------------------
revoke all on function public.set_client_online_booking(uuid, boolean) from public;
revoke all on function public.get_public_booking_status(uuid, text) from public;
revoke all on function public.get_rebooking_grant(uuid, uuid) from public;
revoke all on function public.book_online_appointment(uuid, text, text, uuid, uuid, timestamptz, timestamptz, uuid, boolean) from public;
revoke all on function public.decide_booking_request(uuid, boolean) from public;
grant execute on function public.set_client_online_booking(uuid, boolean) to authenticated;
grant execute on function public.get_public_booking_status(uuid, text) to anon, authenticated;
grant execute on function public.get_rebooking_grant(uuid, uuid) to anon, authenticated;
grant execute on function public.book_online_appointment(uuid, text, text, uuid, uuid, timestamptz, timestamptz, uuid, boolean) to anon, authenticated;
grant execute on function public.decide_booking_request(uuid, boolean) to authenticated;
revoke all on function whatsapp_private.booking_link(uuid, uuid) from public;
revoke all on function whatsapp_private.on_appointment_cancelled_grant() from public;
