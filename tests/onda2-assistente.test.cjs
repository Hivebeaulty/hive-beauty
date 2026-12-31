// Onda 2 — assistente de negócio (itens 4, 6 e 7): lógica pura.
// Sem política de desconto em lugar nenhum: o "buraco" é só informação de
// horário livre, nunca um desconto.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load-ts.cjs");
const rebooking = load("lib/hive/rebooking.ts");
const goals = load("lib/hive/goals.ts");
const gaps = load("lib/hive/gaps.ts");
const morning = load("lib/hive/morning.ts");

// Visitas às 14h30 (Brasília) = 17h30 UTC, para a data em Brasília ser a do
// dia da visita em qualquer fuso do aparelho que rode o teste.
const v = (d) => `${d}T17:30:00Z`;
const nowNov26 = new Date("2026-11-26T18:00:00Z"); // 26/11, 15h em Brasília

// --- Item 4: reagendamento preditivo ---------------------------------------
test("suggestNextVisit: ritmo de 28 dias sugere a próxima data", () => {
  const s = rebooking.suggestNextVisit([v("2026-10-01"), v("2026-10-29"), v("2026-11-26")], nowNov26);
  assert.deepEqual(s, { dateStr: "2026-12-24", avgIntervalDays: 28, overdue: false, hasReliableRhythm: true });
});

test("suggestNextVisit: sem histórico suficiente não inventa data", () => {
  assert.equal(rebooking.suggestNextVisit([], nowNov26), null);
  assert.equal(rebooking.suggestNextVisit([v("2026-11-26")], nowNov26), null);
});

test("suggestNextVisit: data estimada passada sugere hoje e marca atraso", () => {
  const s = rebooking.suggestNextVisit(
    [v("2026-09-01"), v("2026-09-29")],
    new Date("2026-12-11T15:00:00Z")
  );
  assert.deepEqual(s, { dateStr: "2026-12-11", avgIntervalDays: 28, overdue: true, hasReliableRhythm: false });
});

test("isRebookingDue: só a janela dos próximos 7 dias", () => {
  assert.equal(rebooking.isRebookingDue("2026-11-26", nowNov26), true);
  assert.equal(rebooking.isRebookingDue("2026-12-03", nowNov26), true);
  assert.equal(rebooking.isRebookingDue("2026-12-04", nowNov26), false);
  assert.equal(rebooking.isRebookingDue("2026-11-25", nowNov26), false);
});

test("rebookingDateLabel: rótulo curto em pt-BR", () => {
  assert.equal(rebooking.rebookingDateLabel("2026-12-18"), "sex, 18/12");
});

// --- Item 6: meta mensal ----------------------------------------------------
test("goalProgress: sem meta não há progresso", () => {
  assert.equal(goals.goalProgress(500, null), null);
  assert.equal(goals.goalProgress(500, undefined), null);
  assert.equal(goals.goalProgress(500, 0), null);
  assert.equal(goals.goalProgress(500, -100), null);
});

test("goalProgress: metade da meta, falta metade", () => {
  assert.deepEqual(goals.goalProgress(500, 1000), { percent: 50, remaining: 500, reached: false });
});

test("goalProgress: acima da meta limita em 100% e zera o que falta", () => {
  assert.deepEqual(goals.goalProgress(1200, 1000), { percent: 100, remaining: 0, reached: true });
});

test("goalProgress: arredonda centavos antes de somar", () => {
  assert.deepEqual(goals.goalProgress(333.33, 1000), { percent: 33, remaining: 666.67, reached: false });
});

test("goalAdviceText: linguagem simples, com e sem buracos", () => {
  const p = { percent: 60, remaining: 400, reached: false };
  // O Intl formata "R$ 400,00" com espaço inseparável (U+00A0) depois do R$.
  const falta = "Faltam R$\u00A0400,00 para a meta";
  assert.equal(goals.goalAdviceText(p, 3), `${falta}, e você tem 3 buracos na agenda esta semana.`);
  assert.equal(goals.goalAdviceText(p, 1), `${falta}, e você tem 1 buraco na agenda esta semana.`);
  assert.equal(goals.goalAdviceText(p, 0), `${falta}.`);
  assert.equal(goals.goalAdviceText({ percent: 100, remaining: 0, reached: true }, 3), "Meta do mês batida.");
});

// --- Buracos na agenda (itens 6 e 7; conceito corrigido 31/12/2026) --------
// Buraco = trecho livre de pelo menos 60 min ENTRE dois atendimentos do
// mesmo dia. Antes do primeiro e depois do último não é buraco; dia com
// zero ou um atendimento não tem buraco.
const day = [{ start: 540, end: 1140 }]; // 09:00–19:00

test("countFreeGaps: dia sem atendimento não tem buraco", () => {
  assert.equal(gaps.countFreeGaps(day, []), 0);
});

test("countFreeGaps: um atendimento só no dia não tem buraco (foto da Dienefa: 14h30)", () => {
  assert.equal(gaps.countFreeGaps(day, [{ start: 870, end: 930 }]), 0);
  assert.equal(gaps.firstFreeGap(day, [{ start: 870, end: 930 }]), null);
});

test("countFreeGaps: 8h e 13h — o meio tempo é buraco, depois das 13h não", () => {
  const wide = [{ start: 480, end: 1140 }]; // 08:00–19:00
  const appts = [{ start: 480, end: 540 }, { start: 780, end: 840 }];
  assert.equal(gaps.countFreeGaps(wide, appts), 1);
  assert.deepEqual(gaps.firstFreeGap(wide, appts), { start: 540 });
});

test("countFreeGaps: nada antes do primeiro nem depois do último é buraco", () => {
  // Atendimentos colados no meio: livre grande dos dois lados não conta.
  const appts = [{ start: 780, end: 840 }, { start: 900, end: 960 }];
  assert.equal(gaps.countFreeGaps(day, appts), 1); // só 14h–15h
  assert.deepEqual(gaps.firstFreeGap(day, appts), { start: 840 });
});

test("countFreeGaps: trecho menor que 60 min entre atendimentos não é buraco", () => {
  const appts = [{ start: 600, end: 660 }, { start: 700, end: 760 }];
  assert.equal(gaps.countFreeGaps(day, appts), 0);
  assert.equal(gaps.firstFreeGap(day, appts), null);
});

test("countFreeGaps: exatamente 60 min entre atendimentos é buraco", () => {
  const appts = [{ start: 600, end: 660 }, { start: 720, end: 780 }];
  assert.equal(gaps.countFreeGaps(day, appts), 1);
});

test("countFreeGaps: bloqueio ocupa, mas não ancora buraco sozinho", () => {
  // Bloqueio de manhã + um atendimento à tarde: nenhum buraco.
  assert.equal(gaps.countFreeGaps(day, [{ start: 870, end: 930 }], [{ start: 720, end: 780 }]), 0);
  // Bloqueio entre dois atendimentos parte o buraco em dois encaixes.
  const appts = [{ start: 540, end: 600 }, { start: 960, end: 1020 }];
  assert.equal(gaps.countFreeGaps(day, appts, [{ start: 720, end: 780 }]), 2);
});

test("countFreeGaps: sem horário de funcionamento não há buraco", () => {
  assert.equal(gaps.countFreeGaps([], [{ start: 600, end: 660 }, { start: 780, end: 840 }]), 0);
});

test("countFreeGaps: pausa do almoço (janelas separadas) não vira buraco", () => {
  const split = [{ start: 540, end: 720 }, { start: 780, end: 1140 }];
  // Sem atendimento: nada. Com um de manhã e um à tarde, só os trechos
  // livres dentro das janelas entre eles contam (11h–12h e 13h–14h).
  assert.equal(gaps.countFreeGaps(split, []), 0);
  assert.equal(gaps.countFreeGaps(split, [{ start: 600, end: 660 }, { start: 840, end: 900 }]), 2);
});

test("firstFreeGap: primeiro buraco do dia, ou null sem buraco de verdade", () => {
  assert.deepEqual(gaps.firstFreeGap(day, [{ start: 540, end: 600 }, { start: 780, end: 840 }]), { start: 600 });
  assert.equal(gaps.firstFreeGap(day, [{ start: 540, end: 1140 }]), null);
  assert.equal(gaps.firstFreeGap([], []), null);
});

test("computeWeekGaps: hoje com um atendimento só (14h30) não mostra buraco às 10h15", () => {
  const hours = [1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday, professional_member_id: null, start_time: "09:00:00", end_time: "18:00:00",
  }));
  const weekStart = new Date(2026, 11, 28); // segunda 28/12/2026
  const now = new Date("2026-12-31T13:15:00Z"); // qui 31/12, 10h15 em Brasília
  const appts = [
    { scheduled_start: "2026-12-31T17:30:00Z", scheduled_end: "2026-12-31T18:30:00Z" }, // 14h30–15h30
  ];
  const thu = gaps.computeWeekGaps(hours, appts, [], weekStart, 60, now).find((d) => d.dateStr === "2026-12-31");
  assert.deepEqual(thu, { dateStr: "2026-12-31", gaps: 0, firstGap: null });
});

test("computeWeekGaps: atendimento já passado hoje ancora o buraco que resta", () => {
  const hours = [1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday, professional_member_id: null, start_time: "09:00:00", end_time: "18:00:00",
  }));
  const weekStart = new Date(2026, 11, 28);
  const now = new Date("2026-12-31T13:15:00Z"); // 10h15 em Brasília
  const appts = [
    { scheduled_start: "2026-12-31T11:00:00Z", scheduled_end: "2026-12-31T12:00:00Z" }, // 08h–09h, já foi
    { scheduled_start: "2026-12-31T17:30:00Z", scheduled_end: "2026-12-31T18:30:00Z" }, // 14h30–15h30
  ];
  const thu = gaps.computeWeekGaps(hours, appts, [], weekStart, 60, now).find((d) => d.dateStr === "2026-12-31");
  assert.deepEqual(thu, { dateStr: "2026-12-31", gaps: 1, firstGap: "10:15" });
});

// --- Item 7: resumo da manhã -------------------------------------------------
test("shouldShowMorning: só aparece quando há algo a mostrar", () => {
  const none = { appointmentsToday: 0, pendingCount: 0, birthdaysToday: 0, firstGap: null };
  assert.equal(morning.shouldShowMorning(none), false);
  assert.equal(morning.shouldShowMorning({ ...none, appointmentsToday: 1 }), true);
  assert.equal(morning.shouldShowMorning({ ...none, pendingCount: 1 }), true);
  assert.equal(morning.shouldShowMorning({ ...none, birthdaysToday: 1 }), true);
  assert.equal(morning.shouldShowMorning({ ...none, firstGap: "14:00" }), true);
});
