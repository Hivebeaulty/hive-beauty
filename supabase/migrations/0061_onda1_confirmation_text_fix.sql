-- 0061 — Corrige confirmation_text da 0060 (Onda 1)
--
-- A 0060 declarou a variável `a appointments%rowtype` E usou o alias `a` no
-- JOIN (`join appointments a on a.company_id = ...`). O PL/pgSQL trata
-- `a.company_id` como ambíguo (variável ou coluna) e a função quebra em TODA
-- chamada — ou seja, nenhuma mensagem de confirmação seria gerada. O teste
-- de paridade 0018 pegou isso antes de aplicar em produção.
--
-- Correção: variável renomeada para `appt`; comportamento idêntico.
-- A 0060 não foi editada (migration mergeada não se reescreve); a correção
-- vai nesta migration, que deve ser aplicada junto com a 0060.

create or replace function whatsapp_private.confirmation_text(p_appointment_id uuid, p_now timestamptz default now())
returns text
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  mt whatsapp_private.message_templates%rowtype;
  v_txt text;
  appt appointments%rowtype;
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
  select * into appt from appointments where id = p_appointment_id;
  if found and appt.deposit_status = 'pendente' and appt.deposit_amount is not null then
    select pix_key, cancellation_policy into v_pix, v_policy from companies where id = appt.company_id;
    v_txt := v_txt || E'\n\n' || whatsapp_private.deposit_paragraph(appt.deposit_amount, v_pix, v_policy);
  end if;
  return v_txt;
end;
$$;
