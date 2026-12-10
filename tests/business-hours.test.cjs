// Horário de funcionamento na grade semanal (A2) — lógica pura (lib/hive/schedule.ts).
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load-ts.cjs");
const s = load("lib/hive/schedule.ts");

// Empresa: seg–sex 09:00–19:00, sáb 08:00–12:00, dom fechado. Profissional
// "prof-1" com override na segunda (10:00–18:00).
const rows = [
  ...[1, 2, 3, 4, 5].map((weekday) => ({ weekday, professional_member_id: null, start_time: "09:00", end_time: "19:00" })),
  { weekday: 6, professional_member_id: null, start_time: "08:00", end_time: "12:00" },
  { weekday: 1, professional_member_id: "prof-1", start_time: "10:00", end_time: "18:00" },
];

test("resolveBusinessWindows: empresa, dia fechado e override da profissional", () => {
  assert.deepEqual(s.resolveBusinessWindows(rows, 1, null), [{ start: 540, end: 1140 }]);
  assert.deepEqual(s.resolveBusinessWindows(rows, 6, null), [{ start: 480, end: 720 }]);
  assert.deepEqual(s.resolveBusinessWindows(rows, 0, null), []);
  assert.deepEqual(s.resolveBusinessWindows(rows, 1, "prof-1"), [{ start: 600, end: 1080 }]);
  // profissional sem override cai no horário da empresa
  assert.deepEqual(s.resolveBusinessWindows(rows, 6, "prof-1"), [{ start: 480, end: 720 }]);
  // sem nenhuma linha configurada: nada (a grade não finge saber o que é fechado)
  assert.deepEqual(s.resolveBusinessWindows([], 1, null), []);
});

test("closedIntervals: complemento das janelas dentro da faixa exibida", () => {
  // sábado 08:00–12:00, grade 08:00–20:00 -> fechado só à tarde
  assert.deepEqual(s.closedIntervals([{ start: 480, end: 720 }], 480, 1200), [{ start: 720, end: 1200 }]);
  // domingo fechado -> a faixa inteira é fechada
  assert.deepEqual(s.closedIntervals([], 480, 1200), [{ start: 480, end: 1200 }]);
  // dia inteiro aberto -> nada fechado
  assert.deepEqual(s.closedIntervals([{ start: 480, end: 1200 }], 480, 1200), []);
  // janela com almoço no meio: dois trechos fechados
  assert.deepEqual(
    s.closedIntervals([{ start: 540, end: 720 }, { start: 780, end: 1140 }], 480, 1200),
    [
      { start: 480, end: 540 },
      { start: 720, end: 780 },
      { start: 1140, end: 1200 },
    ]
  );
});

test("isOpenAt: dentro da janela é aberto; fora (incluindo o fim) é fechado", () => {
  const sat = [{ start: 480, end: 720 }];
  assert.equal(s.isOpenAt(sat, 480), true);
  assert.equal(s.isOpenAt(sat, 660), true);
  assert.equal(s.isOpenAt(sat, 720), false);
  assert.equal(s.isOpenAt(sat, 900), false);
  assert.equal(s.isOpenAt([], 600), false);
});

test("roundToQuarterHour: o clique cai no passo de 15 min da grade", () => {
  assert.equal(s.roundToQuarterHour(600), 600);
  assert.equal(s.roundToQuarterHour(607), 600);
  assert.equal(s.roundToQuarterHour(608), 615);
  assert.equal(s.roundToQuarterHour(599), 600);
});
