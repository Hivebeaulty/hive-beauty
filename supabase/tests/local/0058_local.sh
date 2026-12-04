#!/usr/bin/env bash
# ============================================================================
# 0058 — aviso no celular de WhatsApp desconectado/inativo. SOMENTE LOCAL.
# ============================================================================
set -uo pipefail
export PGOPTIONS="-c client_min_messages=warning"; DB=aurea_0058; R="$(cd "$(dirname "$0")/../.." && pwd)"
bash $R/tests/local/fresh_db.sh $DB 0058 >/dev/null || { echo "FALHA ao montar o banco"; exit 1; }
Q() { psql -X -q -A -t -v ON_ERROR_STOP=1 -d $DB -c "$1" 2>&1; }
SR() { psql -X -q -A -t -v ON_ERROR_STOP=1 -d $DB -c "begin; set local role service_role; $1; commit;" 2>&1; }
pass=0; fail=0; ok() { echo "PASS $1"; pass=$((pass+1)); }; ko() { echo "FAIL $1 -> ${2:-}"; fail=$((fail+1)); }
eq() { [[ "$2" == "$3" ]] && ok "$1" || ko "$1" "esperado [$3] veio [$2]"; }

Q "do \$\$ declare uA uuid; uB uuid; uC uuid; uF uuid; uG uuid; c uuid; x uuid; n uuid; begin
  insert into auth.users (email) values ('a@w.com') returning id into uA;
  insert into auth.users (email) values ('b@w.com') returning id into uB;
  insert into auth.users (email) values ('c@w.com') returning id into uC;
  insert into auth.users (email) values ('f@w.com') returning id into uF;
  insert into auth.users (email) values ('g@w.com') returning id into uG;
  insert into companies (name, status) values ('Studio', 'ativa') returning id into c;
  insert into companies (name, status) values ('Parada', 'inativa') returning id into x;
  insert into companies (name, status) values ('SemAparelho', 'ativa') returning id into n;
  insert into company_members (company_id, user_id, role) values (c, uA, 'owner'), (c, uB, 'admin'), (c, uC, 'professional'), (c, uF, 'admin');
  insert into company_members (company_id, user_id, role) values (x, uA, 'admin'), (n, uG, 'owner');
  insert into push_subscriptions (user_id, endpoint, p256dh, auth_key) values
    (uA, 'https://push.example/a-1-aaaaaaaaaaaa', 'p256dh-aaaaaaaaaaaaaaaaaaaa', 'auth-aaaa'),
    (uA, 'https://push.example/a-2-aaaaaaaaaaaa', 'p256dh-aaaaaaaaaaaaaaaaaaaa', 'auth-aaaa'),
    (uB, 'https://push.example/b-1-bbbbbbbbbbbb', 'p256dh-bbbbbbbbbbbbbbbbbbbb', 'auth-bbbb'),
    (uC, 'https://push.example/c-1-cccccccccccc', 'p256dh-cccccccccccccccccccc', 'auth-cccc'),
    (uF, 'https://push.example/f-1-ffffffffffff', 'p256dh-ffffffffffffffffffff', 'auth-ffff');
  insert into push_prefs (member_id, whatsapp_alert) select m.id, false from company_members m where m.user_id = uF;
  insert into whatsapp_private.sessions (company_id, status, connected_at, last_seen_at, lease_owner, lease_until)
  values (c, 'connected', now() - interval '1 day', now(), 'w~1', now() + interval '60 seconds'),
         (x, 'error', now() - interval '1 day', now(), null, null),
         (n, 'error', now() - interval '1 day', now(), null, null);
end \$\$" >/dev/null
C=$(Q "select id from companies where name='Studio'"); N=$(Q "select id from companies where name='SemAparelho'")
claim() { SR "select out_company_id, out_kind, out_reason, jsonb_array_length(coalesce(subs,'[]')) from push_claim_whatsapp_alerts() where out_company_id = '$C'" | tr '\n' ' ' | sed 's/ $//'; }
claim_all() { SR "select count(*) from push_claim_whatsapp_alerts()" | head -1; }
set_s() { Q "update whatsapp_private.sessions set $1 where company_id = '$C'" >/dev/null; }

eq "saudável: não avisa e não abre ocorrência" "$(claim)|$(Q "select count(*) from push_whatsapp_alert_state where company_id='$C'")" "|0"
eq "empresa inativa não é avisada (mesmo em erro)" "$(Q "select count(*) from push_whatsapp_alert_state s join companies c on c.id=s.company_id where c.name='Parada'")" "0"

# inativo (sem sinal do worker): espera 5 min
set_s "last_seen_at = now() - interval '5 minutes', lease_until = now() - interval '4 minutes'"
eq "inativo: 1ª volta só abre a ocorrência (espera 5 min)" "$(claim)" ""
Q "update push_whatsapp_alert_state set down_since = now() - interval '2 minutes' where company_id='$C'" >/dev/null
eq "inativo há 2 min: ainda não avisa" "$(claim)" ""
Q "update push_whatsapp_alert_state set down_since = now() - interval '6 minutes' where company_id='$C'" >/dev/null
R1="$(claim)"; eq "inativo há 6 min: avisa dono e admin (3 aparelhos; sem professional e sem quem desligou)" "$R1" "$C|down|stale|3"
eq "não repete na volta seguinte" "$(claim)" ""
Q "update push_whatsapp_alert_state set notified_at = now() - interval '7 hours' where company_id='$C'" >/dev/null
eq "continua fora: lembra depois de 6 h" "$(claim)" "$C|down|stale|3"

# voltou
set_s "last_seen_at = now(), lease_until = now() + interval '60 seconds'"
eq "voltou ao normal: avisa 'reconectado' uma vez" "$(claim)" "$C|recovered|stale|3"
eq "e limpa a ocorrência" "$(claim)|$(Q "select count(*) from push_whatsapp_alert_state where company_id='$C'")" "|0"

# sem posse vigente, mas com sinal recente
set_s "lease_until = now() - interval '1 minute'"
claim >/dev/null
eq "conectado com posse vencida conta como inativo" "$(Q "select reason from push_whatsapp_alert_state where company_id='$C'")" "stale"
set_s "lease_until = now() + interval '60 seconds'"; claim >/dev/null

# estados terminais: avisa na hora
set_s "status='error', last_error='falha'"
eq "erro: avisa na hora" "$(claim)" "$C|down|error|3"
set_s "status='connected', last_error=null"; claim >/dev/null
set_s "status='logged_out', last_error='Aparelho removido', phone=null"
eq "aparelho removido pelo celular (logged_out com erro): avisa na hora" "$(claim)" "$C|down|logged_out|3"
set_s "status='disconnected', last_error=null"; claim >/dev/null
set_s "status='logged_out', last_error=null"
eq "desconectar pelo app (sem erro) NÃO avisa" "$(claim)" ""
set_s "status='disconnected', connected_at=null"
eq "nunca conectou: não avisa" "$(claim)" ""
set_s "status='connected', connected_at=now()"

# mudança de motivo gera aviso novo
set_s "last_seen_at = now() - interval '5 minutes'"; claim >/dev/null
Q "update push_whatsapp_alert_state set down_since = now() - interval '6 minutes' where company_id='$C'" >/dev/null; claim >/dev/null
set_s "status='error', last_seen_at=now()"
eq "stale→erro: aviso novo (motivo mudou)" "$(claim)" "$C|down|error|3"
set_s "status='connected', last_error=null"; claim >/dev/null; claim >/dev/null

# ninguém com aparelho: não gasta o aviso
Q "update whatsapp_private.sessions set status='error' where company_id='$N'" >/dev/null
SR "select count(*) from push_claim_whatsapp_alerts() where out_company_id='$N'" >/dev/null
eq "sem aparelho inscrito: aviso não é gasto" "$(Q "select notified_at is null from push_whatsapp_alert_state where company_id='$N'")" "t"
Q "insert into push_subscriptions (user_id, endpoint, p256dh, auth_key) select user_id, 'https://push.example/g-1-gggggggggggg', 'p256dh-gggggggggggggggggggg', 'auth-gggg' from company_members where company_id='$N'" >/dev/null
eq "…e chega a quem inscrever depois" "$(SR "select out_kind, jsonb_array_length(subs) from push_claim_whatsapp_alerts() where out_company_id='$N'")" "down|1"

# concorrência: duas voltas ao mesmo tempo não duplicam
set_s "status='error'"; claim >/dev/null
Q "update push_whatsapp_alert_state set notified_at = null where company_id='$C'" >/dev/null
( SR "select count(*) from push_claim_whatsapp_alerts() where out_company_id='$C'" > /tmp/w58_a ) & ( SR "select count(*) from push_claim_whatsapp_alerts() where out_company_id='$C'" > /tmp/w58_b ) & wait
eq "duas execuções simultâneas reservam UM aviso" "$(( $(head -1 /tmp/w58_a) + $(head -1 /tmp/w58_b) ))" "1"

# privilégios e reaplicação
out="$(psql -X -q -A -t -d $DB -c "begin; set local role authenticated; select * from push_claim_whatsapp_alerts(); commit;" 2>&1)"
[[ "$out" == *"permission denied"* ]] && ok "usuária logada não executa a função" || ko "usuária logada não executa a função" "$out"
out="$(psql -X -q -A -t -d $DB -c "begin; set local role authenticated; select * from push_whatsapp_alert_state; commit;" 2>&1)"
[[ "$out" == *"permission denied"* ]] && ok "usuária logada não lê a tabela" || ko "usuária logada não lê a tabela" "$out"
psql -X -q -v ON_ERROR_STOP=1 -d $DB -f $R/migrations/0058_push_whatsapp_alerts.sql >/dev/null 2>&1 && ok "migration reaplicável (idempotente)" || ko "migration reaplicável"
echo "RESULTADO: $pass ok, $fail falhas"; [[ $fail -eq 0 ]]
