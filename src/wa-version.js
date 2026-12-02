// Versão do WhatsApp Web que o worker informa ao WhatsApp ao conectar.
//
// Por quê: o Baileys leva uma versão FIXA dentro do pacote. O WhatsApp passa a recusar versões antigas
// (a conexão fecha com o código 405 antes mesmo de mostrar o QR), e aí nenhuma empresa conecta nem
// reconecta, até a biblioteca ser atualizada. Por isso o worker pergunta, ao conectar, qual é a
// versão atual, com estas fontes, nesta ordem:
//   1. WA_VERSION (variável de ambiente), se a operação quiser fixar uma versão;
//   2. o próprio WhatsApp Web (a fonte de verdade);
//   3. o arquivo de versão do repositório do Baileys (a maior entre ele e a reserva abaixo);
//   4. a reserva embutida aqui, que só serve se as consultas acima falharem.
// Nenhuma consulta pode derrubar a conexão: qualquer falha cai para a próxima fonte, e o resultado
// bom é guardado por um tempo (TTL) para não consultar a cada reconexão.
//
// Última reserva conhecida: arquivo de versão do Baileys em 01/12/2026. Atualize junto com o Baileys.
export const FALLBACK_WA_VERSION = Object.freeze([2, 3000, 1056491763])

// [2, 3000, revisão]: a revisão é um número grande (hoje ~1,05 bilhão). Faixa larga de propósito.
export function isValidWaVersion(v) {
  return Array.isArray(v) && v.length === 3 && v.every((n) => Number.isInteger(n))
    && v[0] === 2 && v[1] === 3000 && v[2] >= 1_000_000_000 && v[2] <= 2_000_000_000
}

// "2.3000.1056491763" ou "2,3000,1056491763" -> [2, 3000, 1056491763]; inválido -> null
export function parseWaVersion(text) {
  if (typeof text !== 'string') return null
  const parts = text.trim().split(/[.,\s]+/).map(Number)
  return isValidWaVersion(parts) ? parts : null
}

export const versionText = (v) => v.join('.')
const newer = (a, b) => (a[2] >= b[2] ? a : b)

const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`sem resposta em ${ms} ms`)), ms)
  promise.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
})

export class WaVersionResolver {
  // sources: { waWeb?: (opts) => Promise<{version, isLatest, error?}>, baileys?: (opts) => Promise<{...}> }
  constructor({ sources = {}, fallback = FALLBACK_WA_VERSION, override = null, ttlMs = 30 * 60_000, timeoutMs = 8000,
    minForceGapMs = 30_000, now = Date.now, log = null } = {}) {
    this.sources = sources
    this.fallback = [...fallback]
    this.override = override
    this.ttlMs = ttlMs
    this.timeoutMs = timeoutMs
    this.minForceGapMs = minForceGapMs
    this.now = now
    this.log = log
    this.cached = null          // { version, source, at }
    this.lastAttemptAt = -Infinity
    this.inflight = null
  }

  // Nunca lança. force=true (a conexão foi recusada por versão): consulta de novo, no máximo a cada minForceGapMs.
  async get({ force = false } = {}) {
    if (this.override) return { version: this.override, source: 'env' }
    const t = this.now()
    if (this.cached && !force && t - this.cached.at < this.ttlMs) return this.cached
    if (this.inflight) return this.inflight
    // 405 repetido não pode martelar o servidor do WhatsApp: renovação forçada no máximo a cada minForceGapMs
    if (force && this.cached && t - this.lastAttemptAt < this.minForceGapMs) return this.cached
    // sem nada guardado e a última consulta falhou há menos de 1 minuto: usa a reserva e tenta de novo depois
    if (!this.cached && t - this.lastAttemptAt < 60_000) return { version: this.fallback, source: 'reserva' }
    this.inflight = this.#fetch().finally(() => { this.inflight = null })
    return this.inflight
  }

  async #fetch() {
    this.lastAttemptAt = this.now()
    const ask = async (name) => {
      const fn = this.sources[name]
      if (!fn) return null
      try {
        const r = await withTimeout(fn({ signal: AbortSignal.timeout(this.timeoutMs) }), this.timeoutMs + 500)
        if (r && !r.error && isValidWaVersion(r.version)) return r.version
        this.log?.warn?.({ source: name, err: r?.error?.message ?? 'versão inválida' }, 'versão do WhatsApp: fonte sem resposta útil')
      } catch (e) {
        this.log?.warn?.({ source: name, err: e.message }, 'versão do WhatsApp: fonte indisponível')
      }
      return null
    }
    let version = await ask('waWeb'), source = 'whatsapp-web'
    if (!version) {
      const b = await ask('baileys')
      version = b ? newer(b, this.fallback) : null
      source = b ? 'baileys' : source
    }
    if (version) {
      this.cached = { version, source, at: this.now() }
      return this.cached
    }
    // nenhuma fonte respondeu: mantém a última versão boa; sem ela, usa a reserva (sem guardar, para tentar de novo logo)
    if (this.cached) return this.cached
    return { version: this.fallback, source: 'reserva' }
  }
}
