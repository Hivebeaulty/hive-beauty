// Agendamento pelo link com janela colada (30/12/2026): lógica pura +
// conferência de que a migration 0066 espelha a mesma regra no servidor.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./load-ts.cjs");
const bw = load("lib/hive/booking-window.ts");
const msg = load("lib/hive/booking-link-message.ts");

// Expediente 8h–18h; atendimentos das 10h e 11h (exemplo do Patrick).
const windows = [{ start: 8 * 60, end: 18 * 60 }];
const appts = [
  { start: 10 * 60, end: 11 * 60 },
  { start: 11 * 60, end: 12 * 60 },
];

test("janela colada: 9h liberado (encosta nas 10h), 7h/8h não (buraco)", () => {
  const r = bw.computeLinkSlots({
    windows,
    appointments: appts,
    blocked: [],
    durationMinutes: 60,
    canRequestMorning: true,
  });
  assert.deepEqual(r.direct, ["09:00", "12:00"]);
  assert.equal(r.emptyDay, false);
  assert.deepEqual(r.morningRequest, []);
});

test("janela colada com serviço de 45 min: encosta no início e no fim", () => {
  const r = bw.computeLinkSlots({
    windows,
    appointments: appts,
    blocked: [],
    durationMinutes: 45,
    canRequestMorning: true,
  });
  assert.deepEqual(r.direct, ["09:15", "12:00"]);
});

test("fora do expediente nunca é oferecido", () => {
  const r = bw.computeLinkSlots({
    windows: [{ start: 9 * 60, end: 12 * 60 }],
    appointments: [{ start: 9 * 60, end: 10 * 60 }],
    blocked: [],
    durationMinutes: 60,
    canRequestMorning: true,
  });
  // 8h encostaria, mas está fora do expediente; só o das 10h.
  assert.deepEqual(r.direct, ["10:00"]);
});

test("bloqueio ocupa e não ancora; horário colado bloqueado some", () => {
  const r = bw.computeLinkSlots({
    windows,
    appointments: appts,
    blocked: [{ start: 12 * 60, end: 13 * 60 }],
    durationMinutes: 60,
    canRequestMorning: true,
  });
  assert.deepEqual(r.direct, ["09:00"]);
});

test("pedido aguardando aprovação reserva (ocupa) mas não ancora", () => {
  const pending = { start: 12 * 60, end: 13 * 60 };
  const r = bw.computeLinkSlots({
    windows,
    appointments: [...appts, pending],
    blocked: [],
    durationMinutes: 60,
    anchors: appts,
    canRequestMorning: true,
  });
  // 12h está reservado; 13h encostaria no pedido, não em atendimento real.
  assert.deepEqual(r.direct, ["09:00"]);
});

test("dia vazio: nada direto; tarde é solicitação e manhã só de quem pode", () => {
  const habilitada = bw.computeLinkSlots({
    windows,
    appointments: [],
    blocked: [],
    durationMinutes: 60,
    canRequestMorning: true,
  });
  assert.equal(habilitada.emptyDay, true);
  assert.deepEqual(habilitada.direct, []);
  assert.equal(habilitada.emptyDayRequest[0], "12:00");
  assert.equal(habilitada.emptyDayRequest.at(-1), "17:00");
  assert.equal(habilitada.morningRequest[0], "08:00");
  // Manhã = começa antes das 12h (mesma definição do servidor).
  assert.equal(habilitada.morningRequest.at(-1), "11:45");

  const naoHabilitada = bw.computeLinkSlots({
    windows,
    appointments: [],
    blocked: [],
    durationMinutes: 60,
    canRequestMorning: false,
  });
  assert.deepEqual(naoHabilitada.morningRequest, []);
  assert.deepEqual(naoHabilitada.direct, []);
  assert.equal(naoHabilitada.emptyDayRequest[0], "12:00");
});

test("dia vazio com bloqueio à tarde: bloqueio sai da grade", () => {
  const r = bw.computeLinkSlots({
    windows,
    appointments: [],
    blocked: [{ start: 14 * 60, end: 15 * 60 }],
    durationMinutes: 60,
    canRequestMorning: false,
  });
  assert.ok(!r.emptyDayRequest.includes("14:00"));
  assert.ok(r.emptyDayRequest.includes("13:00"));
  assert.ok(r.emptyDayRequest.includes("15:00"));
});

test("quem marca direto: habilitada ativa o link mesmo com a chave geral desligada", () => {
  assert.equal(bw.canBookDirectly({ masterEnabled: true, mode: "todas", clientAllowed: false, rebookingGrant: false }), true);
  assert.equal(bw.canBookDirectly({ masterEnabled: false, mode: "todas", clientAllowed: true, rebookingGrant: false }), true);
  assert.equal(bw.canBookDirectly({ masterEnabled: false, mode: "habilitadas", clientAllowed: true, rebookingGrant: false }), true);
  assert.equal(bw.canBookDirectly({ masterEnabled: false, mode: "todas", clientAllowed: false, rebookingGrant: true }), true);
  assert.equal(bw.canBookDirectly({ masterEnabled: false, mode: "todas", clientAllowed: false, rebookingGrant: false }), false);
  assert.equal(bw.canBookDirectly({ masterEnabled: true, mode: "habilitadas", clientAllowed: false, rebookingGrant: false }), false);
  // Sem chave geral, o link não abre para o público só porque existe habilitada.
  assert.equal(bw.canUseBookingLink({ masterEnabled: false, clientAllowed: false, rebookingGrant: false }), false);
  assert.equal(bw.canUseBookingLink({ masterEnabled: false, clientAllowed: true, rebookingGrant: false }), true);
  assert.equal(bw.canUseBookingLink({ masterEnabled: true, clientAllowed: false, rebookingGrant: false }), true);
});

test("textos novos: habilitação, remarcação e recusa levam o link", () => {
  const link = "https://sou-socia.vercel.app/agendar/abc";
  const enabled = msg.bookingEnabledMessage({ clientName: "Tainá Silva", companyName: "Studio X", link });
  assert.match(enabled, /Oi, Tainá!/);
  assert.match(enabled, /agendar seu horário sozinha/);
  assert.ok(enabled.includes(link));

  const rebook = msg.rebookingParagraph(`${link}?remarcar=token`);
  assert.match(rebook, /você mesma pode remarcar pelo link/);
  assert.ok(rebook.includes("remarcar=token"));

  const rejected = msg.bookingRejectedMessage({
    clientName: "Tainá Silva",
    whenLabel: "quarta-feira (07/01), às 09:00",
    link,
  });
  assert.match(rejected, /Não consegui confirmar/);
  assert.ok(rejected.includes(link));
});

test("migration 0066 espelha a regra no servidor", () => {
  const sql = fs.readFileSync(
    path.join(__dirname, "..", "supabase", "migrations", "0066_agendamento_link_janela.sql"),
    "utf8"
  );
  // modo + habilitação + status de aprovação (reserva pela exclusion constraint)
  assert.match(sql, /online_booking_mode text not null default 'todas'/);
  assert.match(sql, /online_booking_allowed boolean not null default false/);
  assert.match(sql, /add value if not exists 'aguardando_aprovacao'/);
  // janela colada: encosta no fim ou no início de atendimento real
  assert.match(sql, /a\.scheduled_end = p_start or a\.scheduled_start = p_end/);
  // dia vazio abre à tarde; manhã só solicitação de quem marca direto
  assert.match(sql, /v_start_local < time '12:00'/);
  assert.match(sql, /p_request_morning/);
  // remarcação pós-cancelamento: token de uso único consumido na marcação
  assert.match(sql, /create table if not exists public\.rebooking_grants/);
  assert.match(sql, /used_at = now\(\), used_appointment_id = v_appt_id/);
  // textos espelhados
  assert.match(sql, /Agora você pode agendar seu horário sozinha/);
  assert.match(sql, /você mesma pode remarcar pelo link/);
  assert.match(sql, /Não consegui confirmar o horário que você pediu pelo link/);
  // aprovação/recusa só para membro autenticado
  assert.match(sql, /grant execute on function public\.decide_booking_request\(uuid, boolean\) to authenticated/);
});
