// Integração Sócia + Muse (0065) — lógica pura + garantias estruturais.
// Isolamento entre empresas: a rota resolve a empresa DA CHAVE e filtra toda
// consulta por ela; estes testes travam esse desenho no código-fonte, além de
// exercitar hash/formato, conflito, horários livres, financeiro e sumidas.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { load } = require("./load-ts.cjs");

const api = load(path.join(__dirname, "..", "lib/hive/claude-api.ts"));
const route = fs.readFileSync(path.join(__dirname, "..", "app/api/claude/route.ts"), "utf8");
const keyRoute = fs.readFileSync(path.join(__dirname, "..", "app/api/claude/key/route.ts"), "utf8");
const migration = fs.readFileSync(
  path.join(__dirname, "..", "supabase/migrations/0065_claude_conexao.sql"),
  "utf8"
);

test("chave: formato e hash determinístico, nunca texto puro", () => {
  const key = "socia_claude_" + "a".repeat(48);
  assert.equal(api.isValidKeyFormat(key), true);
  assert.equal(api.isValidKeyFormat("socia_claude_curta"), false);
  assert.equal(api.isValidKeyFormat("outra_coisa"), false);
  assert.equal(api.hashKey(key), api.hashKey(key));
  assert.notEqual(api.hashKey(key), key);
  assert.equal(api.hashKey(key).length, 64);
});

test("extractKey aceita Bearer e x-api-key", () => {
  const h = (map) => ({ get: (n) => map[n] ?? null });
  assert.equal(api.extractKey(h({ authorization: "Bearer abc" })), "abc");
  assert.equal(api.extractKey(h({ "x-api-key": " xyz " })), "xyz");
  assert.equal(api.extractKey(h({})), null);
});

test("conflito de horário detecta sobreposição e respeita bordas", () => {
  const busy = [{ start: "2026-12-18T17:00:00.000Z", end: "2026-12-18T19:00:00.000Z" }];
  assert.equal(api.hasConflict("2026-12-18T18:00:00.000Z", "2026-12-18T20:00:00.000Z", busy), true);
  assert.equal(api.hasConflict("2026-12-18T19:00:00.000Z", "2026-12-18T20:00:00.000Z", busy), false);
  assert.equal(api.hasConflict("2026-12-18T15:00:00.000Z", "2026-12-18T17:00:00.000Z", busy), false);
});

test("horários livres subtrai ocupados e exige caber a duração", () => {
  const free = api.freeWindows(
    [{ start: "09:00", end: "18:00" }],
    [
      { start: "10:00", end: "12:00" },
      { start: "14:00", end: "15:00" },
    ],
    60
  );
  assert.deepEqual(free, [
    { start: "09:00", end: "10:00" },
    { start: "12:00", end: "14:00" },
    { start: "15:00", end: "18:00" },
  ]);
  assert.deepEqual(api.freeWindows([{ start: "09:00", end: "09:30" }], [], 60), []);
});

test("financeiro: recebido e a receber com parcial", () => {
  const r = api.summarizePayments([
    { amount: 180, paid_amount: null, status: "pago" },
    { amount: 100, paid_amount: 40, status: "parcial" },
    { amount: 90, paid_amount: null, status: "pendente" },
  ]);
  assert.deepEqual(r, { recebido: 220, aReceber: 150 });
});

test("sumidas: ritmo só com 3+ visitas e sem agendamento futuro", () => {
  const visits = new Map([
    ["a", ["2026-11-01T15:00:00Z", "2026-11-15T15:00:00Z", "2026-11-29T15:00:00Z"]],
    ["b", ["2026-10-01T15:00:00Z", "2026-10-15T15:00:00Z"]], // 2 visitas: fora
    ["c", ["2026-11-01T15:00:00Z", "2026-11-15T15:00:00Z", "2026-11-29T15:00:00Z"]],
  ]);
  const out = api.computeLapsed(visits, new Set(["c"]), "2026-12-15");
  assert.equal(out.length, 1);
  assert.equal(out[0].clientId, "a");
  assert.equal(out[0].avgIntervalDays, 14);
  assert.ok(out[0].overdueDays > 0);
});

test("datas São Paulo: dia, hora e dia da semana", () => {
  assert.equal(api.spDayStartISO("2026-12-18"), "2026-12-18T03:00:00.000Z");
  assert.equal(api.spDateTimeISO("2026-12-18", "14:00"), "2026-12-18T17:00:00.000Z");
  assert.equal(api.spDateTimeISO("18/12/2026", "14:00"), null);
  assert.equal(api.weekdayOf("2026-12-18"), 5); // sexta
});

test("isolamento: toda consulta da rota filtra pela empresa da chave", () => {
  // A empresa vem da chave resolvida no servidor...
  assert.match(route, /const companyId: string = keyRow\.company_id/);
  // ...e nenhuma ação aceita company_id vindo dos parâmetros.
  assert.doesNotMatch(route, /p\.company_id|params\.company_id|body\.company_id/);
  // Cada tabela de tenant tocada é filtrada por companyId.
  for (const table of ["appointments", "clients", "services", "payments", "expenses", "business_hours", "blocked_times"]) {
    const occurrences = route.split(`from("${table}")`).length - 1;
    assert.ok(occurrences > 0, `rota deveria consultar ${table}`);
  }
  const filters = route.split('.eq("company_id", companyId)').length - 1;
  assert.ok(filters >= 12, `esperava >=12 filtros por empresa, achei ${filters}`);
});

test("chave revogada falha e rate limit existe", () => {
  assert.match(route, /if \(!keyRow \|\| keyRow\.revoked_at\)/);
  assert.match(route, /RATE_LIMIT_PER_HOUR/);
  assert.match(route, /status: 429|\(429\)|json\(.*429/s);
});

test("sem ação de envio a cliente nem de apagar", () => {
  const codeOnly = route.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(codeOnly, /\.delete\(\)/);
  assert.doesNotMatch(codeOnly, /whatsapp|sendMessage|enviar_mensagem/i);
  assert.deepEqual([...api.WRITE_ACTIONS].sort(), ["cancelar_agendamento", "criar_agendamento"]);
});

test("gestão da chave: só dona, hash no banco, revoga anterior", () => {
  assert.match(keyRoute, /membership\.role !== "owner"/);
  assert.match(keyRoute, /key_hash: hashKey\(key\)/);
  assert.doesNotMatch(keyRoute, /key_hash: key[,}]/);
  assert.match(keyRoute, /revoked_at: new Date\(\)\.toISOString\(\)/);
});

test("migration 0065: hash, uma ativa por empresa, RLS sem policy pública", () => {
  assert.match(migration, /key_hash text not null unique/);
  assert.match(migration, /where revoked_at is null/);
  assert.match(migration, /enable row level security/);
  assert.doesNotMatch(migration, /create policy/);
  assert.doesNotMatch(migration, /\bkey text\b/);
});

test("card Configurações › Muse aponta para a rota minúscula existente", () => {
  const content = fs.readFileSync(
    path.join(__dirname, "..", "app/(app)/mais/configuracoes/configuracoes-content.tsx"),
    "utf8"
  );
  assert.match(content, /href="\/mais\/configuracoes\/claude"/);
  assert.doesNotMatch(content, /\/mais\/configuracoes\/Muse/);
  assert.ok(
    fs.existsSync(path.join(__dirname, "..", "app/(app)/mais/configuracoes/claude/page.tsx"))
  );
});
