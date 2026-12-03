// Posse (lease) de uma sessão por este processo, do lado do worker.
//
// Regra: o worker só opera o socket e só grava credenciais enquanto PUDER PROVAR a posse.
// O banco é a autoridade (acquire_lease/assert_lease, relógio do banco). Aqui guardamos a
// prova local: instante (relógio MONOTÔNICO do Node, imune a ajuste de horário) em que a
// última renovação foi pedida. Como o banco calcula "agora + TTL" DEPOIS de recebermos o
// pedido, contar a partir do INÍCIO do pedido é sempre conservador, e nunca comparamos o
// relógio do Node com o do banco.
import { performance } from 'node:perf_hooks'

export class LeaseLostError extends Error {
  constructor(reason = 'lease_lost') {
    super(`Posse da sessão perdida (${reason})`)
    this.name = 'LeaseLostError'
    this.code = 'AUW10'
    this.reason = reason
  }
}

// AUW10 = o banco recusou porque este worker não detém a sessão.
export const isLeaseError = (e) => e instanceof LeaseLostError || e?.code === 'AUW10'

// Nenhuma espera pode ser infinita: um await pendurado numa conexão morta travou o
// manager inteiro (as renovações junto). A operação original NÃO é cancelada (o pg não
// permite), mas quem espera segue em frente.
export function withTimeout(promise, ms, what = 'operação') {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`tempo esgotado: ${what} (${ms} ms)`), { code: 'WTIMEOUT' })), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export class LeaseGuard {
  // safety: fração do TTL em que ainda confiamos na última renovação (0.7 de 60 s = 42 s).
  constructor({ companyId, ttlMs, safety = 0.7, clock = () => performance.now(), onLost = () => {} }) {
    this.companyId = companyId
    this.ttlMs = ttlMs
    this.safety = safety
    this.clock = clock
    this.onLost = onLost
    this.confirmedAt = null      // início do último pedido de renovação aceito pelo banco
    this.fenced = false
    this.reason = null
  }

  // startedAt: leia clock() ANTES de chamar o banco e passe aqui quando ele confirmar.
  confirm(startedAt = this.clock()) {
    if (this.fenced) return
    if (this.confirmedAt === null || startedAt > this.confirmedAt) this.confirmedAt = startedAt
  }

  get valid() {
    return !this.fenced && this.confirmedAt !== null && this.clock() - this.confirmedAt < this.ttlMs * this.safety
  }

  get msSinceConfirm() { return this.confirmedAt === null ? Infinity : this.clock() - this.confirmedAt }

  // Cerca definitiva (uma vez só): a partir daqui nada deste objeto passa. Uma posse nova
  // exige um guard novo (nova geração).
  fence(reason = 'lease_lost') {
    if (this.fenced) return false
    this.fenced = true
    this.reason = reason
    try { this.onLost(reason) } catch { /* o aviso nunca pode impedir a cerca */ }
    return true
  }

  assertValid() {
    if (this.fenced) throw new LeaseLostError(this.reason)
    if (!this.valid) {
      this.fence('lease_unconfirmed')
      throw new LeaseLostError('lease_unconfirmed')
    }
  }
}

// Guard que nunca expira (uso em testes antigos/provedor falso sem manager).
export const ALWAYS_VALID = Object.freeze({
  valid: true, fenced: false, confirm() {}, fence() { return false }, assertValid() {},
})
