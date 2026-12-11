// Onda 1 — sinal via Pix, cobrança e grade pública: lógica pura.
// Regra do sinal espelhada em whatsapp_private.deposit_for (migration 0060);
// parágrafo do sinal espelhado em whatsapp_private.deposit_paragraph.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load-ts.cjs");
const deposit = load("lib/hive/deposit.ts");
const charge = load("lib/hive/charge-message.ts");
const schedule = load("lib/hive/schedule.ts");
const { formatMoney } = load("lib/hive/format.ts");

const base = { enabled: true, percent: 30, newClientsOnly: true, minPrice: null, minDuration: null };

test("depositFor: desligado nunca pede sinal", () => {
  assert.deepEqual(deposit.depositFor({ ...base, enabled: false }, { isNewClient: true, price: 200, durationMinutes: 90 }), {
    required: false, amount: 0,
  });
});

test("depositFor: cliente nova paga 30% do serviço", () => {
  assert.deepEqual(deposit.depositFor(base, { isNewClient: true, price: 200, durationMinutes: 60 }), {
    required: true, amount: 60,
  });
});

test("depositFor: cliente que já voltou não paga quando só-novas está ligado", () => {
  assert.deepEqual(deposit.depositFor(base, { isNewClient: false, price: 200, durationMinutes: 60 }), {
    required: false, amount: 0,
  });
  assert.deepEqual(
    deposit.depositFor({ ...base, newClientsOnly: false }, { isNewClient: false, price: 200, durationMinutes: 60 }),
    { required: true, amount: 60 }
  );
});

test("depositFor: mínimos de preço e duração", () => {
  assert.deepEqual(
    deposit.depositFor({ ...base, minPrice: 150 }, { isNewClient: true, price: 90, durationMinutes: 120 }),
    { required: false, amount: 0 }
  );
  assert.deepEqual(
    deposit.depositFor({ ...base, minPrice: 150 }, { isNewClient: true, price: 150, durationMinutes: 30 }),
    { required: true, amount: 45 }
  );
  assert.deepEqual(
    deposit.depositFor({ ...base, minDuration: 90 }, { isNewClient: true, price: 300, durationMinutes: 60 }),
    { required: false, amount: 0 }
  );
  assert.deepEqual(
    deposit.depositFor({ ...base, minDuration: 90 }, { isNewClient: true, price: 300, durationMinutes: 90 }),
    { required: true, amount: 90 }
  );
});

test("depositFor: percentual limitado e arredondado por linha", () => {
  assert.deepEqual(deposit.depositFor({ ...base, percent: 150 }, { isNewClient: true, price: 100, durationMinutes: 60 }), {
    required: true, amount: 100,
  });
  assert.deepEqual(deposit.depositFor({ ...base, percent: 0 }, { isNewClient: true, price: 100, durationMinutes: 60 }), {
    required: true, amount: 1,
  });
  // 99,99 x 30% = 29,997 -> R$ 30,00
  assert.deepEqual(deposit.depositFor(base, { isNewClient: true, price: 99.99, durationMinutes: 60 }), {
    required: true, amount: 30,
  });
  assert.deepEqual(deposit.depositFor(base, { isNewClient: true, price: 0, durationMinutes: 60 }), {
    required: false, amount: 0,
  });
});

test("depositParagraph: com chave e política da empresa", () => {
  assert.equal(
    deposit.depositParagraph({ amount: 60, pixKey: "contato@studio.com", policy: "Sinal não devolvido após 12h." }),
    "Para confirmar seu horário, envie o sinal de " + formatMoney(60) + " via Pix (chave: contato@studio.com).\nSinal não devolvido após 12h."
  );
});

test("depositParagraph: sem chave e sem política usa o padrão", () => {
  assert.equal(
    deposit.depositParagraph({ amount: 27.5, pixKey: null, policy: null }),
    "Para confirmar seu horário, envie o sinal de " + formatMoney(27.5) + " via Pix.\n" + deposit.DEFAULT_CANCELLATION_POLICY
  );
  assert.equal(
    deposit.depositParagraph({ amount: 27.5, pixKey: "  ", policy: "   " }),
    "Para confirmar seu horário, envie o sinal de " + formatMoney(27.5) + " via Pix.\n" + deposit.DEFAULT_CANCELLATION_POLICY
  );
});

test("buildChargeMessage: valor, origem e Pix no texto", () => {
  assert.equal(
    charge.buildChargeMessage({
      clientName: "Tainá do Carmo",
      amount: 90,
      origin: "ref. atendimento de 16/10 — Manutenção",
      pixKey: "11999990000",
    }),
    "Oi, Tainá, tudo bem?\n\n" +
      "Passando para lembrar do valor de " + formatMoney(90) + " (ref. atendimento de 16/10 — Manutenção).\n" +
      "Você pode pagar via Pix, chave: 11999990000.\n\n" +
      "Qualquer dúvida, é só me chamar por aqui. Obrigada!"
  );
});

test("chargeSendKey: mesma pendência e mesmo dia não duplica; outro dia, sim", () => {
  const body = "cobrança";
  const d1 = new Date("2026-12-10T10:00:00-03:00");
  const d2 = new Date("2026-12-10T20:00:00-03:00");
  const d3 = new Date("2026-12-11T10:00:00-03:00");
  assert.equal(charge.chargeSendKey("pay-1", body, d1), charge.chargeSendKey("pay-1", body, d2));
  assert.notEqual(charge.chargeSendKey("pay-1", body, d1), charge.chargeSendKey("pay-1", body, d3));
  assert.notEqual(charge.chargeSendKey("pay-1", body, d1), charge.chargeSendKey("pay-2", body, d1));
});

test("buildDepositChargeMessage: sinal com serviço e política", () => {
  assert.equal(
    charge.buildDepositChargeMessage({
      clientName: "Ana Maria",
      amount: 54,
      serviceName: "Unha em gel",
      pixKey: "contato@studio.com",
      policy: null,
    }),
    "Oi, Ana, tudo bem?\n\n" +
      "Para confirmar seu horário de Unha em gel, envie o sinal de " + formatMoney(54) + " via Pix, chave: contato@studio.com.\n" +
      "Cancelamento gratuito até 24h antes. Depois disso, o sinal não é devolvido.\n\n" +
      "Qualquer dúvida, é só me chamar por aqui. Obrigada!"
  );
});

test("computeFreeSlots: serviço cabe na janela e desvia dos ocupados", () => {
  // seg–sex 09:00–19:00, ocupado 12:00–13:00, serviço de 60 min
  const slots = schedule.computeFreeSlots([{ start: 540, end: 1140 }], [{ start: 720, end: 780 }], 60);
  assert.deepEqual(slots.slice(0, 3), ["09:00", "09:15", "09:30"]);
  assert.ok(!slots.includes("11:15")); // 11:15 + 60 cruza o ocupado das 12:00
  assert.ok(slots.includes("11:00"));
  assert.ok(slots.includes("13:00"));
  assert.ok(slots.includes("18:00")); // 18:00 + 60 = 19:00, cabe
  assert.ok(!slots.includes("18:15"));
});

test("computeFreeSlots: almoço no meio vira duas janelas; sem janela, nada", () => {
  const slots = schedule.computeFreeSlots(
    [{ start: 540, end: 720 }, { start: 780, end: 1140 }],
    [],
    30
  );
  assert.ok(slots.includes("11:30")); // 11:30 + 30 = 12:00, cabe
  assert.ok(!slots.includes("11:45"));
  assert.ok(slots.includes("13:00"));
  assert.deepEqual(schedule.computeFreeSlots([], [], 60), []);
  assert.deepEqual(schedule.computeFreeSlots([{ start: 540, end: 1140 }], [], 0), []);
});
