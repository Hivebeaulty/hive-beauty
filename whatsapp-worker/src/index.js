// Ponto de entrada do worker (Discloud: MAIN=src/index.js).
import { loadEnvFile, readConfig } from './config.js'
import { createLogger, guardConsole } from './logger.js'
import { loadMasterKey } from './crypto.js'
import { createPool, WorkerDb } from './db.js'
import { useDbAuthState } from './auth-state.js'
import { SessionManager, makeSessionFactory } from './manager.js'
import { WaVersionResolver } from './wa-version.js'

const VERSION = '0.5.0'

async function main() {
  guardConsole()   // antes de carregar o Baileys: chaves da libsignal nunca vão para o log
  loadEnvFile()
  const config = readConfig()
  const log = createLogger(config.logLevel)
  const masterKey = loadMasterKey(config.masterKeyB64)
  const provider = config.provider === 'fake'
    ? await import('./provider/fake.js')
    : await import('./provider/baileys.js')

  const pool = createPool(config)
  // pool PRÓPRIO da posse: o tráfego de credenciais do Baileys nunca a deixa esperando por conexão
  const leasePool = createPool(config, { max: 2, name: 'aurea-wa-lease' })
  const db = new WorkerDb(pool, config.workerId, leasePool)
  const authFactory = (companyId, { guard, onPersistenceFailure } = {}) => useDbAuthState({
    db, companyId, masterKey, keyVersion: config.keyVersion, baileys: provider.baileysUtils, guard, onPersistenceFailure,
    retry: { attempts: config.persistAttempts, baseMs: config.persistBaseMs },
  })
  // Versão atual do WhatsApp Web, consultada ao conectar (o provedor falso dos testes não tem fontes e usa a reserva).
  const versionResolver = new WaVersionResolver({ sources: provider.versionSources ?? {}, override: config.waVersion, log })
  const manager = new SessionManager({
    db, config, logger: log, version: VERSION,
    createSession: makeSessionFactory({ db, provider, authFactory, logger: log, config, versionResolver }),
  })

  let closing = false
  const shutdown = async (signal, code = 0) => {
    if (closing) return
    closing = true
    log.info({ signal }, 'encerrando')
    const force = setTimeout(() => { log.error('encerramento demorou demais: saindo à força'); process.exit(code || 1) }, config.shutdownTimeoutMs)
    try { await manager.shutdown() } catch (e) { log.error({ err: e.message }, 'erro no encerramento') }
    await pool.end().catch(() => {})
    await leasePool.end().catch(() => {})
    clearTimeout(force)
    log.info('encerrado')
    process.exit(code)
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('unhandledRejection', (e) => log.error({ err: e?.message }, 'promessa rejeitada sem tratamento'))
  process.on('uncaughtException', (e) => { log.fatal({ err: e?.message }, 'erro fatal'); shutdown('uncaughtException', 1) })

  log.info({ worker: config.workerId, provider: config.provider, version: VERSION, pid: process.pid, ignoreGroups: config.ignoreGroups, ignoreStatus: config.ignoreStatus, leaseTtlSec: config.leaseTtlSec, leaseRenewMs: config.leaseRenewMs }, 'worker iniciado')
  await db.workerStarted(VERSION).catch((e) => log.warn({ err: e.message }, 'não registrou o início do processo (migration 0047 pendente?)'))
  manager.start()
}

main().catch((e) => {
  console.error(JSON.stringify({ level: 'fatal', msg: 'falha ao iniciar', err: e.message }))
  process.exit(1)
})
