-- ---------------------------------------------------------------------------
-- 0060 — Onda 1: receita que já existe (agendamento online, cobrança com Pix,
-- sinal via Pix + política de cancelamento, lista de espera, pedido de
-- avaliação). Escopo: ~/workspace/socia-analise/escopo-geral-socia.md (Onda 1).
--
-- ARQUIVO APENAS: esta migration NÃO foi aplicada em produção. Aplicar exige
-- aprovação do Patrick (ordem de deploy: migration primeiro, depois o código
-- do PR, como nas migrations anteriores). Sem ela, o código novo degrada com
-- graça: as telas de Configurações mostram "disponível após a atualização do
-- banco" e o agendamento online fica indisponível.
--
-- Condições do Patrick (10/12/2026, registradas no escopo):
--   * agendamento online OPCIONAL por negócio (online_booking_enabled);
--   * sinal via Pix ATIVÁVEL/DESATIVÁVEL por negócio (deposit_enabled);
--   * pedido de avaliação precisa do link do Google cadastrado nas
--     Configurações (google_review_url); sem link, nada é enviado.
--
-- Aditiva: colunas opcionais com default seguro (tudo desligado por padrão),
-- uma tabela nova (waitlist), uma tabela de controle (review_requests) e
-- funções novas. Nada é apagado, nenhuma coluna existente muda de sentido.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'whatsapp_private' and p.proname = 'enqueue_send') then
    raise exception '0060 ABORTADA — nada foi alterado. Aplique antes a 0017/0018.' using errcode = '55000';
  end if;
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'business_hours') then
    raise exception '0060 ABORTADA — nada foi alterado. Aplique antes a 0001.' using errcode = '55000';
  end if;
end $$;


-- 1. EMPRESAS: Pix, link do Google, chaves da Onda 1 -------------------------
-- pix_key: chave Pix do negócio — aparece na cobrança de pendência, no sinal
-- e na confirmação pública do agendamento online (é a chave PARA RECEBER,
-- feita para ser compartilhada com a cliente; nunca é senha nem segredo).
-- google_review_url: link do Perfil da Empresa no Google. É o OPT-IN do
-- pedido de avaliação: sem link, a 0060 não envia nada.
-- online_booking_enabled / deposit_enabled: os dois toggles do Patrick.
-- deposit_percent: % do valor do serviço cobrado como sinal (padrão 30%).
-- deposit_new_clients_only: só pede sinal de quem nunca foi atendida.
-- deposit_min_price / deposit_min_duration: só pede sinal quando o serviço
-- custa a partir disso / dura a partir disso (null = sem mínimo).
-- cancellation_policy: texto curto da política; vazio = texto padrão do app.
alter table companies
  add column if not exists pix_key text,
  add column if not exists google_review_url text,
  add column if not exists online_booking_enabled boolean not null default false,
  add column if not exists deposit_enabled boolean not null default false,
  add column if not exists deposit_percent numeric(5, 2) not null default 30,
  add column if not exists deposit_new_clients_only boolean not null default true,
  add column if not exists deposit_min_price numeric(10, 2),
  add column if not exists deposit_min_duration int,
  add column if not exists cancellation_policy text;


-- 2. ATENDIMENTOS: origem + sinal --------------------------------------------
-- origin: 'interna' (criado pela profissional, como sempre) ou 'online'
-- (criado pela cliente na página do estúdio). Serve para medir a Onda 1.
-- deposit_*: o sinal deste atendimento. 'dispensado' = não se aplica;
-- 'pendente' = exigido e ainda não recebido; 'pago' = recebido.
alter table appointments
  add column if not exists origin text not null default 'interna'
    check (origin in ('interna', 'online')),
  add column if not exists deposit_required boolean not null default false,
  add column if not exists deposit_amount numeric(10, 2),
  add column if not exists deposit_status text not null default 'dispensado'
    check (deposit_status in ('dispensado', 'pendente', 'pago'));


-- 2b. create_appointment_with_extras (0033/0053) aceita o sinal, para o
-- agendamento com adicionais gravar o sinal NA MESMA operação (o gatilho da
-- 0018 dispara a confirmação automática no insert — um update depois chegaria
-- tarde demais para o texto). Mesmo padrão da 0053: derruba a versão de 10
-- args e cria a de 12; os dois parâmetros novos são opcionais, então chamadas
-- antigas continuam iguais.
drop function if exists create_appointment_with_extras(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, jsonb, boolean);
create or replace function create_appointment_with_extras(
  p_company_id uuid, p_client_id uuid, p_service_id uuid, p_professional_member_id uuid,
  p_scheduled_start timestamptz, p_scheduled_end timestamptz, p_price numeric, p_notes text, p_extras jsonb,
  p_allow_overlap boolean default false, p_deposit_required boolean default false, p_deposit_amount numeric default null)
returns uuid
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  insert into appointments (company_id, client_id, service_id, professional_member_id, scheduled_start, scheduled_end,
                            price, notes, created_by, overlap_ok,
                            deposit_required, deposit_amount, deposit_status)
  values (p_company_id, p_client_id, p_service_id, p_professional_member_id, p_scheduled_start, p_scheduled_end,
          p_price, nullif(btrim(coalesce(p_notes, '')), ''), auth.uid(), coalesce(p_allow_overlap, false),
          coalesce(p_deposit_required, false), p_deposit_amount,
          case when coalesce(p_deposit_required, false) then 'pendente' else 'dispensado' end)
  returning id into v_id;
  perform set_appointment_extra_services(v_id, coalesce(p_extras, '[]'::jsonb));
  return v_id;
end;
$$;
revoke all on function create_appointment_with_extras(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, jsonb, boolean, boolean, numeric) from public, anon;
grant execute on function create_appointment_with_extras(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, jsonb, boolean, boolean, numeric) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function create_appointment_with_extras(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, jsonb, boolean, boolean, numeric) from service_role;
  end if;
end $$;


-- 3. RECEBIMENTOS: registro da cobrança ---------------------------------------
-- last_charged_at / charge_count: quando a pendência foi cobrada pela última
-- vez e quantas vezes. A tela mostra "Cobrado em dd/mm" e não cobra duas
-- vezes sem querer (a chave de idempotência é cobrança + dia, ver
-- lib/hive/charge-message.ts).
alter table payments
  add column if not exists last_charged_at timestamptz,
  add column if not exists charge_count int not null default 0;


-- 4. LISTA DE ESPERA -----------------------------------------------------------
create table if not exists waitlist (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id) on delete cascade,
  client_id uuid not null references clients (id) on delete cascade,
  service_id uuid references services (id) on delete set null,
  professional_member_id uuid references company_members (id) on delete set null,
  desired_date date,
  status text not null default 'pendente'
    check (status in ('pendente', 'avisado', 'agendado', 'cancelado')),
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists waitlist_company_status_idx on waitlist (company_id, status, created_at);
create index if not exists waitlist_client_idx on waitlist (client_id);

alter table waitlist enable row level security;
drop policy if exists "waitlist_all" on waitlist;
create policy "waitlist_all" on waitlist for all
  using (is_company_member(company_id)) with check (is_company_member(company_id));


-- 5. PEDIDO DE AVALIAÇÃO: controle de envio (mesmo padrão de
-- whatsapp_private.appointment_reminders, 0020) ------------------------------
create table if not exists whatsapp_private.review_requests (
  appointment_id uuid primary key,
  company_id uuid not null,
  status text not null default 'queued' check (status in ('queued', 'skipped')),
  reason text,
  outbox_id uuid,
  requested_date date not null default ((now() at time zone 'America/Sao_Paulo')::date)
);


-- 6. DINHEIRO EM PT-BR NO SQL ---------------------------------------------------
-- "R$ 1.234,56" sem depender de locale (o to_char com G/D muda com lc_numeric).
-- ESPELHA formatMoney de lib/hive/format.ts (Intl pt-BR/BRL).
create or replace function whatsapp_private.br_money(p numeric)
returns text
language plpgsql immutable
as $$
declare
  v_abs numeric := abs(coalesce(p, 0));
  v_int bigint := floor(v_abs)::bigint;
  v_cents int := round((v_abs - v_int) * 100)::int;
  v_s text;
  v_out text := '';
begin
  if v_cents = 100 then
    v_int := v_int + 1;
    v_cents := 0;
  end if;
  v_s := v_int::text;
  while length(v_s) > 3 loop
    v_out := '.' || right(v_s, 3) || v_out;
    v_s := left(v_s, length(v_s) - 3);
  end loop;
  v_out := v_s || v_out;
  -- Espaço inquebrável (U+00A0) após "R$", igual ao Intl.NumberFormat pt-BR
  -- usado por formatMoney no app — a paridade da confirmação depende disso.
  return (case when p < 0 then '-R$' || chr(160) else 'R$' || chr(160) end) || v_out || ',' || lpad(v_cents::text, 2, '0');
end;
$$;


-- 7. REGRA DO SINAL (espelha lib/hive/deposit.ts — se mudar uma, mude a outra)
-- Devolve o VALOR do sinal (numeric) ou NULL quando não se exige sinal.
create or replace function whatsapp_private.deposit_for(
  p_company_id uuid, p_is_new_client boolean, p_price numeric, p_duration_minutes int)
returns numeric
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
  v_percent numeric;
begin
  select * into c from companies where id = p_company_id;
  if not found then return null; end if;
  if not coalesce(c.deposit_enabled, false) then return null; end if;
  if coalesce(c.deposit_new_clients_only, true) and not coalesce(p_is_new_client, false) then return null; end if;
  if c.deposit_min_price is not null and coalesce(p_price, 0) < c.deposit_min_price then return null; end if;
  if c.deposit_min_duration is not null and coalesce(p_duration_minutes, 0) < c.deposit_min_duration then return null; end if;
  v_percent := least(greatest(coalesce(c.deposit_percent, 30), 1), 100);
  return round(coalesce(p_price, 0) * v_percent / 100, 2);
end;
$$;


-- 8. PARÁGRAFO DO SINAL NA CONFIRMAÇÃO (espelha depositParagraph de
-- lib/hive/deposit.ts; o teste de paridade 0018 cobre os dois lados) --------
create or replace function whatsapp_private.deposit_paragraph(
  p_amount numeric, p_pix_key text, p_policy text)
returns text
language plpgsql immutable
as $$
declare
  v_pix text := nullif(btrim(coalesce(p_pix_key, '')), '');
  v_policy text := nullif(btrim(coalesce(p_policy, '')), '');
begin
  return 'Para confirmar seu horário, envie o sinal de ' || whatsapp_private.br_money(p_amount)
    || ' via Pix' || case when v_pix is not null then ' (chave: ' || v_pix || ')' else '' end
    || '.' || E'\n' || coalesce(v_policy, 'Cancelamento gratuito até 24h antes. Depois disso, o sinal não é devolvido.');
end;
$$;


-- 9. CONFIRMAÇÃO COM SINAL ------------------------------------------------------
-- Mesmo despachante da 0027 (sistema ou mensagem própria), com o parágrafo do
-- sinal anexado quando o atendimento tem sinal pendente. Nome e parâmetros
-- iguais: gatilho da 0018 e fila continuam iguais.
create or replace function whatsapp_private.confirmation_text(p_appointment_id uuid, p_now timestamptz default now())
returns text
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  mt whatsapp_private.message_templates%rowtype;
  v_txt text;
  a appointments%rowtype;
  v_pix text;
  v_policy text;
begin
  select t.* into mt from whatsapp_private.message_templates t
  join appointments a on a.company_id = t.company_id where a.id = p_appointment_id;
  if found and mt.confirmation_mode = 'custom' and mt.confirmation_template is not null
     and cardinality(whatsapp_private.template_problems(mt.confirmation_template)) = 0 then
    v_txt := whatsapp_private.custom_confirmation_text(p_appointment_id, mt.confirmation_template);
  else
    v_txt := whatsapp_private.system_confirmation_text(p_appointment_id, p_now);
  end if;
  select * into a from appointments where id = p_appointment_id;
  if found and a.deposit_status = 'pendente' and a.deposit_amount is not null then
    select pix_key, cancellation_policy into v_pix, v_policy from companies where id = a.company_id;
    v_txt := v_txt || E'\n\n' || whatsapp_private.deposit_paragraph(a.deposit_amount, v_pix, v_policy);
  end if;
  return v_txt;
end;
$$;


-- 10. PÁGINA PÚBLICA DO ESTÚDIO -------------------------------------------------
-- get_public_studio: o que a página /agendar/[id] precisa — e SÓ isso. Roda
-- SECURITY DEFINER e devolve null quando o agendamento online está desligado,
-- então nenhuma RLS nova em tabela de tenant foi necessária. A chave Pix só
-- vem quando o sinal está ligado (é quando a cliente precisa dela).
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
    'deposit_enabled', coalesce(c.deposit_enabled, false),
    'pix_key', case when coalesce(c.deposit_enabled, false) then c.pix_key else null end,
    'cancellation_policy', c.cancellation_policy,
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'duration_minutes', s.duration_minutes, 'price', s.price)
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

-- get_public_day: o que a página precisa para montar a grade de um dia —
-- bloqueios e atendimentos existentes (só início/fim, sem cliente, sem preço,
-- sem notas). A grade em si é montada no app (computeFreeSlots, lib/hive).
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
      select jsonb_agg(jsonb_build_object('start', a.scheduled_start, 'end', a.scheduled_end) order by a.scheduled_start)
      from appointments a
      where a.company_id = c.id and a.professional_member_id = p_professional_member_id
        and a.scheduled_start < v_to and a.scheduled_start >= v_from
        and a.status not in ('cancelado', 'nao_compareceu')), '[]'::jsonb));
end;
$$;


-- 11. AGENDAMENTO ONLINE (RPC pública) ------------------------------------------
-- Valida tudo no servidor: agendamento ligado, telefone válido (normalize_br_phone,
-- mesma regra do app), serviço ativo da empresa, profissional ativa, horário
-- dentro do funcionamento (com override da profissional, igual a
-- resolveBusinessWindows) e sem bloqueio. O conflito de horário é decidido
-- pela exclusion constraint (23P01), como no agendamento interno. A cliente é
-- localizada ou criada pelo telefone normalizado (mesma regra de duplicidade
-- do cadastro). O gatilho da 0018 dispara a confirmação automática, como no
-- agendamento interno. Idempotente por (cliente + horário + serviço) no dia?
-- Não: um segundo envio com os mesmos dados tenta gravar de novo e esbarra na
-- constraint — a tela trata 23P01 como "horário ocupado".
create or replace function public.book_online_appointment(
  p_company_id uuid, p_client_name text, p_phone text, p_service_id uuid,
  p_professional_member_id uuid, p_start timestamptz, p_end timestamptz)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
  s services%rowtype;
  v_phone text;
  v_client clients%rowtype;
  v_is_new boolean;
  v_deposit numeric;
  v_appt_id uuid;
  v_weekday int;
  v_start_local time;
  v_end_local time;
  v_has_own boolean;
  v_inside boolean;
begin
  select * into c from companies where id = p_company_id;
  if not found or not coalesce(c.online_booking_enabled, false) then
    raise exception 'Agendamento online indisponível neste estúdio.' using errcode = 'P0002';
  end if;
  if p_end <= p_start then
    raise exception 'Horário inválido.' using errcode = '22000';
  end if;
  v_phone := normalize_br_phone(p_phone);
  if v_phone is null or length(v_phone) <> 13 then
    raise exception 'Informe um celular válido com DDD.' using errcode = '22000';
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

  -- cliente: localiza pelo telefone normalizado; cria quando não existe.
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

  v_is_new := not exists (select 1 from appointments
    where client_id = v_client.id and status = 'concluido');
  v_deposit := whatsapp_private.deposit_for(p_company_id, v_is_new, s.price,
    extract(epoch from (p_end - p_start))::int / 60);

  insert into appointments (company_id, client_id, service_id, professional_member_id,
    scheduled_start, scheduled_end, price, status, origin,
    deposit_required, deposit_amount, deposit_status)
  values (p_company_id, v_client.id, s.id, p_professional_member_id,
    p_start, p_end, s.price, 'agendado', 'online',
    v_deposit is not null, v_deposit, case when v_deposit is not null then 'pendente' else 'dispensado' end)
  returning id into v_appt_id;

  return jsonb_build_object(
    'appointment_id', v_appt_id,
    'deposit_required', v_deposit is not null,
    'deposit_amount', v_deposit,
    'pix_key', case when v_deposit is not null then c.pix_key else null end);
exception when exclusion_violation then
  raise exception 'Esse horário acabou de ser ocupado. Escolha outro horário.' using errcode = '23P01';
end;
$$;


-- 11b. PRÉVIA DO SINAL (página pública) ------------------------------------------
-- Quanto de sinal este agendamento pediria, ANTES de confirmar. Mesma regra
-- de deposit_for; cliente nova = sem atendimento concluído com esse telefone.
create or replace function public.preview_deposit(
  p_company_id uuid, p_phone text, p_service_id uuid, p_duration_minutes int)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
  s services%rowtype;
  v_phone text;
  v_is_new boolean;
  v_deposit numeric;
begin
  select * into c from companies where id = p_company_id;
  if not found or not coalesce(c.online_booking_enabled, false) then return null; end if;
  select * into s from services where id = p_service_id and company_id = p_company_id and active = true;
  if not found then return null; end if;
  v_phone := normalize_br_phone(p_phone);
  if v_phone is null then
    return jsonb_build_object('required', false, 'amount', null);
  end if;
  v_is_new := not exists (select 1 from appointments a join clients cl on cl.id = a.client_id
    where cl.company_id = p_company_id and cl.phone_normalized = v_phone and a.status = 'concluido');
  v_deposit := whatsapp_private.deposit_for(p_company_id, v_is_new, s.price, p_duration_minutes);
  return jsonb_build_object('required', v_deposit is not null, 'amount', v_deposit);
end;
$$;


-- 12. LISTA DE ESPERA PÚBLICA -----------------------------------------------------
-- Mesma localização/criação de cliente do agendamento online. Sem duplicar:
-- mesma cliente + serviço + profissional + data, ainda pendente, devolve a
-- linha que já existe.
create or replace function public.join_waitlist_public(
  p_company_id uuid, p_client_name text, p_phone text, p_service_id uuid,
  p_professional_member_id uuid, p_desired_date date)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c companies%rowtype;
  v_phone text;
  v_client clients%rowtype;
  v_row waitlist%rowtype;
begin
  select * into c from companies where id = p_company_id;
  if not found or not coalesce(c.online_booking_enabled, false) then
    raise exception 'Lista de espera indisponível neste estúdio.' using errcode = 'P0002';
  end if;
  v_phone := normalize_br_phone(p_phone);
  if v_phone is null or length(v_phone) <> 13 then
    raise exception 'Informe um celular válido com DDD.' using errcode = '22000';
  end if;
  if p_service_id is not null and not exists (select 1 from services
      where id = p_service_id and company_id = p_company_id and active = true) then
    raise exception 'Serviço não encontrado.' using errcode = 'P0002';
  end if;
  if p_professional_member_id is not null and not exists (select 1 from company_members
      where id = p_professional_member_id and company_id = p_company_id and active = true) then
    raise exception 'Profissional não encontrada.' using errcode = 'P0002';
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

  select * into v_row from waitlist
    where company_id = p_company_id and client_id = v_client.id and status = 'pendente'
      and service_id is not distinct from p_service_id
      and professional_member_id is not distinct from p_professional_member_id
      and desired_date is not distinct from p_desired_date;
  if found then
    return jsonb_build_object('waitlist_id', v_row.id, 'already', true);
  end if;

  insert into waitlist (company_id, client_id, service_id, professional_member_id, desired_date)
  values (p_company_id, v_client.id, p_service_id, p_professional_member_id, p_desired_date)
  returning * into v_row;
  return jsonb_build_object('waitlist_id', v_row.id, 'already', false);
end;
$$;


-- 13. AVISO DA LISTA DE ESPERA NO CANCELAMENTO --------------------------------------
-- Chamada pela tela depois que o cancelamento foi confirmado no banco. Pega a
-- PRIMEIRA da lista que combina com o horário que abriu (serviço, profissional
-- e data, quando informados na entrada; null = qualquer um) e avisa no WhatsApp.
-- A entrada fica 'avisado' com a hora do aviso; a primeira que responder fica
-- com o horário (a profissional agenda pela tela da lista de espera). Se o
-- WhatsApp estiver desligado, não marca nada e a tela avisa para avisar
-- manualmente — o aviso nunca se perde em silêncio.
create or replace function public.notify_waitlist_for_cancelled(p_appointment_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  a appointments%rowtype;
  e waitlist%rowtype;
  cl clients%rowtype;
  v_day date;
  v_block text;
  v_svc text;
  v_prof text;
  v_company text;
  v_txt text;
  rr jsonb;
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  select * into a from appointments where id = p_appointment_id;
  if not found or whatsapp_private.caller_role(a.company_id) is null then
    raise exception 'Agendamento não encontrado.' using errcode = 'P0002';
  end if;
  if a.status <> 'cancelado' then
    return jsonb_build_object('notified', false, 'reason', 'not_cancelled');
  end if;
  v_day := (a.scheduled_start at time zone 'America/Sao_Paulo')::date;

  select * into e from waitlist
    where company_id = a.company_id and status = 'pendente'
      and (service_id is null or service_id = a.service_id)
      and (professional_member_id is null or professional_member_id = a.professional_member_id)
      and (desired_date is null or desired_date = v_day)
    order by created_at asc limit 1;
  if not found then
    return jsonb_build_object('notified', false, 'reason', 'empty');
  end if;

  select * into cl from clients where id = e.client_id and company_id = a.company_id;
  v_block := case when not found then 'no_client' else whatsapp_private.recipient_block(cl) end;
  if v_block is not null then
    update waitlist set status = 'cancelado' where id = e.id;
    return jsonb_build_object('notified', false, 'reason', v_block);
  end if;
  if not whatsapp_private.session_ready(a.company_id) then
    return jsonb_build_object('notified', false, 'reason', 'whatsapp_off', 'client_name', cl.name);
  end if;

  select s.name into v_svc from services s where s.id = a.service_id;
  select coalesce(nullif(btrim(p.display_name), ''),
    split_part(btrim(coalesce(p.full_name, '')), ' ', 1), 'Profissional')
    into v_prof
    from company_members cm join profiles p on p.id = cm.user_id
    where cm.id = a.professional_member_id;
  select co.name into v_company from companies co where co.id = a.company_id;
  v_txt := 'Oi, ' || coalesce((regexp_split_to_array(btrim(coalesce(cl.name, '')), '\s+'))[1], '') || '! '
    || 'Abriu um horário na ' || coalesce(v_company, 'Sócia') || ': '
    || coalesce(v_svc, 'atendimento') || ' com ' || coalesce(v_prof, 'a profissional')
    || ' em ' || to_char(v_day, 'DD/MM') || ' às '
    || to_char(a.scheduled_start at time zone 'America/Sao_Paulo', 'HH24:MI')
    || '. Quer ficar com ele? Responda aqui que a gente confirma pra você. 💕';

  rr := whatsapp_private.enqueue_send(a.company_id, cl.id, a.id, cl.phone_normalized,
                                      v_txt, 'waitlist:' || e.id);
  update waitlist set status = 'avisado', notified_at = now() where id = e.id;
  return jsonb_build_object('notified', true, 'client_name', cl.name,
    'waitlist_id', e.id, 'outbox_id', rr ->> 'outbox_id');
exception when others then
  if sqlstate = 'AUW03' then
    return jsonb_build_object('notified', false, 'reason', 'rate_limited', 'client_name', cl.name);
  end if;
  raise warning 'aviso da lista de espera não enviado (%)', sqlstate;
  return jsonb_build_object('notified', false, 'reason', 'error');
end;
$$;


-- 14. PEDIDO DE AVALIAÇÃO (1h após o atendimento) -----------------------------------
-- review_text: texto do pedido. O link é o cadastrado pela empresa; a função
-- só é chamada quando ele existe (ver enqueue abaixo).
create or replace function whatsapp_private.review_text(p_appointment_id uuid)
returns text
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  a appointments%rowtype;
  v_nome text;
  v_link text;
begin
  select * into a from appointments where id = p_appointment_id;
  if not found then return null; end if;
  select nullif(btrim(coalesce(c.google_review_url, '')), '') into v_link
    from companies c where c.id = a.company_id;
  if v_link is null then return null; end if;
  select nullif((regexp_split_to_array(btrim(coalesce(cl.name, '')), '\s+'))[1], '')
    into v_nome from clients cl where cl.id = a.client_id;
  return 'Oi, ' || coalesce(v_nome, '') || '! Obrigada por ter vindo hoje 💕' || E'\n'
    || 'Se você gostou do atendimento, deixa sua avaliação pra gente? É rapidinho:' || E'\n'
    || v_link;
end;
$$;

-- enqueue_review_requests: roda por pg_cron a cada 15 min. Pega os atendimentos
-- CONCLUÍDOS cujo término foi há 1h–25h (janela que evita disparo em atraso
-- infinito se o cron parar um dia), sem pedido registrado, de empresa COM
-- link do Google. Mesmo padrão da 0020: por linha, com try/except; sem
-- sessão de WhatsApp, tenta na próxima rodada sem registrar nada.
create or replace function whatsapp_private.enqueue_review_requests(p_now timestamptz default now())
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  c clients%rowtype;
  v_reason text;
  v_txt text;
  rr jsonb;
  n_queued int := 0;
  n_skipped int := 0;
  n_retry int := 0;
begin
  for r in
    select a.id, a.company_id, a.client_id, a.scheduled_end
    from appointments a
    join companies co on co.id = a.company_id
    where a.status = 'concluido'
      and a.scheduled_end <= p_now - interval '1 hour'
      and a.scheduled_end > p_now - interval '25 hours'
      and nullif(btrim(coalesce(co.google_review_url, '')), '') is not null
      and not exists (select 1 from whatsapp_private.review_requests rr where rr.appointment_id = a.id)
    order by a.company_id, a.scheduled_end
  loop
    begin
      select * into c from clients where id = r.client_id and company_id = r.company_id;
      v_reason := case when not found then 'no_client' else whatsapp_private.recipient_block(c) end;
      if v_reason is not null then
        insert into whatsapp_private.review_requests (appointment_id, company_id, status, reason)
        values (r.id, r.company_id, 'skipped', v_reason) on conflict (appointment_id) do nothing;
        n_skipped := n_skipped + 1;
        continue;
      end if;
      if not whatsapp_private.session_ready(r.company_id) then
        n_retry := n_retry + 1;
        continue;
      end if;
      v_txt := whatsapp_private.review_text(r.id);
      if v_txt is null then
        insert into whatsapp_private.review_requests (appointment_id, company_id, status, reason)
        values (r.id, r.company_id, 'skipped', 'no_link') on conflict (appointment_id) do nothing;
        n_skipped := n_skipped + 1;
        continue;
      end if;
      rr := whatsapp_private.enqueue_send(r.company_id, c.id, r.id, c.phone_normalized,
                                          v_txt, 'review:' || r.id);
      insert into whatsapp_private.review_requests (appointment_id, company_id, status, outbox_id)
      values (r.id, r.company_id, 'queued', (rr ->> 'outbox_id')::uuid)
      on conflict (appointment_id) do nothing;
      n_queued := n_queued + 1;
    exception when others then
      if sqlstate = 'AUW03' then
        n_retry := n_retry + 1;
      else
        insert into whatsapp_private.review_requests (appointment_id, company_id, status, reason)
        values (r.id, r.company_id, 'skipped', 'error') on conflict (appointment_id) do nothing;
        n_skipped := n_skipped + 1;
        raise warning 'pedido de avaliação não enfileirado (%)', sqlstate;
      end if;
    end;
  end loop;
  return jsonb_build_object('status', 'ok', 'queued', n_queued, 'skipped', n_skipped, 'retry_later', n_retry);
end;
$$;

-- Agenda: a cada 15 min (pg_cron usa UTC; a janela de 1h–25h é em tempo
-- absoluto, então o fuso não importa aqui). Mesmo guarda das 0021/0026/0032.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise exception '0060 ABORTADA — a extensão pg_cron não está habilitada (ver 0016).' using errcode = '55000';
  end if;
end $$;
select cron.unschedule(jobid) from cron.job where jobname = 'aurea-wa-review-requests';
select cron.schedule('aurea-wa-review-requests', '*/15 * * * *', $job$select whatsapp_private.enqueue_review_requests()$job$);


-- 15. PERMISSÕES ----------------------------------------------------------------------
-- Públicas (anon + authenticated): só as três RPCs do estúdio. A de aviso da
-- lista de espera é só para membro autenticado (a tela chama depois do
-- cancelamento); as funções whatsapp_private continuam sem acesso direto.
revoke all on function public.get_public_studio(uuid) from public;
revoke all on function public.get_public_day(uuid, uuid, date) from public;
revoke all on function public.book_online_appointment(uuid, text, text, uuid, uuid, timestamptz, timestamptz) from public;
revoke all on function public.preview_deposit(uuid, text, uuid, int) from public;
revoke all on function public.join_waitlist_public(uuid, text, text, uuid, uuid, date) from public;
revoke all on function public.notify_waitlist_for_cancelled(uuid) from public;
grant execute on function public.get_public_studio(uuid) to anon, authenticated;
grant execute on function public.get_public_day(uuid, uuid, date) to anon, authenticated;
grant execute on function public.book_online_appointment(uuid, text, text, uuid, uuid, timestamptz, timestamptz) to anon, authenticated;
grant execute on function public.preview_deposit(uuid, text, uuid, int) to anon, authenticated;
grant execute on function public.join_waitlist_public(uuid, text, text, uuid, uuid, date) to anon, authenticated;
grant execute on function public.notify_waitlist_for_cancelled(uuid) to authenticated;
revoke all on function whatsapp_private.br_money(numeric) from public;
revoke all on function whatsapp_private.deposit_for(uuid, boolean, numeric, int) from public;
revoke all on function whatsapp_private.deposit_paragraph(numeric, text, text) from public;
revoke all on function whatsapp_private.review_text(uuid) from public;
revoke all on function whatsapp_private.enqueue_review_requests(timestamptz) from public;
