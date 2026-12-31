#!/usr/bin/env bash
# ============================================================================
# 0068 — push no celular das notificações do link. SOMENTE LOCAL.
# ============================================================================
set -uo pipefail
export PGOPTIONS="-c client_min_messages=warning"; DB=aurea_0068; R="$(cd "$(dirname "$0")/../.." && pwd)"
# fresh_db até a 0063 (exige WITH_CRON=1 e pg_cron pré-carregado, ver fresh_db.sh);
# a 0064 usa storage.* sem shim no harness local, então criamos o mínimo aqui
# e aplicamos 0064–0068 na mão, na ordem.
WITH_CRON=1 bash $R/tests/local/fresh_db.sh $DB 0063 >/dev/null || { echo "FALHA ao montar o banco"; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -d $DB >/dev/null <<'SQL'
create schema if not exists storage;
create table if not exists storage.buckets (id text primary key, name text, public boolean);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$ select string_to_array(name, '/') $$;
SQL
for m in 0064_imagem_servico 0065_claude_conexao 0066_agendamento_link_janela \
         0067_link_notificacoes_habilitacao_dia_vazio 0068_push_notificacoes_link; do
  psql -X -q -1 -v ON_ERROR_STOP=1 -d $DB -f $R/migrations/$m.sql >/dev/null \
    || { echo "FALHA ao aplicar $m"; exit 1; }
done
Q() { psql -X -q -A -t -v ON_ERROR_STOP=1 -d $DB -c "$1" 2>&1; }
SR() { psql -X -q -A -t -v ON_ERROR_STOP=1 -d $DB -c "begin; set local role service_role; $1; commit;" 2>&1; }
pass=0; fail=0; ok() { echo "PASS $1"; pass=$((pass+1)); }; ko() { echo "FAIL $1 -> ${2:-}"; fail=$((fail+1)); }
eq() { [[ "$2" == "$3" ]] && ok "$1" || ko "$1" "esperado [$3] veio [$2]"; }

Q "do \$\$ declare uA uuid; uB uuid; uC uuid; uF uuid; uG uuid; c uuid; n uuid; begin
  insert into auth.users (email) values ('a@w.com') returning id into uA;
  insert into auth.users (email) values ('b@w.com') returning id into uB;
  insert into auth.users (email) values ('c@w.com') returning id into uC;
  insert into auth.users (email) values ('f@w.com') returning id into uF;
  insert into auth.users (email) values ('g@w.com') returning id into uG;
  insert into companies (name, status) values ('Studio', 'ativa') returning id into c;
  insert into companies (name, status) values ('SemAparelho', 'ativa') returning id into n;
  insert into company_members (company_id, user_id, role) values
    (c, uA, 'owner'), (c, uB, 'admin'), (c, uC, 'professional'), (c, uF, 'professional');
  insert into company_members (company_id, user_id, role) values (n, uG, 'owner');
  insert into push_subscriptions (user_id, endpoint, p256dh, auth_key) values
    (uA, 'https://push.example/a-1-aaaaaaaaaaaa', 'p256dh-aaaaaaaaaaaaaaaaaaaa', 'auth-aaaa'),
    (uB, 'https://push.example/b-1-bbbbbbbbbbbb', 'p256dh-bbbbbbbbbbbbbbbbbbbb', 'auth-bbbb'),
    (uC, 'https://push.example/c-1-cccccccccccc', 'p256dh-cccccccccccccccccccc', 'auth-cccc');
end \$\$" >/dev/null
C=$(Q "select id from companies where name='Studio'"); N=$(Q "select id from companies where name='SemAparelho'")
MC=$(Q "select m.id from company_members m join auth.users u on u.id=m.user_id where m.company_id='$C' and u.email='c@w.com'")
MF=$(Q "select m.id from company_members m join auth.users u on u.id=m.user_id where m.company_id='$C' and u.email='f@w.com'")
claim() { SR "select out_kind, jsonb_array_length(coalesce(subs,'[]')) from push_claim_link_notifications() where out_company_id = '$1' order by out_kind" | tr '\n' ' ' | sed 's/ $//'; }
notif() { Q "insert into company_notifications (company_id, professional_member_id, kind, title, body, dedupe_key)
             values ('$1', $2, '$3', 'Título $3', 'Corpo $3', '$4')" >/dev/null; }

eq "sem notificação: nada a enviar" "$(claim $C)" ""

# marcação direta: vai só para a profissional do atendimento
notif $C "'$MC'" marcacao_link k1
eq "marcação direta: reserva 1, aparelho da profissional" "$(claim $C)" "marcacao_link|1"
eq "não repete no ciclo seguinte (uma vez só)" "$(claim $C)" ""
eq "push_sent_at marcado" "$(Q "select push_sent_at is not null from company_notifications where dedupe_key='k1'")" "t"

# profissional sem aparelho: cai para dono/admin
notif $C "'$MF'" pedido_aprovacao k2
eq "pedido aguardando, profissional sem aparelho: dono+admin (2)" "$(claim $C)" "pedido_aprovacao|2"

# sem profissional na notificação: dono/admin
notif $C "null" remarcacao_link k3
eq "remarcação sem profissional: dono+admin (2)" "$(claim $C)" "remarcacao_link|2"

# empresa sem aparelho inscrito: não quebra e não gasta o aviso
notif $N "null" marcacao_link k4
eq "sem aparelho inscrito: nada reservado" "$(claim $N)" ""
eq "…e o aviso não é gasto" "$(Q "select push_sent_at is null from company_notifications where dedupe_key='k4'")" "t"
Q "insert into push_subscriptions (user_id, endpoint, p256dh, auth_key)
   select user_id, 'https://push.example/g-1-gggggggggggg', 'p256dh-gggggggggggggggggggg', 'auth-gggg'
     from company_members where company_id='$N'" >/dev/null
eq "…e chega a quem inscrever depois" "$(claim $N)" "marcacao_link|1"

# notificação velha (>24 h): não chega atrasada, fica marcada como vencida
notif $C "'$MC'" marcacao_link k5
Q "update company_notifications set created_at = now() - interval '25 hours' where dedupe_key='k5'" >/dev/null
eq "notificação de 25 h atrás não é enviada" "$(claim $C)" ""
eq "…e fica marcada como vencida" "$(Q "select push_sent_at is not null from company_notifications where dedupe_key='k5'")" "t"

# concorrência: duas voltas ao mesmo tempo não duplicam
notif $C "'$MC'" pedido_aprovacao k6
( SR "select count(*) from push_claim_link_notifications() where out_company_id='$C'" > /tmp/w68_a ) & ( SR "select count(*) from push_claim_link_notifications() where out_company_id='$C'" > /tmp/w68_b ) & wait
eq "duas execuções simultâneas reservam UMA notificação" "$(( $(head -1 /tmp/w68_a) + $(head -1 /tmp/w68_b) ))" "1"

# privilégios e reaplicação
out="$(psql -X -q -A -t -d $DB -c "begin; set local role authenticated; select * from push_claim_link_notifications(); commit;" 2>&1)"
[[ "$out" == *"permission denied"* ]] && ok "usuária logada não executa a função" || ko "usuária logada não executa a função" "$out"
psql -X -q -v ON_ERROR_STOP=1 -d $DB -f $R/migrations/0068_push_notificacoes_link.sql >/dev/null 2>&1 && ok "migration reaplicável (idempotente)" || ko "migration reaplicável"
echo "RESULTADO: $pass ok, $fail falhas"; [[ $fail -eq 0 ]]
