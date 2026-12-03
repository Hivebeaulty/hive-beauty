// Gerente das sessões deste worker. Três laços INDEPENDENTES:
//   1. guardião da posse (a cada leaseRenewMs): batimento do worker e renovação da posse de TODAS as
//      sessões, em paralelo e cada uma com timeout. É o único que confirma a posse (guard.confirm);
//   2. vigia (a cada leaseWatchdogMs): se a posse de uma sessão não foi confirmada dentro de
//      TTL x leaseSafety, cerca a sessão NA HORA (socket fechado, gravações bloqueadas);
//   3. volta (tick): assume sessões livres e processa a fila (conectar, desconectar, enviar).
//      Tem timeout: uma volta travada não trava mais o laço (foi o que deixou as posses expirarem
//      em 02/12/2026 com o socket ainda gravando).
// Regras: um único dono por empresa (aquisição atômica no banco); sem posse comprovada não há
// socket nem gravação; uma empresa cercada só volta a rodar depois de readquirir a posse de forma
// legítima e com o socket antigo totalmente encerrado.
import { LeaseGuard, withTimeout } from './lease.js'
import { CompanySession, NonRetryableError } from './session.js'
import { redactDigits } from './logger.js'

const RUNNABLE = new Set(['connect_requested', 'qr_pending', 'connecting', 'connected'])

export class SessionManager {
  constructor({ db, config, logger, createSession, version = '0.1.0', clock }) {
    this.db = db
    this.config = config
    this.log = logger
    this.createSession = createSession     // (companyId, onStopped, guard) => CompanySession
    this.version = version
    this.clock = clock                     // relógio monotônico (injetável nos testes)
    this.sessions = new Map()              // companyId -> { session, guard, stopping }
    this.running = false
    this.timers = { loop: null, lease: null, watchdog: null }
    this.ticking = null
    this.renewing = null
    this.consecutiveDbErrors = 0
    this.leaseRenewErrors = 0
  }

  get #leaseOpMs() { return this.config.leaseOpTimeoutMs ?? 8000 }

  start() {
    this.running = true
    const loop = async () => {
      if (!this.running) return
      const t = this.tick()
      this.ticking = withTimeout(t, this.config.tickTimeoutMs ?? 30000, 'volta do manager')
        .catch((e) => this.log.error({ err: e.message }, 'falha na volta'))
      await this.ticking
      this.ticking = null
      if (this.running) { this.timers.loop = setTimeout(loop, this.config.tickMs); this.timers.loop.unref?.() }
    }
    const keeper = async () => {
      if (!this.running) return
      this.renewing = this.renewLeases().catch((e) => this.log.error({ err: e.message }, 'falha no guardião da posse'))
      await this.renewing
      this.renewing = null
      if (this.running) { this.timers.lease = setTimeout(keeper, this.config.leaseRenewMs ?? 10000); this.timers.lease.unref?.() }
    }
    this.timers.watchdog = setInterval(() => this.watchdog(), this.config.leaseWatchdogMs ?? 1000)
    this.timers.watchdog.unref?.()
    keeper()
    loop()
  }

  // Heartbeat + renovação da posse de todas as sessões, em paralelo e com timeout individual.
  async renewLeases() {
    await withTimeout(this.db.heartbeat(this.version), this.#leaseOpMs, 'batimento').catch((e) => {
      this.log.warn({ err: e.message, code: e.code }, 'batimento falhou')
    })
    const entries = [...this.sessions.entries()].filter(([, e]) => !e.stopping)
    await Promise.allSettled(entries.map(async ([companyId, entry]) => {
      const startedAt = entry.guard.clock()          // o prazo conta do INÍCIO do pedido (conservador)
      let ok
      try {
        ok = await withTimeout(this.db.acquireLease(companyId, this.config.leaseTtlSec), this.#leaseOpMs, 'renovar posse')
      } catch (e) {
        this.leaseRenewErrors++
        this.log.warn({ company: companyId, err: e.message, code: e.code, sinceConfirmMs: Math.round(entry.guard.msSinceConfirm) }, 'renovação da posse falhou (o vigia cercará a sessão se passar do prazo)')
        return
      }
      if (ok) { entry.guard.confirm(startedAt); this.leaseRenewErrors = 0 }
      else this.fence(companyId, 'lease_lost')       // outro dono: para na hora
    }))
  }

  watchdog() {
    for (const [companyId, entry] of this.sessions) {
      if (entry.stopping) continue
      if (!entry.guard.valid) this.fence(companyId, entry.guard.fenced ? (entry.guard.reason ?? 'lease_lost') : 'lease_unconfirmed')
    }
  }

  // Interrompe imediatamente tudo o que é desta empresa. A entrada PERMANECE no mapa até o socket
  // antigo estar encerrado, para ninguém abrir um segundo socket por cima dele.
  fence(companyId, reason) {
    const entry = this.sessions.get(companyId)
    if (!entry || entry.stopping) return
    this.log.warn({ company: companyId, reason }, 'posse não comprovada: cercando a sessão')
    entry.guard.fence(reason)
    entry.session?.fence?.(reason)
    entry.stopping = (async () => {
      try {
        if (entry.session) {
          await withTimeout(entry.session.stop({ reason, release: false }), this.config.shutdownTimeoutMs ?? 10000, 'encerrar sessão cercada')
        }
      } catch (e) { this.log.warn({ company: companyId, err: e.message }, 'encerramento da sessão cercada não concluiu') }
      if (this.sessions.get(companyId) === entry) this.sessions.delete(companyId)
    })()
  }

  async tick() {
    try {
      await this.#adoptSessions()
      await this.#processOutbox()
      if (this.consecutiveDbErrors > 0) this.log.info({ after: this.consecutiveDbErrors }, 'banco voltou')
      this.consecutiveDbErrors = 0
    } catch (e) {
      this.consecutiveDbErrors += 1
      this.log.error({ err: e.message, code: e.code, n: this.consecutiveDbErrors }, 'banco indisponível nesta volta')
    }
  }

  #newEntry(companyId) {
    const entry = { session: null, guard: null, stopping: null }
    entry.guard = new LeaseGuard({
      companyId, ttlMs: this.config.leaseTtlSec * 1000, safety: this.config.leaseSafety ?? 0.7,
      ...(this.clock ? { clock: this.clock } : {}),
      onLost: (reason) => queueMicrotask(() => this.fence(companyId, reason)),   // AUW10 vindo do banco também cerca
    })
    return entry
  }

  async #adoptSessions() {
    const rows = await this.db.sessionsToRun()
    for (const row of rows) {
      if (this.sessions.has(row.company_id)) continue        // inclui as que ainda estão encerrando
      if (!RUNNABLE.has(row.status) && row.status !== 'disconnect_requested') continue
      if (this.sessions.size >= this.config.maxSessions) { this.log.warn('limite de sessões deste worker atingido'); break }
      // Aquisição ATÔMICA e pelo relógio do BANCO (nenhuma comparação com o relógio do Node).
      const entry = this.#newEntry(row.company_id)
      const startedAt = entry.guard.clock()
      let ok
      try { ok = await withTimeout(this.db.acquireLease(row.company_id, this.config.leaseTtlSec), this.#leaseOpMs, 'adquirir posse') } catch (e) {
        this.log.warn({ company: row.company_id, err: e.message }, 'não conseguiu adquirir a posse agora')
        continue
      }
      if (!ok) continue
      entry.guard.confirm(startedAt)
      this.sessions.set(row.company_id, entry)

      if (row.status === 'disconnect_requested' && !row.has_auth) {
        continue          // nada a deslogar: a fila conclui o pedido de desconexão na volta abaixo
      }
      if ((row.status === 'connected' || row.status === 'connecting') && !row.has_auth) {
        this.sessions.delete(row.company_id)
        await this.db.setState(row.company_id, 'disconnected', { error: 'Credenciais ausentes: conecte de novo' })
        await this.db.releaseLease(row.company_id)
        continue
      }
      this.#startSession(row.company_id, entry)
    }
  }

  #startSession(companyId, entry = this.sessions.get(companyId) ?? this.#newEntry(companyId)) {
    const session = this.createSession(companyId, (id) => {
      const cur = this.sessions.get(id)
      if (cur?.session === session && !cur.stopping) this.sessions.delete(id)
    }, entry.guard)
    entry.session = session
    session.start().catch((e) => this.log.error({ company: companyId, err: e.message }, 'falha ao iniciar a sessão'))
    return session
  }

  async #processOutbox() {
    const kinds = this.config.messagingEnabled ? null : ['connect', 'disconnect']
    const items = await this.db.claimOutbox(this.config.outboxBatch, this.config.outboxLockSec, kinds)
    await Promise.all(items.map((it) => this.#handle(it)))
  }

  async #handle(item) {
    const entry = this.sessions.get(item.company_id)
    try {
      if (item.kind === 'connect') {
        if (entry?.stopping) throw new Error('sessão encerrando: tente de novo')
        if (!entry) throw new Error('posse da sessão indisponível agora: tente de novo')   // nunca abre socket sem posse
        if (!entry.session) this.#startSession(item.company_id)
        await this.db.completeOutbox(item.id)
      } else if (item.kind === 'disconnect') {
        if (entry?.stopping) throw new Error('sessão encerrando: tente de novo')
        if (entry?.session) { this.sessions.delete(item.company_id); await entry.session.logoutAndStop() }
        else {
          await this.db.setState(item.company_id, 'logged_out')
          await this.db.setState(item.company_id, 'disconnected')
          this.sessions.delete(item.company_id)
        }
        await this.db.completeOutbox(item.id)
        await this.db.releaseLease(item.company_id).catch(() => {})
      } else if (item.kind === 'send_text') {
        if (!entry?.session?.isOpen) throw new Error('sessão não conectada')
        const waId = await entry.session.send(item)
        await this.db.completeOutbox(item.id, waId)
      }
    } catch (e) {
      const retryable = !(e instanceof NonRetryableError)
      this.log.warn({ outbox: item.id, kind: item.kind, retryable, err: e.message }, 'pedido não concluído')
      try { await this.db.failOutbox(item.id, redactDigits(e.message), retryable) } catch (e2) { this.log.error({ err: e2.message }, 'falha ao registrar erro do pedido') }
    }
  }

  // Estado de cada sessão, para diagnóstico (log periódico / testes).
  snapshot() {
    return [...this.sessions.entries()].map(([companyId, e]) => ({
      companyId, stopping: Boolean(e.stopping), leaseValid: e.guard.valid, msSinceConfirm: Math.round(e.guard.msSinceConfirm),
      ...(e.session?.health ?? {}),
    }))
  }

  // Encerramento limpo: para os laços, encerra sessões SEM logout e libera as posses.
  async shutdown() {
    this.running = false
    for (const t of [this.timers.loop, this.timers.lease]) clearTimeout(t)
    clearInterval(this.timers.watchdog)
    const bound = (p) => withTimeout(Promise.resolve(p), this.config.shutdownTimeoutMs ?? 10000, 'encerramento').catch(() => {})
    if (this.ticking) await bound(this.ticking)
    if (this.renewing) await bound(this.renewing)
    const all = [...this.sessions.entries()]
    this.sessions.clear()
    await Promise.all(all.map(async ([companyId, e]) => {
      if (e.stopping) return bound(e.stopping)
      if (e.session) await bound(e.session.stop({ reason: 'shutdown' }))
      else await this.db.releaseLease(companyId).catch(() => {})
    }))
  }
}

export function makeSessionFactory({ db, provider, authFactory, logger, config, versionResolver = null }) {
  return (companyId, onStopped, guard) => new CompanySession({ companyId, db, provider, authFactory, logger, config, onStopped, versionResolver, guard })
}
