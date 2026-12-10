// Pendente dentro x fora do período (A1) — lógica pura (lib/hive/finance.ts).
// A RPC devolve o pendente TOTAL; a separação é no app, pela data de criação
// em Brasília (a mesma data que a RPC usa para "faturado no período").
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load-ts.cjs");
const { splitPendingByPeriod } = load("lib/hive/finance.ts");

// outubro/2026: mês de 01/10 a 31/10. created_at em UTC; Brasília = UTC-3.
const rows = [
  { created_at: "2026-10-05T13:00:00Z", amount: 90, paid_amount: 0 }, // 05/10, em aberto
  { created_at: "2026-10-20T13:00:00Z", amount: 100, paid_amount: 40 }, // 20/10, parcial: 60 em aberto
  { created_at: "2026-09-16T13:00:00Z", amount: 90, paid_amount: 0 }, // 16/09, fora do período
  { created_at: "2026-11-02T02:30:00Z", amount: 50, paid_amount: 0 }, // 01/11 23:30 em Brasília, fora
  { created_at: "2026-10-31T02:30:00Z", amount: 70, paid_amount: 0 }, // 30/10 23:30 em Brasília, dentro
];

test("pendente do período soma só o gerado dentro dele; o resto fica separado", () => {
  assert.deepEqual(splitPendingByPeriod(rows, "2026-10-01", "2026-10-31"), { inPeriod: 220, outOfPeriod: 140 });
});

test("o pendente do período fecha a conta do mês (faturado = recebido + pendente)", () => {
  // faturado no período (RPC): 90 + 100 + 70 = 260; recebido: 40.
  // pendente no período: 90 + 60 + 70 = 220 = 260 - 40.
  const { inPeriod } = splitPendingByPeriod(rows, "2026-10-01", "2026-10-31");
  assert.equal(inPeriod, 220);
});

test("sem pendências: tudo zero; parcial conta só o saldo em aberto", () => {
  assert.deepEqual(splitPendingByPeriod([], "2026-10-01", "2026-10-31"), { inPeriod: 0, outOfPeriod: 0 });
  assert.deepEqual(
    splitPendingByPeriod([{ created_at: "2026-10-05T13:00:00Z", amount: "80.50", paid_amount: "30.20" }], "2026-10-01", "2026-10-31"),
    { inPeriod: 50.3, outOfPeriod: 0 }
  );
});
