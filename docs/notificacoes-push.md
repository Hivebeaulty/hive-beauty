# Aviso no celular antes do atendimento (notificação push)

A profissional ativa em **Mais → Configurações → Avisos no celular**, escolhe a antecedência
(15 min, 30 min, 1 h, 2 h ou desligado) e recebe no celular: **"Daqui a 30 min: Ana"** / **"Gel nas mãos às 14:30"**.
Ao tocar, abre a Agenda. Migration `0048`; função `push-appointment-alerts`; service worker `public/sw.js`.

## Como funciona

1. No aparelho, o navegador cria uma inscrição de push (precisa da permissão e da chave VAPID pública) e o app a
   grava em `push_subscriptions`. A antecedência fica em `push_prefs` (por membro; vazio = desligado).
2. A cada minuto o `pg_cron` (`aurea-push-alerts`) chama a Edge Function com o segredo `push_alerts_cron` (Vault).
3. A função chama `push_claim_due_alerts()`, que reserva em `push_alert_log` os avisos que chegaram na hora e devolve
   o que enviar. Depois envia o Web Push a cada aparelho. Aparelho recusado (404/410) é removido.

Regras: só atendimentos `agendado` ou `confirmado` que ainda não começaram; vai para a profissional responsável;
só se o horário do aviso chegou nos últimos 15 minutos (sem aviso atrasado); remarcar gera um aviso novo.

## Configuração (uma vez)

1. Gerar as chaves: `node scripts/gerar-vapid.cjs` (ou `npx web-push generate-vapid-keys`).
2. **Supabase → Edge Functions → Secrets:** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e, se quiser, `VAPID_SUBJECT`
   (um `mailto:` ou `https:` de contato; o padrão é a landing). A chave privada vai SÓ aqui.
3. **Vercel → Settings → Environment Variables:** `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (a pública) em Production e Preview;
   depois faça um novo deploy (a variável é lida na hora do build).
4. Aplicar a migration `0048` e publicar a função `push-appointment-alerts` **sem JWT**.

## Como testar

- No celular: ativar os avisos e tocar em **Testar neste aparelho** (mostra a notificação localmente).
- De ponta a ponta: com os avisos em 15 min, criar um atendimento seu daqui a ~20 minutos e esperar o aviso.
- Logs da função (Supabase → Edge Functions → push-appointment-alerts): `{"alerts":1,"sent":1,"failed":0,"dropped":0}`.

## Limites conhecidos

- **iPhone:** o push só funciona com a Sócia instalada na tela inicial (iOS 16.4 ou mais novo).
- Se o navegador trocar a inscrição do aparelho, os avisos param até a profissional abrir
  Configurações (o card refaz o registro) ou ativar de novo.
- O aviso pode chegar com até ~1 minuto de diferença (o agendador roda por minuto).

## Desligar

Pela profissional: Configurações → "Desligado" (ou "Desativar neste aparelho").
Geral: `select cron.unschedule('aurea-push-alerts');`

## Aviso semanal de clientes sumidas (migration 0049)

Toda **segunda-feira, a partir das 9h (Brasília)**, quem tem aparelho inscrito recebe um aviso com quantas clientes
passaram da hora de voltar: **"5 clientes sumidas"** / **"Dê uma olhada na lista e entre em contato com elas."**
Ao tocar, abre **Clientes → Sumidas**. Só chega se houver pelo menos 1 sumida; cada pessoa pode desligar em
Configurações → Avisos no celular → Clientes sumidas.

- **Quem é "sumida":** a mesma regra da aba Sumidas (`lib/hive/relationship.ts`): cliente ativa que passou de 1,5x o
  intervalo médio das visitas dela (ou de 60 dias, com 0 ou 1 visita). Quem foi inativada não conta. A contagem é feita
  pela função `push-appointment-alerts` com uma cópia dessa regra (`isOverdueClient`); `tests/push-overdue.test.cjs`
  compara as duas.
- **Uma vez por semana:** `push_claim_weekly_overdue()` reserva o aviso em `push_weekly_log` (membro + semana). Se a
  função ficar fora do ar na segunda, a semana passa.
- **Teste manual (fora de segunda):** chamar a função com o segredo do cron e o corpo
  `{"forceOverdueMember":"<id do membro>"}`. Ignora o dia/hora e o limite semanal e envia só a esse membro.

## Lembrete dos compromissos da agenda (migration 0056)

Ao **bloquear um horário** (folga, almoço, consulta, compromisso pessoal; botão **Bloquear** na Agenda) a profissional
escolhe **Lembrete no celular** e recebe o aviso antes do compromisso, como numa agenda pessoal:
**"Daqui a 30 min: Almoço"** / **"12:00–13:00"**. Ao tocar, abre a Agenda no dia do compromisso (`/agenda?data=…`).

- **Opções (horário):** sem lembrete (padrão), na hora, 15 min, 30 min, 1 h, 2 h ou 1 dia antes.
  **Dia todo:** no próprio dia às 8h, ou na véspera às 18h (horário de Brasília).
- **Quem recebe:** a profissional do bloqueio; se o bloqueio é de **toda a equipe**, todos os membros ativos. Só chega a quem
  ativou os avisos no celular (Configurações → Avisos no celular). A opção "Desligado" do aviso de atendimento **não** desliga
  este lembrete: ele vale por compromisso.
- **Mesmo caminho do aviso de atendimento:** o `pg_cron` do minuto chama `push-appointment-alerts`, que agora também chama
  `push_claim_due_block_reminders()`. Os avisos reservados ficam em `push_block_alert_log` (bloqueio + horário do aviso).
- **Regras:** só se o horário do aviso chegou nos últimos 15 minutos (sem aviso atrasado); só enquanto o compromisso não
  terminou; mudar o horário do bloqueio gera um aviso novo, mudar só a observação não repete; se ninguém do bloqueio tem
  aparelho inscrito, o aviso não é gasto (quem inscrever a tempo ainda recebe); empresa inativa não recebe.

### Ordem de publicação

1. Aplicar a migration `0056` (coluna `blocked_times.remind_before_minutes` + função + registro).
2. Publicar de novo a função `push-appointment-alerts` (**sem JWT**, como antes).
3. O app (a Vercel publica o `main`).

O app aguenta a ordem trocada: **sem a 0056** a agenda e o bloqueio funcionam normalmente, só não há lembrete (escolher um
mostra "o lembrete ainda não está disponível"). **Sem a função nova**, os lembretes ficam guardados no banco e o aviso de
atendimento segue igual (um erro no lembrete nunca derruba o aviso de atendimento).

### Como testar

- Bloquear um horário daqui a ~20 minutos com "15 minutos antes" e esperar o aviso (com os avisos ativos no aparelho).
- Logs da função: `{"alerts":0,…,"blocks":{"reminders":1,"sent":1,"failed":0,"dropped":0,"missing":false,"error":false}}`.
  `"missing":true` = a 0056 ainda não foi aplicada.
- Banco: `supabase/tests/local/0056_local.sh` (Postgres local) e `tests/push-block-reminders.test.cjs`.

### Desligar

Pela profissional: escolher **Sem lembrete** no compromisso. Geral: `update blocked_times set remind_before_minutes = null;`
(o aviso de atendimento e o de clientes sumidas não são afetados).

## WhatsApp desconectado ou inativo (migration 0058)

Quando o WhatsApp da empresa cai, **dono e administradores** com aparelho inscrito recebem no celular:
**"WhatsApp inativo"** / **"WhatsApp com erro"** / **"WhatsApp desconectado"** e, quando volta, **"WhatsApp reconectado"**.
Ao tocar, abre **Mais → Configurações** (onde está o painel do WhatsApp). O aviso de "reconectado" usa a mesma tag e
substitui o de "fora do ar" no aparelho.

| Situação (empresa que já conectou alguma vez) | Quando avisa |
|---|---|
| `inativo`: status "conectado/conectando", mas sem sinal do worker (`last_seen_at` antigo) ou com a posse vencida | depois de **5 min** (não avisa em deploy/reinício do worker) |
| `erro`: o worker desistiu de reconectar | na hora |
| `desconectado`: o celular removeu o aparelho (precisa ler o QR de novo) | na hora |

- **Não avisa:** desconectar pelo próprio app (termina sem erro), empresa que nunca conectou, empresa inativa, profissionais
  e recepção. Quem não tem aparelho inscrito não gasta o aviso (se inscrever depois, ainda recebe).
- **Repetição:** um aviso por ocorrência; se continuar fora do ar, lembra a cada **6 h**.
- **Mesmo caminho dos outros avisos:** o `pg_cron` do minuto chama `push-appointment-alerts`, que chama
  `push_claim_whatsapp_alerts()`. O estado fica em `push_whatsapp_alert_state` (uma linha por empresa com problema aberto).
  Um erro aqui não derruba os outros avisos; `"whatsapp":{"missing":true}` nos logs = a 0058 ainda não foi aplicada.
- **Desligar para uma pessoa:** `update push_prefs set whatsapp_alert = false where member_id = '<id do membro>';`
  (o membro precisa ter linha em `push_prefs`; ainda não há botão na tela). Geral: tire a chamada ou desative os avisos no aparelho.

### Ordem de publicação
1. Aplicar a migration `0058` (e a `0059`, que corrige a `0057`: ver `whatsapp-lease-auditoria-2026-12-02.md`).
2. Publicar de novo a função `push-appointment-alerts` (**sem JWT**, como antes).
3. Conferir que o seu aparelho está inscrito: Configurações → Avisos no celular → **Testar neste aparelho**.

### Como testar
- Banco: `supabase/tests/local/0058_local.sh` (Postgres local, 21 cenários) e `tests/push-whatsapp-alerts.test.cjs`.
- De ponta a ponta, SEM derrubar o WhatsApp de verdade: no SQL Editor, simule uma ocorrência antiga e espere o minuto do cron:
  ```sql
  insert into push_whatsapp_alert_state (company_id, reason, down_since) values ('<id da empresa>', 'stale', now() - interval '10 minutes')
  on conflict (company_id) do nothing;   -- avisa no próximo minuto SE a sessão estiver realmente inativa; senão a ocorrência é fechada
  ```
  Como a ocorrência só vale se a sessão está mesmo com problema, o jeito mais fiel é parar o worker na Discloud por ~6 min.
