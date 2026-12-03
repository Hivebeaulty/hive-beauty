// Configuração vinda do ambiente (Discloud: arquivo .env enviado junto, nunca no Git).
// Falha cedo e com mensagem clara. Proteções:
//  - provedor falso (testes) só com NODE_ENV=test;
//  - banco SEM SSL verificado só com NODE_ENV=test;
//  - mensagens (receber/enviar) DESLIGADAS por padrão; só se ligam JUNTAS
//    (nunca enviar sem estar ouvindo SAIR/PARAR/STOP).
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import { parseWaVersion } from './wa-version.js'

export function loadEnvFile(path = '.env') {
  if (existsSync(path) && typeof process.loadEnvFile === 'function') process.loadEnvFile(path)
}

const int = (env, name, def, min, max) => {
  const raw = env[name]
  const n = raw === undefined || raw === '' ? def : Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} inválido: use um inteiro entre ${min} e ${max}.`)
  return n
}

function waVersionFromEnv(env) {
  if (!env.WA_VERSION) return null
  const v = parseWaVersion(env.WA_VERSION)
  if (!v) throw new Error('WA_VERSION inválido: use o formato 2.3000.1056491763 (ou deixe vazio).')
  return v
}

export function readConfig(env = process.env) {
  for (const k of ['DATABASE_URL', 'WA_MASTER_KEY']) {
    if (!env[k]) throw new Error(`${k} é obrigatório.`)
  }
  const isTest = env.NODE_ENV === 'test'
  const provider = env.WA_PROVIDER || 'baileys'
  if (!['baileys', 'fake'].includes(provider)) throw new Error('WA_PROVIDER deve ser "baileys".')
  if (provider === 'fake' && !isTest) throw new Error('O provedor falso só pode ser usado com NODE_ENV=test.')

  const dbSsl = env.DB_SSL || 'verify'
  if (!['verify', 'off'].includes(dbSsl)) throw new Error('DB_SSL deve ser "verify".')
  if (dbSsl === 'off' && !isTest) throw new Error('Banco sem SSL só é permitido com NODE_ENV=test.')
  if (dbSsl === 'verify' && !env.DB_SSL_CA_FILE) {
    throw new Error('DB_SSL_CA_FILE é obrigatório (certificado do banco para verificar o SSL).')
  }

  const leaseSafety = Number(env.LEASE_SAFETY || 0.7)
  if (!(leaseSafety > 0.2 && leaseSafety < 0.95)) throw new Error('LEASE_SAFETY inválido: use um número entre 0.2 e 0.95.')
  return {
    databaseUrl: env.DATABASE_URL,
    masterKeyB64: env.WA_MASTER_KEY,
    keyVersion: int(env, 'WA_KEY_VERSION', 1, 1, 100),
    // Identidade por EXECUÇÃO: "<grupo>~<instante de boot, 13 dígitos>-<aleatório>". O grupo (WORKER_ID)
    // é fixo; o sufixo muda a cada processo. Assim um processo antigo/duplicado NUNCA compartilha a posse
    // com o novo (antes, dois processos com o mesmo WORKER_ID passavam juntos no assert_lease).
    workerGroup: env.WORKER_ID || hostname(),
    workerId: `${env.WORKER_ID || hostname()}~${String(Date.now()).padStart(13, '0')}-${randomBytes(2).toString('hex')}`,
    provider,
    dbSsl,
    dbSslCaFile: env.DB_SSL_CA_FILE || null,
    dbPoolMax: int(env, 'DB_POOL_MAX', 3, 1, 10),
    tickMs: int(env, 'TICK_MS', 3000, 100, 60000),
    // O tick (fila, adoção) nunca pode travar o laço: acima disto ele é abandonado e o laço segue.
    tickTimeoutMs: int(env, 'TICK_TIMEOUT_MS', 30000, 1000, 300000),
    // Renovação de posse: timer PRÓPRIO, independente do tick. Padrão TTL/6.
    leaseRenewMs: int(env, 'LEASE_RENEW_MS', 10000, 100, 60000),
    leaseOpTimeoutMs: int(env, 'LEASE_OP_TIMEOUT_MS', 8000, 500, 60000),
    // Fração do TTL em que ainda confiamos na última renovação; depois disso a sessão é cercada.
    leaseSafety: Number(env.LEASE_SAFETY || 0.7),
    leaseWatchdogMs: int(env, 'LEASE_WATCHDOG_MS', 1000, 50, 10000),
    // Timeout do lado do cliente: sem ele uma conexão morta pendura a consulta para sempre.
    dbQueryTimeoutMs: int(env, 'DB_QUERY_TIMEOUT_MS', 15000, 1000, 120000),
    // Gravação de credenciais: tentativas e espera entre elas
    persistAttempts: int(env, 'PERSIST_ATTEMPTS', 6, 1, 20),
    persistBaseMs: int(env, 'PERSIST_BASE_MS', 250, 10, 10000),
    leaseTtlSec: int(env, 'LEASE_TTL_SECONDS', 60, 10, 300),
    shutdownTimeoutMs: int(env, 'SHUTDOWN_TIMEOUT_MS', 10000, 1000, 60000),
    // encerramento seguro: silêncio exigido da biblioteca e espera máxima por sessão
    shutdownQuietMs: int(env, 'SHUTDOWN_QUIET_MS', 500, 0, 5000),
    shutdownDrainMs: int(env, 'SHUTDOWN_DRAIN_MS', 3000, 0, 8000),
    maxQrCycles: int(env, 'MAX_QR_CYCLES', 5, 1, 20),
    maxSessions: int(env, 'MAX_SESSIONS', 50, 1, 500),
    outboxBatch: int(env, 'OUTBOX_BATCH', 10, 1, 100),
    outboxLockSec: int(env, 'OUTBOX_LOCK_SECONDS', 60, 10, 600),
    reconnectBaseMs: int(env, 'RECONNECT_BASE_MS', 2000, 10, 60000),
    reconnectMaxMs: int(env, 'RECONNECT_MAX_MS', 60000, 100, 600000),
    // Quedas 500/411 seguidas (sem conectar no meio) toleradas antes de parar em "erro". As credenciais
    // NUNCA são apagadas por esses códigos; só o 401 (aparelho removido) apaga.
    badSessionMaxRetries: int(env, 'BAD_SESSION_MAX_RETRIES', 10, 1, 50),
    // Quedas 405 (o WhatsApp recusou a versão) seguidas, com a versão renovada a cada uma, antes de parar em "erro".
    outdatedMaxRetries: int(env, 'OUTDATED_MAX_RETRIES', 6, 1, 50),
    // Opcional: fixa a versão do WhatsApp Web (ex.: 2.3000.1056491763). Vazio = o worker consulta a versão atual.
    waVersion: waVersionFromEnv(env),
    sendIntervalMs: int(env, 'SEND_INTERVAL_MS', 3000, 0, 60000),
    // Receber e enviar andam juntos. Ligar só com autorização (roteiro de implantação W5).
    messagingEnabled: env.WA_MESSAGING_ENABLED === 'true',
    // Grupos, listas de transmissão, status e canais ficam fora (o worker não usa). Padrão: ligado.
    ignoreGroups: env.WA_IGNORE_GROUPS !== 'false',
    // Status (status@broadcast): por padrão o Baileys os recebe pelo caminho NORMAL (ACK comum) e o worker
    // descarta o conteúdo. Com WA_IGNORE_STATUS=true volta ao filtro antigo, que o Baileys responde com NACK 500.
    ignoreStatus: env.WA_IGNORE_STATUS === 'true',
    logLevel: env.LOG_LEVEL || 'info',
  }
}
