// Regressão 17/12/2026 (Patrick): cliente com atendimento futuro agendado
// aparecia como sumida (ex.: 33 dias desde a última visita, mas já marcada).
// Regra: sumida é só quem deveria estar agendado e não está — quem tem
// agendamento futuro ativo (agendado/confirmado, de hoje em diante) sai da
// lista; agendamento futuro cancelado não tira ninguém.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./load-ts.cjs");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const rel = load(path.join(root, "lib/hive/relationship.ts"));
const claudeApi = load(path.join(root, "lib/hive/claude-api.ts"));

const NOW = new Date("2026-12-17T12:00:00-03:00");
const D = 86400000;
const iso = (daysAgo) => new Date(NOW.getTime() - daysAgo * D).toISOString();

// Ritmo de ~14 dias, última visita há 33 dias: passou de 1,5x o ritmo.
const jennifer = rel.computeClientRelationship([iso(61), iso(47), iso(33)], NOW);

test("cliente antiga sem agendamento futuro é sumida", () => {
  assert.equal(jennifer.isOverdue, true);
  assert.equal(rel.isLapsed(jennifer, false), true);
  const segs = rel.classifySegments(jennifer, null, false);
  assert.ok(segs.includes("sumidas"));
  assert.ok(segs.includes("fora_do_padrao"));
});

test("cliente antiga COM agendamento futuro não é sumida", () => {
  assert.equal(rel.isLapsed(jennifer, true), false);
  const segs = rel.classifySegments(jennifer, null, true);
  assert.ok(!segs.includes("sumidas"));
  assert.ok(!segs.includes("fora_do_padrao"));
});

test("agendamento futuro cancelado não tira da lista de sumidas", () => {
  // Cancelado/falta não entram no conjunto de futuro: só agendado/confirmado.
  assert.deepEqual([...rel.FUTURE_APPOINTMENT_STATUSES], ["agendado", "confirmado"]);
  const futureBooked = new Set();
  for (const a of [{ client_id: "jennifer", status: "cancelado" }]) {
    if (rel.FUTURE_APPOINTMENT_STATUSES.includes(a.status)) futureBooked.add(a.client_id);
  }
  assert.equal(rel.isLapsed(jennifer, futureBooked.has("jennifer")), true);
});

test("limite do futuro é o início de hoje em São Paulo (atendimento de hoje conta)", () => {
  assert.equal(rel.futureAppointmentsFrom(NOW), "2026-12-17T03:00:00.000Z");
});

test("API Muse: computeLapsed exclui quem tem agendamento futuro", () => {
  const visits = new Map([["jennifer", [iso(61), iso(47), iso(33)]]]);
  assert.equal(claudeApi.computeLapsed(visits, new Set(), "2026-12-17").length, 1);
  assert.equal(claudeApi.computeLapsed(visits, new Set(["jennifer"]), "2026-12-17").length, 0);
});

test("todas as superfícies consultam o futuro ativo desde hoje", () => {
  const surfaces = [
    "lib/hive/clients-data.ts",
    "app/(app)/inicio/page.tsx",
    "app/(app)/clientes/page.tsx",
    "app/(app)/clientes/[id]/page.tsx",
    "app/api/claude/route.ts",
  ];
  for (const p of surfaces) {
    assert.match(read(p), /futureAppointmentsFrom/, p);
  }
  // Push semanal (edge function) também exclui quem tem futuro ativo.
  const edge = read("supabase/functions/push-appointment-alerts/index.ts");
  assert.match(edge, /futureBooked\.has\(clientId\)/);
  assert.match(edge, /\.in\("status", \["agendado", "confirmado"\]\)/);
});
