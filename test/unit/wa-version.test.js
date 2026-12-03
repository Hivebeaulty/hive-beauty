// Versão do WhatsApp Web enviada ao conectar (código 405 = versão recusada).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FALLBACK_WA_VERSION, WaVersionResolver, isValidWaVersion, parseWaVersion, versionText } from '../../src/wa-version.js'
import { readConfig } from '../../src/config.js'

const NEW = [2, 3000, 1060000000]
const MID = [2, 3000, 1058000000]
const OLD = [2, 3000, 1043857760]
const ok = (version) => async () => ({ version, isLatest: true })
const fails = (msg = 'sem rede') => async () => { throw new Error(msg) }
const clock = (start = 1_000_000) => { let t = start; const f = () => t; f.advance = (ms) => { t += ms }; return f }

test('versão válida: [2, 3000, revisão grande]; o resto é recusado', () => {
  assert.ok(isValidWaVersion(FALLBACK_WA_VERSION))
  assert.ok(isValidWaVersion(NEW))
  for (const bad of [null, undefined, 'x', [], [2, 3000], [3, 3000, 1056491763], [2, 3000, 5], [2, 3000, '1056491763'], [2, 3000, 9_999_999_999], [2, 3000, 1.5]]) {
    assert.equal(isValidWaVersion(bad), false, JSON.stringify(bad))
  }
})

test('texto da versão: aceita ponto ou vírgula; recusa lixo', () => {
  assert.deepEqual(parseWaVersion('2.3000.1056491763'), [2, 3000, 1056491763])
  assert.deepEqual(parseWaVersion(' 2,3000,1056491763 '), [2, 3000, 1056491763])
  for (const bad of ['', 'abc', '2.3000', '2.3000.12', null, 123]) assert.equal(parseWaVersion(bad), null)
  assert.equal(versionText([2, 3000, 1056491763]), '2.3000.1056491763')
})

test('usa a versão do WhatsApp Web quando ela responde', async () => {
  const r = new WaVersionResolver({ sources: { waWeb: ok(NEW), baileys: ok(MID) } })
  assert.deepEqual(await r.get(), { version: NEW, source: 'whatsapp-web', at: r.cached.at })
})

test('WhatsApp Web fora do ar: cai para o arquivo do Baileys, mas nunca abaixo da reserva', async () => {
  const a = new WaVersionResolver({ sources: { waWeb: fails(), baileys: ok(NEW) } })
  assert.deepEqual((await a.get()).version, NEW)
  assert.equal((await a.get()).source, 'baileys')
  const b = new WaVersionResolver({ sources: { waWeb: fails(), baileys: ok(OLD) } })
  assert.deepEqual((await b.get()).version, [...FALLBACK_WA_VERSION], 'Baileys defasado não rebaixa a reserva')
})

test('nenhuma fonte responde: usa a reserva, sem lançar erro, e tenta de novo depois', async () => {
  const now = clock()
  let calls = 0
  const r = new WaVersionResolver({ sources: { waWeb: async () => { calls++; throw new Error('x') }, baileys: fails() }, now })
  const first = await r.get()
  assert.deepEqual(first.version, [...FALLBACK_WA_VERSION]); assert.equal(first.source, 'reserva')
  await r.get(); assert.equal(calls, 1, 'dentro de 1 minuto não consulta de novo')
  now.advance(61_000)
  await r.get(); assert.equal(calls, 2, 'passado 1 minuto, tenta outra vez')
})

test('resposta inválida ou com erro é ignorada', async () => {
  const r = new WaVersionResolver({ sources: {
    waWeb: async () => ({ version: [2, 3000, 7], isLatest: true }),
    baileys: async () => ({ version: NEW, isLatest: false, error: { message: 'x' } }),
  } })
  assert.deepEqual((await r.get()).version, [...FALLBACK_WA_VERSION])
})

test('fonte que trava é abandonada pelo limite de tempo', async () => {
  const r = new WaVersionResolver({ timeoutMs: 30, sources: { waWeb: () => new Promise(() => {}), baileys: ok(NEW) } })
  const t0 = Date.now()
  assert.deepEqual((await r.get()).version, NEW)
  assert.ok(Date.now() - t0 < 1500)
})

test('guarda o resultado por um tempo (TTL) e depois consulta de novo', async () => {
  const now = clock(); let calls = 0
  const r = new WaVersionResolver({ ttlMs: 10_000, now, sources: { waWeb: async () => { calls++; return { version: NEW, isLatest: true } } } })
  await r.get(); await r.get(); await r.get()
  assert.equal(calls, 1)
  now.advance(11_000)
  await r.get(); assert.equal(calls, 2)
})

test('depois de um 405 (force): consulta de novo, mas no máximo a cada 30 s', async () => {
  const now = clock(); let calls = 0; let v = MID
  const r = new WaVersionResolver({ now, sources: { waWeb: async () => { calls++; return { version: v, isLatest: true } } } })
  assert.deepEqual((await r.get()).version, MID)
  v = NEW; now.advance(5_000)
  assert.deepEqual((await r.get({ force: true })).version, MID, 'muito cedo: mantém a guardada')
  assert.equal(calls, 1)
  now.advance(30_000)
  assert.deepEqual((await r.get({ force: true })).version, NEW, 'passou o intervalo: pega a nova')
  assert.equal(calls, 2)
})

test('consultas simultâneas viram uma só', async () => {
  let calls = 0
  const r = new WaVersionResolver({ sources: { waWeb: async () => { calls++; await new Promise((x) => setTimeout(x, 20)); return { version: NEW, isLatest: true } } } })
  const [a, b, c] = await Promise.all([r.get(), r.get(), r.get()])
  assert.equal(calls, 1)
  assert.deepEqual(a.version, NEW); assert.deepEqual(b.version, NEW); assert.deepEqual(c.version, NEW)
})

test('WA_VERSION fixa a versão e dispensa as consultas', async () => {
  let calls = 0
  const r = new WaVersionResolver({ override: [2, 3000, 1059999999], sources: { waWeb: async () => { calls++; return { version: NEW, isLatest: true } } } })
  assert.deepEqual(await r.get(), { version: [2, 3000, 1059999999], source: 'env' })
  assert.equal(calls, 0)
})

const baseEnv = { DATABASE_URL: 'postgres://x', WA_MASTER_KEY: 'k', NODE_ENV: 'test', DB_SSL: 'off' }
test('config: WA_VERSION válido vira lista; vazio = consultar; inválido falha cedo', () => {
  assert.equal(readConfig(baseEnv).waVersion, null)
  assert.deepEqual(readConfig({ ...baseEnv, WA_VERSION: '2.3000.1056491763' }).waVersion, [2, 3000, 1056491763])
  assert.throws(() => readConfig({ ...baseEnv, WA_VERSION: 'abc' }), /WA_VERSION inválido/)
  assert.equal(readConfig(baseEnv).outdatedMaxRetries, 6)
  assert.throws(() => readConfig({ ...baseEnv, OUTDATED_MAX_RETRIES: '0' }), /OUTDATED_MAX_RETRIES/)
})
