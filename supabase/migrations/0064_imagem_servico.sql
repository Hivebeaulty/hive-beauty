-- 0064: imagem opcional do procedimento no cadastro de serviço.
-- Pedido real da Lívia Kayllane (cortesia) em 14/12/2026: "não dá pra
-- colocar imagem dos procedimentos?" — mostrar o resultado ajuda a cliente
-- a escolher, inclusive na página pública de agendamento online.
--
-- image_url guarda a URL pública do arquivo no bucket service-images.
-- O caminho do arquivo é <company_id>/<arquivo>: a escrita no storage só é
-- permitida para membros daquela empresa; a leitura é pública porque a
-- página /agendar/[companyId] mostra a imagem sem login.

alter table services add column if not exists image_url text;

insert into storage.buckets (id, name, public)
values ('service-images', 'service-images', true)
on conflict (id) do nothing;

-- Leitura pública (página de agendamento online).
drop policy if exists "service-images leitura publica" on storage.objects;
create policy "service-images leitura publica"
  on storage.objects for select
  using (bucket_id = 'service-images');

-- Escrita só para membros da empresa dona da pasta <company_id>/...
drop policy if exists "service-images escrita da empresa" on storage.objects;
create policy "service-images escrita da empresa"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'service-images'
    and is_company_member((storage.foldername(name))[1]::uuid)
  );

drop policy if exists "service-images atualizacao da empresa" on storage.objects;
create policy "service-images atualizacao da empresa"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'service-images'
    and is_company_member((storage.foldername(name))[1]::uuid)
  )
  with check (
    bucket_id = 'service-images'
    and is_company_member((storage.foldername(name))[1]::uuid)
  );

drop policy if exists "service-images remocao da empresa" on storage.objects;
create policy "service-images remocao da empresa"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'service-images'
    and is_company_member((storage.foldername(name))[1]::uuid)
  );

-- Página pública passa a receber a imagem do serviço (null quando não há).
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
