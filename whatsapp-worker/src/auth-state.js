// Credenciais do Baileys guardadas no banco, CIFRADAS por empresa.
// Mesma interface de useMultiFileAuthState (state.creds, state.keys.get/set, saveCreds),
// mas sem disco: um reinício ou redeploy reconecta sem pedir QR.
//
// Garantias (auditoria de 02/12/2026):
//  - nenhuma leitura/gravação sem posse: o guard é consultado ANTES de cada ida ao banco;
//  - posse perdida (AUW10) cerca a sessão na hora e NUNCA é repetida;
//  - falha temporária do banco: a gravação é repetida com espera crescente; o que ainda
//    não foi gravado fica num buffer em memória (nada é descartado em silêncio) e as
//    leituras enxergam o buffer, para nunca ler uma versão velha do banco;
//  - esgotadas as tentativas, a sessão é avisada (onPersistenceFailure) e deixa de ser
//    considerada operacional.
import { aadFor, companyKey, decrypt, encrypt } from './crypto.js'
import { ALWAYS_VALID, LeaseLostError, isLeaseError } from './lease.js'

// Erros que repetir não resolve (dado inválido, regra violada, função inexistente).
const PERMANENT_CLASSES = new Set(['22', '23', '42'])
export const isPermanentDbError = (e) => typeof e?.code === 'string' && PERMANENT_CLASSES.has(e.code.slice(0, 2))

export class PersistenceError extends Error {
  constructor(message, { cause, permanent = false, pending = 0 } = {}) {
    super(message)
    this.name = 'PersistenceError'
    this.cause = cause
    this.permanent = permanent
    this.pending = pending
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))   // sem unref: a nova tentativa mantém o processo vivo

export async function useDbAuthState({
  db, companyId, masterKey, keyVersion = 1, baileys,
  guard = ALWAYS_VALID,
  onPersistenceFailure = () => {},
  retry = {},
}) {
  const { attempts = 6, baseMs = 250, maxMs = 4000 } = retry
  const { initAuthCreds, BufferJSON, proto } = baileys
  const keys = new Map()
  const keyFor = (v) => {
    if (!keys.has(v)) keys.set(v, companyKey(masterKey, companyId, v))
    return keys.get(v)
  }

  const pack = (category, keyId, value) => encrypt(
    keyFor(keyVersion), Buffer.from(JSON.stringify(value, BufferJSON.replacer), 'utf8'), aadFor(companyId, category, keyId))
  const unpack = (category, keyId, row) => JSON.parse(
    decrypt(keyFor(row.key_version), row.data, aadFor(companyId, category, keyId)).toString('utf8'), BufferJSON.reviver)

  // Qualquer erro de posse cerca a sessão e sobe como LeaseLostError.
  const asLeaseLoss = (e) => {
    if (!isLeaseError(e)) return e
    guard.fence('lease_lost')
    return e instanceof LeaseLostError ? e : new LeaseLostError('lease_lost')
  }

  // gravações em ordem (creds e chaves nunca se atropelam)
  let chain = Promise.resolve()
  const serial = (fn) => {
    const p = chain.then(fn)
    chain = p.catch(() => {})
    return p
  }

  // Buffer de gravações ainda não confirmadas pelo banco: chave -> { item, value }.
  const dirty = new Map()
  const dk = (category, keyId) => `${category}\u0000${keyId}`
  let persistFailed = null
  let pending = 0
  let lastActivity = 0
  const touch = () => { lastActivity = Date.now() }

  const flushDirty = async () => {
    for (let attempt = 1; dirty.size > 0; attempt++) {
      guard.assertValid()                         // sem posse comprovada, nem tenta
      const snapshot = [...dirty.entries()]
      try {
        await db.authWrite(companyId, snapshot.map(([, e]) => e.item))
      } catch (raw) {
        const e = asLeaseLoss(raw)
        if (isLeaseError(e)) throw e
        const permanent = isPermanentDbError(e)
        if (permanent || attempt >= attempts) {
          persistFailed = new PersistenceError(
            `falha ao gravar credenciais (${permanent ? 'erro permanente' : `${attempt} tentativas`}): ${e.message}`,
            { cause: e, permanent, pending: dirty.size })
          try { onPersistenceFailure(persistFailed) } catch { /* aviso nunca derruba a gravação */ }
          throw persistFailed
        }
        await sleepMs(Math.min(baseMs * 2 ** (attempt - 1), maxMs))
        continue
      }
      // só tira do buffer o que não foi regravado por cima enquanto esperávamos
      for (const [k, e] of snapshot) if (dirty.get(k) === e) dirty.delete(k)
      persistFailed = null
    }
  }

  const write = (entries) => {
    pending++; touch()
    for (const e of entries) dirty.set(dk(e.item.category, e.item.key_id), e)
    return serial(flushDirty).finally(() => { pending--; touch() })
  }
  const entry = (category, keyId, value) => ({
    value,
    item: {
      category, key_id: keyId, key_version: keyVersion,
      data: value == null ? null : pack(category, keyId, value).toString('base64'),
    },
  })

  guard.assertValid()
  let credRows
  try { credRows = await db.authRead(companyId, 'creds', ['creds']) } catch (e) { throw asLeaseLoss(e) }
  const hadCreds = credRows.length > 0
  const creds = hadCreds ? unpack('creds', 'creds', credRows[0]) : initAuthCreds()

  return {
    hadCreds,
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          touch()
          const out = {}
          if (!ids.length) return out
          guard.assertValid()
          const fromDb = []
          for (const id of ids) {
            const d = dirty.get(dk(type, id))
            if (!d) { fromDb.push(id); continue }
            if (d.value == null) continue                 // apagada e ainda não confirmada
            out[id] = type === 'app-state-sync-key' ? proto.Message.AppStateSyncKeyData.fromObject(d.value) : d.value
          }
          if (!fromDb.length) return out
          let rows
          try { rows = await db.authRead(companyId, type, fromDb) } catch (e) { throw asLeaseLoss(e) }
          for (const row of rows) {
            let value = unpack(type, row.key_id, row)
            if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value)
            out[row.key_id] = value
          }
          return out
        },
        set: async (data) => {
          const entries = []
          for (const category of Object.keys(data)) {
            for (const keyId of Object.keys(data[category] || {})) entries.push(entry(category, keyId, data[category][keyId]))
          }
          if (entries.length) await write(entries)
        },
      },
    },
    saveCreds: () => write([entry('creds', 'creds', creds)]),
    // Prova de que a persistência funciona AGORA: grava as credenciais e confirma que nada ficou pendente.
    verifyPersistence: async () => {
      await write([entry('creds', 'creds', creds)])
      if (dirty.size > 0) throw new PersistenceError('há gravações pendentes', { pending: dirty.size })
    },
    stats: () => ({ pending: dirty.size, failed: persistFailed?.message ?? null }),
    flush: () => chain,
    // Espera não haver gravação em andamento e nenhuma atividade por quietMs
    // (a biblioteca costuma concluir gravações logo depois de fechar a conexão).
    // Limite: maxMs. Devolve true se silenciou, false se o tempo acabou.
    drain: async ({ quietMs = 500, maxMs = 3000 } = {}) => {
      const started = Date.now()
      const deadline = started + maxMs
      for (;;) {
        await chain
        if (pending === 0 && Date.now() - Math.max(lastActivity, started) >= quietMs) return true
        if (Date.now() >= deadline) return false
        await new Promise((r) => setTimeout(r, Math.min(100, quietMs)))
      }
    },
  }
}
