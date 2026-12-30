// Início — janela única de agendamentos (lib/hive/inicio-window.ts) e buracos
// de duas semanas com uma leitura (lib/hive/gaps.ts).
// Prova de equivalência: cada recorte derivado é comparado com o filtro que a
// consulta antiga aplicava no banco, sobre as mesmas linhas — inclusive nas
// bordas (início/fim inclusivo ou exclusivo) e em todos os status.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load-ts.cjs");
const w = load("lib/hive/inicio-window.ts");
const gaps = load("lib/hive/gaps.ts");
const forecast = load("lib/hive/forecast.ts");

// Cenário fixo: quarta 30/12/2026, 13h40 em Brasília (16h40 UTC).
const now = new Date("2026-12-30T16:40:00Z");
const opts = {
  dayStartISO: "2026-12-30T03:00:00.000Z", // meia-noite local (Brasília)
  dayEndISO: "2026-12-31T03:00:00.000Z",
  forecastFromISO: "2026-12-01T00:00:00-03:00",
  forecastToISO: "2027-01-03T23:59:59.999-03:00", // domingo da semana, virando o mês
  upcomingFromISO: now.toISOString(),
  upcomingToISO: new Date(now.getTime() + 7 * 86400000).toISOString(),
  futureFromISO: "2026-12-30T03:00:00.000Z", // hoje em Brasília
};

let seq = 0;
const row = (start, status, extra = {}) => ({
  id: `a${++seq}`,
  client_id: extra.client_id ?? `c${seq}`,
  service_id: "s1",
  scheduled_start: start,
  scheduled_end: new Date(Date.parse(start) + 3600000).toISOString(),
  status,
  price: extra.price ?? 100,
  clients: { name: "Cliente" },
  services: { name: "Serviço" },
});

const rows = [
  row("2026-11-20T13:00:00Z", "concluido"), // antes da janela de previsão
  row("2026-12-01T03:00:00Z", "concluido"), // borda inicial da previsão (inclusiva)
  row("2026-12-29T13:00:00Z", "concluido"),
  row("2026-12-30T03:00:00Z", "agendado"), // borda inicial de hoje/futuro (inclusiva)
  row("2026-12-30T12:00:00Z", "confirmado"), // hoje, já passou do relógio
  row("2026-12-30T16:40:00Z", "agendado"), // exatamente agora: não é "próximo"
  row("2026-12-30T18:00:00Z", "agendado"), // próximo
  row("2026-12-30T20:00:00Z", "cancelado"),
  row("2026-12-30T21:00:00Z", "nao_compareceu"),
  row("2026-12-31T03:00:00Z", "confirmado"), // borda final de hoje (exclusiva)
  row("2027-01-03T23:59:59.999-03:00", "agendado"), // borda final da previsão (inclusiva)
  row("2027-01-04T03:00:00Z", "agendado"), // depois da previsão, ainda próximo? não: > 7 dias
  row("2027-01-06T16:40:00Z", "confirmado"), // exatamente agora+7d: não é "próximo"
  row("2027-03-15T13:00:00Z", "agendado", { client_id: "c-futura" }), // futuro distante
  row("2026-12-30T19:00:00Z", "em_atendimento"),
];
const futureBeyond = [{ client_id: "c-futura" }, { client_id: "c-so-alem" }];

// --- Filtros antigos, como o banco aplicava --------------------------------
const oldToday = rows.filter((r) => r.scheduled_start >= opts.dayStartISO && r.scheduled_start < opts.dayEndISO);
const oldForecast = rows
  .filter(
    (r) =>
      forecast.FORECAST_STATUSES.includes(r.status) &&
      Date.parse(r.scheduled_start) >= Date.parse(opts.forecastFromISO) &&
      Date.parse(r.scheduled_start) <= Date.parse(opts.forecastToISO)
  )
  .map((r) => ({ price: r.price, status: r.status, scheduled_start: r.scheduled_start }));
const oldUpcoming = rows.filter(
  (r) =>
    ["agendado", "confirmado"].includes(r.status) &&
    Date.parse(r.scheduled_start) > Date.parse(opts.upcomingFromISO) &&
    Date.parse(r.scheduled_start) < Date.parse(opts.upcomingToISO)
).length;
const oldFutureBooked = new Set([
  ...rows
    .filter((r) => ["agendado", "confirmado"].includes(r.status) && Date.parse(r.scheduled_start) >= Date.parse(opts.futureFromISO))
    .map((r) => r.client_id),
  ...futureBeyond.map((a) => a.client_id),
]);
const oldGaps = rows
  .filter((r) => r.status !== "cancelado" && r.status !== "nao_compareceu")
  .map((r) => ({ scheduled_start: r.scheduled_start, scheduled_end: r.scheduled_end }));

test("janela única cobre todos os limites", () => {
  const win = w.inicioAppointmentsWindow([opts.forecastFromISO, opts.dayStartISO, opts.forecastToISO, opts.upcomingToISO]);
  assert.equal(Date.parse(win.from), Date.parse(opts.forecastFromISO));
  assert.equal(Date.parse(win.to), Date.parse(opts.upcomingToISO));
});

test("recortes derivados = filtros antigos, linha a linha", () => {
  const d = w.deriveInicioAppointments(rows, futureBeyond, opts);
  assert.deepEqual(d.todayAppointments.map((r) => r.id), oldToday.map((r) => r.id));
  assert.deepEqual(d.forecastRows, oldForecast);
  assert.equal(d.upcomingCount, oldUpcoming);
  assert.deepEqual([...d.futureBooked].sort(), [...oldFutureBooked].sort());
  assert.deepEqual(d.gapAppointments, oldGaps);
});

test("previsão calculada da janela = previsão das linhas antigas", () => {
  const d = w.deriveInicioAppointments(rows, futureBeyond, opts);
  for (const [start, end] of [["2026-12-30", "2026-12-30"], ["2026-12-28", "2027-01-03"], ["2026-12-01", "2026-12-31"]]) {
    assert.deepEqual(forecast.forecastFor(d.forecastRows, start, end), forecast.forecastFor(oldForecast, start, end));
  }
});

test("clientes ativas da lista já carregada = contagem antiga (60 dias, date)", () => {
  const clients = [
    { last_visit_at: "2026-10-31" }, // borda: exatamente 60 dias antes de 30/12
    { last_visit_at: "2026-10-30" },
    { last_visit_at: "2026-12-29" },
    { last_visit_at: null },
    {},
  ];
  assert.equal(w.countActiveClients(clients, "2026-10-31"), 2);
});

// --- Buracos: superconjunto de 14 dias = semana a semana --------------------
const hours = [1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday,
  professional_member_id: null,
  start_time: "09:00:00",
  end_time: "18:00:00",
}));
const weekStart = new Date(2026, 11, 28); // segunda 28/12/2026 (local)
const nextWeekStart = new Date(2027, 0, 4);
const gapAppts = [
  { scheduled_start: "2026-12-30T13:00:00Z", scheduled_end: "2026-12-30T14:00:00Z" }, // qua 10h-11h Brasília
  { scheduled_start: "2027-01-05T16:00:00Z", scheduled_end: "2027-01-05T17:00:00Z" }, // semana seguinte
  { scheduled_start: "2026-12-20T13:00:00Z", scheduled_end: "2026-12-20T14:00:00Z" }, // fora das duas semanas
];
const gapBlocks = [
  { start_at: "2026-12-31T12:00:00Z", end_at: "2027-01-01T12:00:00Z" }, // cruza a virada do dia/ano
  { start_at: "2027-01-06T12:00:00Z", end_at: "2027-01-06T15:00:00Z" },
  { start_at: "2026-12-01T12:00:00Z", end_at: "2026-12-02T12:00:00Z" }, // fora
];

test("computeWeekGaps com 14 dias = computeWeekGaps só com a semana", () => {
  const bounds1 = gaps.gapsRangeBounds(weekStart, 1);
  const bounds2 = gaps.gapsRangeBounds(nextWeekStart, 1);
  const inWeek = (a, b) => Date.parse(a.scheduled_start) >= Date.parse(b.from) && Date.parse(a.scheduled_start) <= Date.parse(b.to);
  const blockInWeek = (bl, b) => Date.parse(bl.start_at) < Date.parse(b.to) && Date.parse(bl.end_at) > Date.parse(b.from);

  for (const [start, bounds] of [[weekStart, bounds1], [nextWeekStart, bounds2]]) {
    const superset = gaps.computeWeekGaps(hours, gapAppts, gapBlocks, start, 60, now);
    const onlyWeek = gaps.computeWeekGaps(
      hours,
      gapAppts.filter((a) => inWeek(a, bounds)),
      gapBlocks.filter((bl) => blockInWeek(bl, bounds)),
      start,
      60,
      now
    );
    assert.deepEqual(superset, onlyWeek);
  }
});

test("gapsRangeBounds de 2 semanas cobre as duas semanas", () => {
  const two = gaps.gapsRangeBounds(weekStart, 2);
  assert.equal(two.from, gaps.gapsRangeBounds(weekStart, 1).from);
  assert.equal(two.to, gaps.gapsRangeBounds(nextWeekStart, 1).to);
});
