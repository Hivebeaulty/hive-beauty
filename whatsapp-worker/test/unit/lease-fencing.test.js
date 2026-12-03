// Posse (lease), cerca (fencing) e persistência — auditoria de 02/12/2026.
// Tudo simulado: banco falso com relógio próprio (lease-helpers.js) e provedor falso do WhatsApp.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import * as fake from '../../src/provider/fake.js'
import { SessionManager, makeSessionFactory } from '../../src/manager.js'
import { useDbAuthState, PersistenceError } from '../../src/auth-state.js'
import { LeaseGuard, LeaseLostError, withTimeout } from '../../src/lease.js'
import { shouldIgnore } from '../../src/provider/baileys.js'
import { readConfig } from '../../src/config.js'
import { silentLogger, baseConfig, tick } from './helpers.js'
import { FakeClock, LeaseDatabase } from './lease-helpers.js'

const { FakeHub } = fake
const A = 'aaaaaaaa-0000-0000-0000-00000000000a'
const B = 'bbbbbbbb-0000-0000-0000-00000000000b'
const C = 'cccccccc-0000-0000-0000-00000000000c'
const W1 = 'grupo1~0000000000001-aaaa'
const W2 = 'grupo2~0000000000002-bbbb'
let ldb, fc, masterKey

beforeEach(() => { ldb = new LeaseDatabase(); fc = new FakeClock(); masterKey = randomBytes(32); FakeHub.reset() })

function build(workerId, cfg = {}) {
  const db = ldb.client(workerId)
  const config = {
    ...baseConfig, leaseTtlSec: 60, leaseSafety: 0.7, leaseOpTimeoutMs: 200, tickTimeoutMs: 300, tickMs: 10, leaseRenewMs: 10,
    leaseWatchdogMs: 5, maxSessions: 10, shutdownTimeoutMs: 500, reconnectBaseMs: 5, reconnectMaxMs: 20, persistAttempts: 3,
    persistBaseMs: 5, messagingEnabled: false, outboxBatch: 10, outboxLockSec: 60, ...cfg,
  }
  const authFactory = (companyId, { guard, onPersistenceFailure } = {}) => useDbAuthState({
    db, companyId, masterKey, baileys: fake.baileysUtils, guard, onPersistenceFailure, retry: { attempts: 3, baseMs: 5, maxMs: 10 },
  })
  const mgr = new SessionManager({
    db, config, logger: silentLogger, clock: fc.now,
    createSession: makeSessionFactory({ db, provider: fake, authFactory, logger: silentLogger, config }),
  })
  return { db, mgr, config }
}
const adv = (ms) => { fc.advance(ms); ldb.advance(ms) }
// adota, abre o socket e deixa a sessão operacional
async function openOperational(mgr, companyId) {
  await mgr.tick(); await tick(20)
  FakeHub.last().scanAndOpen(); await tick(40)
  const s = mgr.sessions.get(companyId).session
  assert.equal(s.isOpen, true, 'sessão operacional')
  return s
}

// ---------- LeaseGuard / utilitários ----------
test('guard: prova de posse usa relógio monotônico e conta do INÍCIO do pedido', () => {
  const g = new LeaseGuard({ companyId: A, ttlMs: 60000, safety: 0.7, clock: fc.now })
  assert.equal(g.valid, false, 'sem confirmação não há prova')
  g.confirm(fc.now()); assert.equal(g.valid, true)
  fc.advance(41999); assert.equal(g.valid, true)
  fc.advance(2); assert.equal(g.valid, false)
  assert.throws(() => g.assertValid(), LeaseLostError)
  assert.equal(g.fenced, true, 'assertValid vencido cerca')
  g.confirm(fc.now()); assert.equal(g.valid, false, 'cerca é definitiva')
})
test('withTimeout: promessa pendurada não trava quem espera', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 20, 'x'), /tempo esgotado/)
  assert.equal(await withTimeout(Promise.resolve(7), 20), 7)
})

// ---------- 1-3: aquisição, renovação, expiração ----------
test('1. lease adquirido corretamente (um dono, geração 1, prova local válida)', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  await mgr.tick()
  assert.equal(ldb.owner(A), W1)
  assert.equal(ldb.sessions.get(A).lease_epoch, 1)
  assert.equal(mgr.sessions.get(A).guard.valid, true)
})
test('2. renovação contínua: 5 minutos sem perder a posse', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  await openOperational(mgr, A)
  for (let i = 0; i < 30; i++) { adv(10000); await mgr.renewLeases(); mgr.watchdog() }
  assert.ok(ldb.sessions.get(A).lease_until > ldb.dbNow + 50000)
  assert.equal(mgr.sessions.get(A).session.isOpen, true)
  assert.equal(ldb.sessions.get(A).lease_epoch, 1, 'mesma geração')
})
test('3. expiração: sem renovar, o vigia cerca a sessão e fecha o socket ANTES do banco recusar', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  const s = await openOperational(mgr, A); const sock = FakeHub.last()
  adv(43000); mgr.watchdog(); await tick(30)    // 43 s > 60 s x 0,7
  assert.equal(s.fenced, true); assert.equal(s.fenceReason, 'lease_unconfirmed')
  assert.equal(sock.ended, true)
  assert.equal(mgr.sessions.size, 0)
  assert.equal(FakeHub.sockets.length, 1, 'nenhum socket novo sem posse')
})

// ---------- 4-5: banco cai e volta ----------
test('4. perda de conexão com o PostgreSQL: cerca ao passar o prazo e não grava mais nada', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  const s = await openOperational(mgr, A)
  ldb.down = true
  adv(20000); await mgr.renewLeases(); mgr.watchdog()
  assert.equal(s.fenced, false, 'ainda dentro do prazo: tolera oscilação')
  adv(25000); await mgr.renewLeases(); mgr.watchdog(); await tick(30)
  assert.equal(s.fenced, true)
  const before = ldb.log.length
  await assert.rejects(s.auth.saveCreds(), LeaseLostError)
  await assert.rejects(s.auth.state.keys.set({ session: { x: { v: 1 } } }), LeaseLostError)
  assert.equal(ldb.log.length, before, 'nenhuma ida ao banco depois da cerca')
})
test('5. recuperação do PostgreSQL: retoma com posse legítima, socket novo e credenciais intactas', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  const s = await openOperational(mgr, A)
  const rows = ldb.authCount(A)
  ldb.down = true; adv(50000); await mgr.renewLeases(); mgr.watchdog(); await tick(30)
  assert.equal(s.fenced, true)
  ldb.down = false
  await mgr.tick(); await tick(30)
  assert.equal(FakeHub.sockets.length, 2, 'um (e só um) socket novo')
  FakeHub.last().open(); await tick(40)
  assert.equal(mgr.sessions.get(A).session.isOpen, true)
  assert.equal(ldb.authCount(A), rows, 'credenciais preservadas')
  assert.ok(!ldb.sessions.get(A).states.includes('logged_out'))
})

// ---------- 6-8: concorrência e reinício ----------
test('6. dois workers disputando a mesma empresa: só um vence; o outro espera a liberação', async () => {
  ldb.addSession(A); const w1 = build(W1); const w2 = build(W2)
  await Promise.all([w1.mgr.tick(), w2.mgr.tick()])
  assert.equal(w1.mgr.sessions.size + w2.mgr.sessions.size, 1)
  const owner = ldb.owner(A); assert.ok([W1, W2].includes(owner))
  const [win, lose] = owner === W1 ? [w1, w2] : [w2, w1]
  await tick(20); FakeHub.last().scanAndOpen(); await tick(40)   // pareou: agora há credenciais
  assert.equal(lose.mgr.sessions.size, 0, 'o perdedor segue sem sessão enquanto o dono renova')
  await win.mgr.shutdown()                       // libera
  await lose.mgr.tick(); assert.equal(lose.mgr.sessions.size, 1)
})
test('7. worker antigo que escreve depois de perder a posse: AUW10, cerca, nada gravado', async () => {
  ldb.addSession(A); const old = build(W1); const s = await openOperational(old.mgr, A)
  const snapshot = JSON.stringify([...ldb.auth.entries()].map(([k, v]) => [k, v.data.toString('hex')]))
  ldb.advance(61000)                               // o banco expira o lease; o Node não percebeu (processo travado)
  const other = build(W2); await other.mgr.tick(); assert.equal(ldb.owner(A), W2)
  await assert.rejects(s.auth.saveCreds(), (e) => e.code === 'AUW10')
  await tick(30)
  assert.equal(s.fenced, true); assert.equal(FakeHub.sockets[0].ended, true)
  assert.equal(JSON.stringify([...ldb.auth.entries()].map(([k, v]) => [k, v.data.toString('hex')])), snapshot, 'banco não mudou')
})
test('8. reinício do processo: a execução nova (mesmo grupo) assume na hora; a antiga é cercada; credenciais preservadas', async () => {
  ldb.addSession(A)
  const oldW = build('discloud~0000000000010-aaaa'); const s = await openOperational(oldW.mgr, A)
  const meId = s.auth.state.creds.me.id
  const newW = build('discloud~0000000000020-bbbb')
  await newW.mgr.tick(); await tick(30)
  assert.equal(ldb.owner(A), 'discloud~0000000000020-bbbb')
  assert.equal(ldb.sessions.get(A).lease_epoch, 2)
  assert.equal(newW.mgr.sessions.get(A).session.auth.state.creds.me.id, meId, 'mesmas credenciais, sem QR')
  await assert.rejects(s.auth.saveCreds(), (e) => e.code === 'AUW10')   // a antiga não escreve mais
  await tick(30); assert.equal(s.fenced, true)
})
test('9. renovação simultânea de várias empresas: uma pendurada não atrasa as outras', async () => {
  for (const c of [A, B, C]) ldb.addSession(c)
  const { mgr } = build(W1); await mgr.tick()
  assert.equal(mgr.sessions.size, 3)
  ldb.hang.add(`acquire:${B}`); adv(10000)
  const t0 = Date.now(); await mgr.renewLeases()
  assert.ok(Date.now() - t0 < 1000, 'terminou pelo timeout individual')
  assert.equal(ldb.sessions.get(A).lease_until, ldb.dbNow + 60000)
  assert.equal(ldb.sessions.get(C).lease_until, ldb.dbNow + 60000)
  assert.equal(ldb.sessions.get(B).lease_until, ldb.dbNow - 10000 + 60000, 'B não renovou')
})
test('causa raiz: volta (tick) travada NÃO impede a renovação da posse', async () => {
  ldb.addSession(A); const { mgr, db } = build(W1, { tickTimeoutMs: 80, leaseRenewMs: 15, tickMs: 10 })
  await mgr.tick(); const before = db.renewCount
  ldb.hang.add('sessionsToRun')                    // a volta pendura para sempre
  mgr.start(); await tick(350)
  assert.ok(db.renewCount - before >= 5, `renovou ${db.renewCount - before}x com a volta travada`)
  await mgr.shutdown()
})

// ---------- 10-11: persistência ----------
async function ownedAuth(worker = W1, extra = {}) {
  ldb.addSession(A); const db = ldb.client(worker)
  await db.acquireLease(A, 60)
  const guard = new LeaseGuard({ companyId: A, ttlMs: 60000, clock: fc.now }); guard.confirm(fc.now())
  const make = (more = {}) => useDbAuthState({ db, companyId: A, masterKey, baileys: fake.baileysUtils, guard, retry: { attempts: 3, baseMs: 5, maxMs: 10 }, ...extra, ...more })
  return { make, db, guard }
}
test('10. persistência das credenciais (cifradas) e recarga idêntica', async () => {
  const { make } = await ownedAuth()
  const a = await make(); a.state.creds.nextPreKeyId = 4242; a.state.creds.me = { id: '5511900000000:1@s.whatsapp.net' }
  await a.saveCreds()
  const row = [...ldb.auth.values()][0]; assert.ok(!row.data.toString('utf8').includes('4242'), 'cifrado')
  const b = await make(); assert.equal(b.hadCreds, true); assert.equal(b.state.creds.nextPreKeyId, 4242)
})
test('11. chaves Signal persistem; falha do banco não descarta nada e a leitura vê o buffer', async () => {
  let failure = null
  const { make } = await ownedAuth(W1, { onPersistenceFailure: (e) => { failure = e } })
  const a = await make()
  const key = { private: randomBytes(32), public: randomBytes(32) }
  await a.state.keys.set({ 'pre-key': { 7: key }, session: { 'x@s.whatsapp.net': randomBytes(64) } })
  const b = await make(); const got = await b.state.keys.get('pre-key', ['7'])
  assert.deepEqual(Buffer.from(got['7'].private), key.private)
  // banco com falha de gravação: esgota as tentativas, avisa e GUARDA
  ldb.failAuthWrite = true
  const k2 = { private: randomBytes(32), public: randomBytes(32) }
  await assert.rejects(a.state.keys.set({ 'pre-key': { 8: k2 } }), PersistenceError)
  assert.ok(failure instanceof PersistenceError, 'a sessão foi avisada (não é só um aviso no log)')
  assert.equal(a.stats().pending, 1)
  assert.deepEqual(Buffer.from((await a.state.keys.get('pre-key', ['8']))['8'].private), k2.private, 'lê o que ainda não gravou')
  ldb.failAuthWrite = false
  await a.saveCreds()                              // próxima gravação descarrega o buffer
  assert.equal(a.stats().pending, 0)
  assert.deepEqual(Buffer.from((await (await make()).state.keys.get('pre-key', ['8']))['8'].private), k2.private)
})

// ---------- 12-15: sessão ----------
test('12. reconexão após erro 500: novo socket, credenciais preservadas, volta a operacional', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  await openOperational(mgr, A); const rows = ldb.authCount(A)
  FakeHub.last().close(500); await tick(60)
  assert.equal(FakeHub.sockets.length, 2)
  FakeHub.last().open(); await tick(40)
  assert.equal(mgr.sessions.get(A).session.isOpen, true)
  assert.equal(ldb.authCount(A), rows)
  assert.ok(!ldb.sessions.get(A).states.includes('logged_out'))
})
test('13. ACK de status: status segue o caminho normal (sem NACK 500) por padrão; grupos continuam fora; descarta o conteúdo', async () => {
  assert.equal(shouldIgnore('status@broadcast'), false)
  assert.equal(shouldIgnore('status@broadcast', { ignoreStatus: true }), true, 'filtro antigo, por variável')
  for (const j of ['1@g.us', '2@broadcast', '3@newsletter']) assert.equal(shouldIgnore(j), true, j)
  assert.equal(shouldIgnore('5511@s.whatsapp.net'), false)
  const env = { DATABASE_URL: 'x', WA_MASTER_KEY: 'a', DB_SSL: 'off', NODE_ENV: 'test' }
  assert.equal(readConfig(env).ignoreStatus, false); assert.equal(readConfig({ ...env, WA_IGNORE_STATUS: 'true' }).ignoreStatus, true)
  ldb.addSession(A); const { mgr } = build(W1, { messagingEnabled: true })
  await openOperational(mgr, A)
  FakeHub.last().incoming({ id: 'S1', from: 'status@broadcast', text: 'status de um contato' })
  FakeHub.last().incoming({ id: 'M1', from: '5511987654321@s.whatsapp.net', text: 'oi' }); await tick(30)
  assert.deepEqual(ldb.inbound.map((m) => m.waMessageId), ['M1'], 'status descartado, conversa gravada')
})
test('14. socket aberto, mas posse inválida: NÃO fica "connected" nem opera', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  await mgr.tick(); await tick(20)
  const s = mgr.sessions.get(A).session
  fc.advance(50000)                                // posse não comprovada há 50 s (vigia ainda não rodou)
  FakeHub.last().scanAndOpen(); await tick(40)
  assert.ok(!ldb.sessions.get(A).states.includes('connected'), 'nunca declarou conectado')
  assert.equal(s.isOpen, false); assert.equal(s.health.operational, false); assert.equal(s.fenced, true)
  assert.equal(FakeHub.sockets[0].ended, true)
})
test('15. posse válida, socket fechado: não é operacional e não envia', async () => {
  ldb.addSession(A); const { mgr } = build(W1, { reconnectBaseMs: 5000, reconnectMaxMs: 5000 })
  const s = await openOperational(mgr, A)
  FakeHub.last().close(500); await tick(20)
  assert.deepEqual({ ...s.health }, { socketOpen: false, leaseValid: true, credsLoaded: true, persistenceOk: true, operational: false })
  await assert.rejects(s.send({ id: '1', to_phone: '5511999999999', body: 'oi' }), /não conectada/)
  await mgr.shutdown()
})
test('extra: persistência falhando ao abrir NÃO declara conectado; recarrega do banco e volta quando o banco volta', async () => {
  ldb.addSession(A); const { mgr } = build(W1)
  await mgr.tick(); await tick(20)
  ldb.failAuthWrite = true
  FakeHub.last().scanAndOpen(); await tick(150)
  const s = mgr.sessions.get(A).session
  assert.ok(!ldb.sessions.get(A).states.includes('connected'))
  assert.equal(s.isOpen, false)
  ldb.failAuthWrite = false; await tick(120)       // reconexão automática com credenciais recarregadas
  assert.ok(FakeHub.sockets.length >= 2)
})
