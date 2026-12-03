# fix(whatsapp): posse (lease) com cerca, estado operacional real e ACK de status — worker 0.5.0

Corrige a perda de posse de 02/12/2026 (AUW10 em cascata). Relatório completo: `docs/whatsapp-lease-auditoria-2026-12-02.md`.

- Renovação da posse em timer próprio (independente da fila), com timeout, pool próprio e vigia que cerca a sessão se a posse não for comprovada.
- `worker_id` por execução (`<grupo>~<boot>-<rand>`); migration 0057 faz a execução nova do mesmo grupo assumir de imediato e cercar a antiga.
- "Conectado" só com socket aberto + posse + credenciais + gravação de teste confirmada.
- Persistência de credenciais com retry e buffer (nada descartado em silêncio); falha esgotada tira a sessão de operação.
- Status (`status@broadcast`) passa pelo ACK normal; `WA_IGNORE_STATUS=true` reverte.

**Antes do deploy:** cancelar os pedidos `disconnect` pendentes se não forem intencionais (apagam credenciais) — ver seção 4 do relatório.
**Migration 0057:** aditiva, aplicar ANTES do worker novo. **Testes:** `npm test` 105/105; integração (`run-local.sh`) ainda precisa rodar.
