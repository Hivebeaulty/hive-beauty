# feat(push): aviso no celular quando o WhatsApp está desconectado ou inativo (+ correção da 0057)

- **0058**: `push_claim_whatsapp_alerts()` + tabela `push_whatsapp_alert_state`. Avisa dono/admin com aparelho inscrito:
  inativo (sem sinal do worker, após 5 min), erro e aparelho removido (na hora); repete a cada 6 h; avisa quando reconecta.
  Não avisa em desconexão feita pelo app, empresa que nunca conectou, empresa inativa.
- **Edge Function** `push-appointment-alerts`: nova etapa 1c (erro aqui não derruba os outros avisos; 0058 ausente = ignora).
- **0059**: corrige a 0057 — `session_ready`/`wa_get_status` não podem bloquear a fila quando a posse foi LIBERADA num reinício limpo do worker.
- Testes: `supabase/tests/local/0058_local.sh` (21 cenários, Postgres real), `tests/push-whatsapp-alerts.test.cjs`; integração do worker
  ajustada (I5/I7) e `whatsapp-quedas.test.cjs` sem travar a versão do worker.

**Ordem:** aplicar 0058 e 0059 → publicar a função `push-appointment-alerts` (sem JWT). Resultado local: `npm test` raiz 338/338,
worker 105/105, integração do worker 36/36, 0058_local 21/21.
