// "Postgres" falso e compartilhado para os testes de posse. Imita as regras reais:
//  - relógio PRÓPRIO do banco (dbNow), separado do relógio do Node;
//  - acquire_lease atômico, com o takeover por reinício do mesmo grupo (migration 0057);
//  - assert_lease: toda leitura/gravação de credencial e todo setState exige dono + posse vigente, senão AUW10;
//  - quedas (down) e travas (hang) simuladas.
export class FakeClock {
  constructor() { this.t = 0 }
  now = () => this.t
  advance(ms) { this.t += ms }
}

const auw10 = () => Object.assign(new Error('AUW10 — Este worker não detém a sessão desta empresa.'), { code: 'AUW10' })
const never = () => new Promise(() => {})

export class LeaseDatabase {
  constructor() {
    this.dbNow = 1_000_000   // ms do relógio do BANCO
    this.sessions = new Map()
    this.auth = new Map()
    this.down = false
    this.failAuthWrite = false   // só a gravação de credenciais falha (timeout), o resto do banco responde
    this.hang = new Set()    // nomes de operação travadas (ex.: 'sessionsToRun', 'acquire:<company>')
    this.log = []            // tudo o que chegou ao banco
  }
  advance(ms) { this.dbNow += ms }
  addSession(companyId, status = 'connect_requested') {
    this.sessions.set(companyId, { status, lease_owner: null, lease_until: null, lease_epoch: 0, states: [] })
  }
  client(workerId) { return new LeaseClient(this, workerId) }
  owner(companyId) { return this.sessions.get(companyId)?.lease_owner ?? null }
  authCount(companyId) { return [...this.auth.keys()].filter((k) => k.startsWith(`${companyId}|`)).length }
}

class LeaseClient {
  constructor(db, workerId) { this.d = db; this.workerId = workerId; this.renewCount = 0 }
  async #gate(name) {
    this.d.log.push({ worker: this.workerId, op: name })
    if (this.d.down) throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' })
    if (this.d.hang.has(name.split(':')[0]) || this.d.hang.has(name)) await never()
  }
  #assert(companyId) {
    const s = this.d.sessions.get(companyId)
    if (!s || s.lease_owner !== this.workerId || !(s.lease_until > this.d.dbNow)) throw auw10()
    return s
  }
  async heartbeat() { await this.#gate('heartbeat') }
  async acquireLease(companyId, ttlSec) {
    await this.#gate(`acquire:${companyId}`)
    const s = this.d.sessions.get(companyId); if (!s) return false
    const g = (w) => String(w).split('~')[0]
    const supersedes = this.workerId.includes('~') && s.lease_owner?.includes('~') && g(s.lease_owner) === g(this.workerId) && s.lease_owner < this.workerId
    if (!(s.lease_owner == null || s.lease_owner === this.workerId || s.lease_until == null || s.lease_until <= this.d.dbNow || supersedes)) return false
    if (s.lease_owner !== this.workerId) s.lease_epoch++
    s.lease_owner = this.workerId
    s.lease_until = this.d.dbNow + ttlSec * 1000
    this.renewCount++
    return true
  }
  async releaseLease(companyId) {
    await this.#gate('release')
    const s = this.d.sessions.get(companyId)
    if (s?.lease_owner === this.workerId) { s.lease_owner = null; s.lease_until = null }
  }
  async sessionsToRun() {
    await this.#gate('sessionsToRun')
    return [...this.d.sessions].map(([company_id, s]) => ({
      company_id, status: s.status, lease_owner: s.lease_owner, lease_until: s.lease_until, has_auth: this.d.authCount(company_id) > 0,
    }))
  }
  async claimOutbox() { await this.#gate('claimOutbox'); return [] }
  async completeOutbox() {}
  async failOutbox() {}
  async setState(companyId, status, extra = {}) {
    await this.#gate('setState'); const s = this.#assert(companyId); s.states.push(status); s.status = status; s.extra = extra
  }
  async putQr(companyId) { await this.#gate('putQr'); this.#assert(companyId) }
  async recordConnectionEvent(companyId, event, code, kind) { await this.#gate('event'); this.#assert(companyId); this.d.sessions.get(companyId).events = [...(this.d.sessions.get(companyId).events ?? []), [event, code, kind]] }
  async recordInbound(companyId, m) { await this.#gate('inbound'); this.#assert(companyId); (this.d.inbound ??= []).push(m); return { inserted: true } }
  async recordMessageStatus(companyId) { await this.#gate('status'); this.#assert(companyId); return true }
  async authRead(companyId, category, keyIds) {
    await this.#gate('authRead'); this.#assert(companyId)
    return keyIds.filter((k) => this.d.auth.has(`${companyId}|${category}|${k}`)).map((k) => ({ key_id: k, ...this.d.auth.get(`${companyId}|${category}|${k}`) }))
  }
  async authWrite(companyId, items) {
    await this.#gate('authWrite'); this.#assert(companyId)
    if (this.d.failAuthWrite) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
    for (const it of items) {
      const k = `${companyId}|${it.category}|${it.key_id}`
      if (it.data == null) this.d.auth.delete(k)
      else this.d.auth.set(k, { data: Buffer.from(it.data, 'base64'), key_version: it.key_version ?? 1 })
    }
    return items.length
  }
}
