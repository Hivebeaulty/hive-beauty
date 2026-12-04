# WhatsApp da Sócia — perda de posse (lease), ACK de status e persistência (02/12/2026)

Worker `whatsapp-worker` 0.4.2 → 0.5.0. Migration proposta: `0057_whatsapp_lease_fencing.sql` (**não aplicada**).

## 1. Causa da perda do lease

**Fato (banco, produção, 02/12 UTC):** os leases das 3 empresas e o batimento do worker pararam de renovar JUNTOS
(último batimento 22:04:56; últimas renovações 22:04:57–58). Não foi perda por empresa: foi o laço único do manager que parou.
O primeiro `AUW10` nos logs do Postgres é de 22:05:58.138, 40 ms depois da expiração do primeiro lease. O Supavisor não mostra
nenhuma consulta do worker entre 22:04:58 e 22:05:58 (as conexões ociosas foram fechadas às 22:05:28 e 22:05:58).

**Descartado pelas evidências:** mudança de `worker_id` (fixo `discloud-aurea-wa-1`, uma única linha em `workers`), outro dono
da posse, diferença de relógio (a expiração é calculada só pelo relógio do banco), aquisição não atômica (`acquire_lease` é um
único UPDATE condicional).

**Falha estrutural (no código 0.4.2):**
1. Renovação, adoção e fila rodavam no MESMO laço sequencial, sem timeout. Uma única espera pendurada (consulta sem `query_timeout`
   do cliente numa conexão morta, ou `await` sem limite em `stop()`/`flush()`) parava a renovação de todas as empresas.
2. A verificação de segurança (`#enforceLeaseSafety`) só rodava no `catch` do tick. Com o tick pendurado ela nunca rodava.
3. Nada cercava o socket nem a camada de credenciais: o Baileys seguia aberto, recebendo e gravando sem posse. O estado Signal em
   memória avançava enquanto o banco recusava (AUW10) → divergência → `failed to decrypt`, `bad_session`.
4. "conectado" era logado antes do `setState`, cujo erro era engolido (`#safe`).
5. `WORKER_ID` fixo: dois processos com o mesmo id (Discloud duplicado) passavam juntos no `assert_lease`.

**Não provado:** o que exatamente pendurou o tick às 22:04:58 (pergunta aberta: log do Discloud entre 19:04 e 19:06 BRT). A correção
não depende disso: nenhuma espera pode mais parar a renovação nem manter o socket sem posse.

## 2. Correção implementada
- `lease.js`: `LeaseGuard` (prova local com relógio monotônico, contada do início do pedido de renovação; cerca definitiva),
  `withTimeout`, `LeaseLostError`.
- `manager.js`: guardião da posse em timer próprio (renova todas as empresas em paralelo, cada uma com timeout); vigia a cada 1 s
  (cerca se passar de TTL × 0,7 sem confirmação); tick com timeout; aquisição só pelo banco (sem comparar relógios); a empresa
  cercada só roda de novo depois de readquirir a posse e com o socket antigo totalmente encerrado.
- `session.js`: `fence()` síncrono (fecha o socket, bloqueia gravações, impede reconexão); "operacional" = socket aberto + posse
  válida + credenciais carregadas + gravação de teste confirmada; AUW10 em qualquer ponto cerca a sessão; falha de persistência
  deixa de ser aviso (sessão sai de operação, recarrega do banco, credenciais nunca são apagadas).
- `auth-state.js`: guard antes de cada ida ao banco; retry com espera crescente; buffer de gravações pendentes (nada é
  descartado em silêncio e as leituras enxergam o buffer); AUW10 nunca é repetido.
- `db.js`/`index.js`: `query_timeout` no cliente; pool próprio para posse; `worker_id` por execução
  (`<grupo>~<boot>-<aleatório>`).
- Migration 0057 (a aprovar): `lease_epoch`; `acquire_lease` deixa a execução NOVA do mesmo grupo assumir de imediato a posse da
  anterior (a antiga passa a receber AUW10); `wa_get_status`/`session_ready` exigem posse vigente; view `v_session_health`.

### Correção posterior: migration 0059
A 0057 fez `session_ready` e `wa_get_status` exigirem posse vigente. Isso tinha um efeito colateral: ao reiniciar o worker de
forma limpa (a posse é liberada, `lease_until` nulo) as confirmações deixavam de entrar na fila durante o reinício. A **0059**
recria as duas funções: posse VENCIDA continua contando como "não pronto"; posse LIBERADA volta a depender só do sinal recente.
Aplicar a 0059 em produção se a 0057 já foi aplicada.

## 3. ACK de status
Fato (node_modules): `stanza-ack.js` e `messages-recv.js` são IDÊNTICOS no Baileys rc14 e no 7.0.0 → não há correção em versão
posterior. Com `shouldIgnoreJid` ligado, o Baileys responde NACK com erro 500 às mensagens ignoradas (inclusive `status@broadcast`);
`stream:error` vira `bad_session` (500) em `socket.js`. É independente do lease (derruba o socket, não a posse).
**Hipótese, não confirmada:** o log fala em `class=status`, o código gera `class=message`; não foi possível reproduzir sem o WhatsApp real.
Correção (reversível): status passa pelo caminho normal (ACK comum) e o conteúdo continua descartado; `WA_IGNORE_STATUS=true` volta ao
filtro antigo. Risco: o Baileys volta a tentar decifrar status (mais gravações); validar em uma empresa antes das demais.

## 4. ATENÇÃO antes de subir o worker
Há pedidos `disconnect` PENDENTES na fila (046eb418… e f3f32320…). Ao subir, o worker faz logout e APAGA as credenciais dessas
empresas (novo QR). Se não forem intencionais, cancelar antes:
```sql
-- conferir
select id, company_id, kind, status, created_at from whatsapp_private.outbox where kind = 'disconnect' and status = 'pending';
-- cancelar (só se não forem intencionais) e voltar a sessão ao estado anterior
update whatsapp_private.outbox set status = 'canceled' where kind = 'disconnect' and status = 'pending' and company_id in ('<id1>','<id2>');
update whatsapp_private.sessions set status = 'connected' where status = 'disconnect_requested' and company_id in ('<id1>','<id2>');
```

## 5. Deploy seguro
1. Resolver o item 4. 2. Backup: o `git bundle` desta entrega (e um snapshot do banco no Supabase).
3. Aplicar a migration 0057 (aditiva; funciona com o worker antigo). 4. Subir o worker 0.5.0 (um único processo; confirmar no Discloud).
5. Nos primeiros 2 min: `select * from whatsapp_private.v_session_health;` → `lease_ok` e `operational` verdadeiros.
6. Observar 30 min. Reverter: voltar o worker anterior (a migration é compatível) e/ou `WA_IGNORE_STATUS=true`.

## 6. Como verificar em produção
```sql
select company_id, status, lease_owner, lease_epoch, lease_remaining_s, seen_ago_s, lease_ok, operational, auth_rows
from whatsapp_private.v_session_health;                      -- lease_remaining_s deve ficar entre ~40 e 60 e nunca chegar a 0
select worker_id, last_seen_at, now() - last_seen_at from whatsapp_private.workers order by last_seen_at desc limit 3;  -- < 15 s
```
Nos logs do worker: `renovação da posse falhou` (aviso, tolerado até 42 s), `posse não comprovada: cercando a sessão` (deve ser raro) e
`conectado (operacional ...)`. Qualquer `AUW10` no Postgres depois do deploy é sinal de processo duplicado.

## 7. Testes
`npm test` (whatsapp-worker): 105 testes, 0 falhas (86 anteriores + 19 novos em `test/unit/lease-fencing.test.js`, cobrindo os 15
cenários pedidos + causa raiz). **A suíte de integração com Postgres local (`test/integration/run-local.sh`) NÃO foi executada**
neste ambiente; `process.test.js` foi ajustado ao id por execução e precisa rodar antes do merge. Nada foi testado contra o WhatsApp real.
