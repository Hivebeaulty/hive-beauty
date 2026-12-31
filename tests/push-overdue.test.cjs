// Aviso semanal de clientes sumidas (0049): texto, regra "sumida" idêntica à do app e travas de segurança.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./load-ts.cjs");
const { transpileModule, ModuleKind } = require("typescript");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const lib = load(path.join(root, "lib/hive/push-alerts.ts"));
const rel = load(path.join(root, "lib/hive/relationship.ts"));
const edgeSrc = read("supabase/functions/push-appointment-alerts/index.ts");

// Extrai uma função exportada da Edge Function (que usa imports do Deno e não carrega no Node).
function edgeFn(name) {
  const code = edgeSrc.match(new RegExp(`export function ${name}[\\s\\S]*?\\n}\\n`))[0];
  const js = transpileModule(code, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  const m = { exports: {} };
  new Function("exports", "module", js)(m.exports, m);
  return m.exports[name];
}

test("o aviso diz quantas são, manda olhar a lista e entrar em contato", () => {
  for (const n of [1, 2, 5, 37]) {
    const x = lib.overdueNotification(n);
    assert.match(x.title, new RegExp(`^${n} cliente`));
    assert.match(x.body, /lista/);
    assert.match(x.body, /entre em contato/);
    assert.equal(x.url, "/clientes?segmento=sumidas");
  }
  assert.equal(lib.overdueNotification(1).title, "1 cliente sumida");
  assert.equal(lib.overdueNotification(3).title, "3 clientes sumidas");
  assert.match(lib.overdueNotification(1).body, /com ela\.$/);
  assert.match(lib.overdueNotification(3).body, /com elas\.$/);
});

test("a função de envio usa o MESMO texto da biblioteca", () => {
  const fn = edgeFn("overdueNotification");
  for (const n of [1, 2, 5, 37]) assert.deepEqual(fn(n), lib.overdueNotification(n), String(n));
});

test("a tela de Clientes abre a lista 'sumidas' pelo link do aviso", () => {
  const page = read("app/(app)/clientes/page.tsx");
  assert.match(page, /searchParams\.get\("segmento"\)/);
  assert.match(page, /value: "sumidas"/);
});

test("regra de sumida da função = regra do app (aba Sumidas: atrasada e com pelo menos 1 visita)", () => {
  const isOverdue = edgeFn("isOverdueClient");
  const now = new Date("2026-11-04T12:00:00Z");
  const D = 86400000;
  const iso = (daysAgo) => new Date(now.getTime() - daysAgo * D).toISOString();
  const cases = [
    [], // sem visita
    [iso(10)], [iso(60)], [iso(61)], [iso(120)], // 1 visita: corte de 60 dias
    [iso(70), iso(40), iso(10)], // ritmo de 30 dias, em dia
    [iso(200), iso(170), iso(140)], // ritmo de 30 dias, 140 dias sem voltar
    [iso(100), iso(55)], // 45 dias de intervalo, 55 sem voltar: ainda dentro de 1,5x
    [iso(130), iso(55)], // 75 dias de intervalo, 55 sem voltar
    [iso(90), iso(60), iso(30), iso(46)], // fora de ordem
    [iso(400), iso(399), iso(398), iso(1)],
  ];
  for (const dates of cases) {
    const r = rel.computeClientRelationship(dates, now);
    const esperado = r.isOverdue && r.visitCount > 0;
    assert.equal(isOverdue(dates, now.getTime()), esperado, JSON.stringify(dates.map((d) => Math.round((now - new Date(d)) / D))));
  }
});

test("a contagem usa só clientes ativas e atendimentos concluídos, e lê em páginas", () => {
  assert.match(edgeSrc, /\.from\("clients"\)\.select\("id, name"\)\.eq\("company_id", companyId\)\.is\("archived_at", null\)/);
  assert.match(edgeSrc, /\.eq\("status", "concluido"\)/);
  assert.match(edgeSrc, /const PAGE = 1000/);
  assert.match(edgeSrc, /if \(s\.count === 0\) \{ overdue\.none\+\+; continue; \}/, "sem sumidas não manda aviso");
});

test("um erro no aviso de sumidas não derruba o aviso antes do atendimento", () => {
  const apptAt = edgeSrc.indexOf('rpc("push_claim_due_alerts")');
  const overdueAt = edgeSrc.indexOf('rpc("push_claim_weekly_overdue"');
  assert.ok(apptAt > 0 && overdueAt > apptAt, "atendimento primeiro");
  assert.match(edgeSrc.slice(overdueAt - 200, overdueAt), /try \{/);
  assert.match(edgeSrc, /overdue\.error = true/);
});

test("a função só aceita o teste manual com um UUID válido", () => {
  assert.match(edgeSrc, /forceOverdueMember/);
  assert.match(edgeSrc, /const UUID = /);
});

test("migration 0049: tabela fechada, reserva só para service_role, segunda às 9h, uma vez por semana", () => {
  const sql = read("supabase/migrations/0049_push_overdue_clients.sql");
  assert.match(sql, /alter table push_weekly_log enable row level security/);
  assert.match(sql, /revoke all on push_weekly_log from public, anon, authenticated/);
  assert.ok(sql.includes("revoke all on function push_claim_weekly_overdue(uuid) from public, anon, authenticated"));
  assert.ok(sql.includes("grant execute on function push_claim_weekly_overdue(uuid) to service_role"));
  assert.ok(!sql.includes("grant execute on function push_claim_weekly_overdue(uuid) to authenticated"));
  assert.match(sql, /extract\(isodow from t\) = 1/);
  assert.match(sql, /t::time >= time '09:00'/);
  assert.match(sql, /primary key \(member_id, kind, week_start\)/);
  assert.match(sql, /coalesce\(pp\.overdue_clients_alert, true\)/);
  assert.match(sql, /m\.user_id = auth\.uid\(\) and m\.active/);
});

test("card: liga/desliga o aviso de sumidas e some só essa opção se a migration não existir", () => {
  const card = read("components/settings/push-alerts-card.tsx");
  assert.match(card, /push_get_overdue_alert/);
  assert.match(card, /push_set_overdue_alert/);
  assert.match(card, /overdue !== null &&/);
  assert.match(card, /role="switch"/);
});

// --- Onda 3, item 1: o aviso semanal traz a sumida mais urgente com a sugestão pronta ---

// Extrai várias funções da Edge Function juntas (para espelhos que dependem um do outro).
function edgeFns(names, prelude = "") {
  const code = names
    .map((n) => edgeSrc.match(new RegExp(`export function ${n}[\\s\\S]*?\\n}\\n`))[0])
    .join("\n");
  const js = transpileModule(prelude + code, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  const m = { exports: {} };
  new Function("exports", "module", js)(m.exports, m);
  return m.exports;
}

test("o aviso com a mais urgente traz quem chamar e qual horário oferecer (sem ela, só a contagem)", () => {
  const urgent = { name: "Ana Silva", daysOverdue: 47, slotLabel: "qui, 18/12 às 14h" };
  const x = lib.overdueNotification(3, urgent);
  assert.equal(x.title, "3 clientes sumidas");
  assert.match(x.body, /Ana está há 47 dias sem voltar/);
  assert.match(x.body, /sugira qui, 18\/12 às 14h/);
  assert.equal(x.url, "/clientes?segmento=sumidas");
  // Sem buraco livre, o aviso aponta a lista em vez de inventar horário.
  assert.match(lib.overdueNotification(1, { name: "Bia", daysOverdue: 30, slotLabel: null }).body, /Veja a sugestão na lista de sumidas/);
  // Sem urgente, o texto é o de antes.
  assert.match(lib.overdueNotification(1).body, /com ela\.$/);
  // A função usa o MESMO texto da biblioteca, com e sem urgente.
  const fn = edgeFn("overdueNotification");
  for (const u of [null, urgent, { name: "Bia", daysOverdue: 30, slotLabel: null }]) {
    assert.deepEqual(fn(2, u), lib.overdueNotification(2, u), JSON.stringify(u));
  }
});

test("o espelho da função calcula a mesma urgência e o mesmo rótulo do horário que o app", () => {
  const { clientUrgency } = edgeFns(["clientUrgency"]);
  const reactivation = load(path.join(root, "lib/hive/reactivation.ts"));
  const D = 86400000;
  const now = new Date("2026-12-11T12:00:00-03:00");
  const iso = (daysAgo) => new Date(now.getTime() - daysAgo * D).toISOString();
  const cases = [
    [iso(103), iso(75), iso(47)],
    [iso(88), iso(74), iso(60)],
    [iso(56), iso(28), iso(10)],
    [iso(90)],
    [],
  ];
  for (const dates of cases) {
    const r = rel.computeClientRelationship(dates, now);
    assert.equal(clientUrgency(dates, now.getTime()), reactivation.urgencyDays(r), JSON.stringify(dates));
  }
  const { reactivationSlotLabel } = edgeFns(["reactivationSlotLabel"], 'const TIME_ZONE = "America/Sao_Paulo";\n');
  for (const slot of [
    { dateStr: "2026-12-11", time: "14:00" },
    { dateStr: "2026-12-18", time: "09:30" },
    { dateStr: "2026-12-20", time: "08:00" },
  ]) {
    assert.equal(reactivationSlotLabel(slot.dateStr, slot.time), reactivation.slotLabel(slot), JSON.stringify(slot));
  }
});

test("o espelho da função calcula o mesmo primeiro buraco livre que o app", () => {
  const schedule = load(path.join(root, "lib/hive/schedule.ts"));
  const gaps = load(path.join(root, "lib/hive/gaps.ts"));
  const edge = edgeFns(["timeToMinutes", "minutesToTime", "resolveBusinessWindows", "busyInside", "freeGaps", "firstFreeGap"]);
  assert.equal(edge.timeToMinutes("09:30"), schedule.timeToMinutes("09:30"));
  assert.equal(edge.minutesToTime(570), schedule.minutesToTime(570));
  const rows = [
    { weekday: 5, professional_member_id: null, start_time: "09:00:00", end_time: "19:00:00" },
    { weekday: 5, professional_member_id: "p1", start_time: "10:00:00", end_time: "12:00:00" },
    { weekday: 6, professional_member_id: null, start_time: "08:00:00", end_time: "12:00:00" },
  ];
  assert.deepEqual(edge.resolveBusinessWindows(rows, 5, null), schedule.resolveBusinessWindows(rows, 5, null));
  assert.deepEqual(edge.resolveBusinessWindows(rows, 5, "p1"), schedule.resolveBusinessWindows(rows, 5, "p1"));
  assert.deepEqual(edge.resolveBusinessWindows(rows, 6, null), schedule.resolveBusinessWindows(rows, 6, null));
  const windows = [{ start: 540, end: 1140 }];
  // [atendimentos, bloqueios]: buraco só entre dois atendimentos do dia.
  const cases = [
    [[], []],
    [[{ start: 870, end: 930 }], []], // um atendimento só: sem buraco
    [[{ start: 540, end: 600 }, { start: 780, end: 840 }], []],
    [[{ start: 600, end: 660 }, { start: 700, end: 760 }], []], // curto demais
    [[{ start: 870, end: 930 }], [{ start: 720, end: 780 }]], // bloqueio não ancora
    [[{ start: 540, end: 600 }, { start: 960, end: 1020 }], [{ start: 720, end: 780 }]],
  ];
  for (const [appts, blocks] of cases) {
    assert.deepEqual(edge.busyInside(windows[0], [...appts, ...blocks]), gaps.busyInside(windows[0], [...appts, ...blocks]), JSON.stringify([appts, blocks]));
    assert.deepEqual(edge.freeGaps(windows, appts, blocks), gaps.freeGaps(windows, appts, blocks), JSON.stringify([appts, blocks]));
    assert.deepEqual(edge.firstFreeGap(windows, appts, blocks), gaps.firstFreeGap(windows, appts, blocks), JSON.stringify([appts, blocks]));
  }
});

test("o resumo semanal usa a mesma regra de sumida e só sugere com histórico suficiente", () => {
  assert.match(edgeSrc, /async function overdueSummary/);
  assert.match(edgeSrc, /async function firstFreeSlotThisWeek/);
  assert.match(edgeSrc, /clientUrgency\(dates, nowMs\)/);
  assert.match(edgeSrc, /firstFreeSlotThisWeek\(companyId, nowMs\)/);
  assert.match(edgeSrc, /overdueNotification\(s\.count, urgent\)/);
});
