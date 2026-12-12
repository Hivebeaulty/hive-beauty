// Onda 3, item 1 — Reativação de sumidas: seleção da mais urgente, horário
// vazio sugerido, mensagem por template (sem LLM, sem desconto) e registro
// para não repetir a mesma sugestão.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./load-ts.cjs");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const reactivation = load(path.join(root, "lib/hive/reactivation.ts"));
const rel = load(path.join(root, "lib/hive/relationship.ts"));
const rebooking = load(path.join(root, "lib/hive/rebooking.ts"));

// Sexta, 11/12/2026, 12h (America/Sao_Paulo).
const NOW = new Date("2026-12-11T12:00:00-03:00");
const D = 86400000;
const iso = (daysAgo) => new Date(NOW.getTime() - daysAgo * D).toISOString();

function input(id, name, visitDaysAgo, opts = {}) {
  return {
    id,
    name,
    phoneNormalized: opts.phone ?? "5531999999999",
    lastServiceId: opts.serviceId ?? "svc-1",
    lastServiceName: opts.serviceName ?? "Manutenção",
    hasFutureAppointment: opts.future ?? false,
    rel: rel.computeClientRelationship(visitDaysAgo.map(iso), NOW),
  };
}

const GAPS = [
  { dateStr: "2026-12-11", firstGap: "14:00", gaps: [{ start: 840, end: 1140 }] },
  { dateStr: "2026-12-12", firstGap: "09:00", gaps: [{ start: 540, end: 720 }] },
];

test("urgência: dias além do retorno esperado; sem histórico, null", () => {
  // Ritmo de 28 dias, última visita há 47 dias: 19 dias além do esperado.
  const ana = rel.computeClientRelationship([iso(103), iso(75), iso(47)], NOW);
  assert.equal(reactivation.urgencyDays(ana), 19);
  // Dentro do ritmo: urgência <= 0.
  const emDia = rel.computeClientRelationship([iso(56), iso(28), iso(10)], NOW);
  assert.ok(reactivation.urgencyDays(emDia) <= 0);
  // 1 visita: sem histórico suficiente, null.
  const uma = rel.computeClientRelationship([iso(90)], NOW);
  assert.equal(reactivation.urgencyDays(uma), null);
  // Nenhuma visita: null.
  assert.equal(reactivation.urgencyDays(rel.computeClientRelationship([], NOW)), null);
});

test("a mais urgente vem primeiro; sem histórico ou com agendamento futuro, sem sugestão", () => {
  const ana = input("ana", "Ana Silva", [103, 75, 47]); // urgência 19
  const bia = input("bia", "Bia Souza", [88, 74, 60], { serviceName: "Aplicação" }); // ritmo 14, urgência 46
  const carla = input("carla", "Carla Dias", [90]); // 1 visita: sem sugestão
  const duda = input("duda", "Duda Lima", [100, 70, 40], { future: true }); // tem agendamento futuro
  const out = reactivation.buildReactivationSuggestions([ana, bia, carla, duda], GAPS, NOW);
  assert.deepEqual(
    out.map((s) => s.clientId),
    ["bia", "ana"]
  );
  assert.equal(out[0].urgencyDays, 46);
  assert.equal(out[1].urgencyDays, 19);
});

test("o horário oferecido é o primeiro buraco livre (>= 60 min); sem buraco, sem sugestão", () => {
  const ana = input("ana", "Ana Silva", [103, 75, 47]);
  const out = reactivation.buildReactivationSuggestions([ana], GAPS, NOW);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].slot, { dateStr: "2026-12-11", time: "14:00" });
  assert.equal(reactivation.buildReactivationSuggestions([ana], [], NOW).length, 0);
  assert.equal(
    reactivation.buildReactivationSuggestions([ana], [{ dateStr: "2026-12-11", firstGap: null, gaps: [] }], NOW).length,
    0
  );
});

test("a mensagem usa template com os dados reais: nome, dias, serviço e horário — sem desconto", () => {
  const ana = input("ana", "Ana Silva", [103, 75, 47]);
  const [s] = reactivation.buildReactivationSuggestions([ana], GAPS, NOW);
  assert.match(s.messageText, /Oi, Ana!/);
  assert.match(s.messageText, /há 47 dias/);
  assert.match(s.messageText, /Manutenção/);
  assert.match(s.messageText, /sexta-feira, 11\/12 às 14h/);
  assert.doesNotMatch(s.messageText.toLowerCase(), /desconto|promo|oferta|% off/);
  assert.match(reactivation.suggestionLine(s), /^Chame a Ana: faz 47 dias, ela fazia Manutenção a cada 28 dias\. Ofereça /);
  assert.match(reactivation.slotLabel(s.slot), /11\/12 às 14h/);
});

test("descartada ou enviada some; aprovada reaparece com o texto para confirmar o envio", () => {
  const slot = { dateStr: "2026-12-11", time: "14:00" };
  const rows = [
    { id: "r1", client_id: "ana", suggested_date: "2026-12-11", suggested_time: "14:00", service_name: "Manutenção", message_text: "Oi, Ana!", status: "descartada" },
    { id: "r2", client_id: "bia", suggested_date: "2026-12-11", suggested_time: "14:00", service_name: "Aplicação", message_text: "Oi, Bia!", status: "enviada" },
    { id: "r3", client_id: "carla", suggested_date: "2026-12-11", suggested_time: "14:00", service_name: "Manutenção", message_text: "Oi, Carla!", status: "aprovada" },
  ];
  assert.equal(reactivation.isSuppressedSuggestion(reactivation.findExistingSuggestion(rows, "ana", slot)), true);
  assert.equal(reactivation.isSuppressedSuggestion(reactivation.findExistingSuggestion(rows, "bia", slot)), true);
  assert.equal(reactivation.isSuppressedSuggestion(reactivation.findExistingSuggestion(rows, "carla", slot)), false);
  assert.equal(reactivation.isSuppressedSuggestion(reactivation.findExistingSuggestion(rows, "duda", slot)), false);
  assert.equal(reactivation.isSuppressedSuggestion(null), false);
  assert.equal(reactivation.findExistingSuggestion(rows, "carla", slot).id, "r3");
  // Outro horário não é a mesma sugestão.
  assert.equal(reactivation.findExistingSuggestion(rows, "ana", { dateStr: "2026-12-12", time: "09:00" }), null);
});

test("a chave de idempotência do envio é determinística por sugestão", () => {
  assert.equal(reactivation.reactivationSendKey("abc"), "reactivation:abc");
  assert.equal(reactivation.reactivationSendKey("abc"), reactivation.reactivationSendKey("abc"));
  assert.notEqual(reactivation.reactivationSendKey("abc"), reactivation.reactivationSendKey("def"));
});

test("Início: a sugestão da sumida mais urgente aparece dentro do card Relacionamento", () => {
  const page = read("app/(app)/inicio/page.tsx");
  assert.match(page, /Sugestão de reativação/);
  assert.match(page, /<ReactivationSuggestionCard/);
  assert.match(page, /buildReactivationSuggestions/);
  assert.match(page, /reactivation\.suggestion/);
});

test("Clientes: a sugestão aparece embaixo de cada sumida, com aprovar/descartar", () => {
  const page = read("app/(app)/clientes/page.tsx");
  assert.match(page, /reactivationByClient/);
  assert.match(page, /<ReactivationSuggestionCard/);
  assert.match(page, /view === "sumidas"/);
});

test("o componente de sugestão mostra o texto exato antes de enviar e registra a decisão", () => {
  const comp = read("components/reactivation-suggestion.tsx");
  assert.match(comp, /Mensagem para enviar — revise antes de confirmar/);
  assert.match(comp, /Enviar no WhatsApp/);
  assert.match(comp, /wa_send_message/);
  assert.match(comp, /reactivation_suggestions/);
  assert.match(comp, /reactivationSendKey/);
  assert.match(comp, /descartada/);
  assert.match(comp, /status: "enviada"/);
});

test("migration 0063: tabela fechada, upsert por cliente+horário, sem desconto em lugar nenhum", () => {
  const sql = read("supabase/migrations/0063_onda3_reativacao.sql");
  assert.match(sql, /create table if not exists reactivation_suggestions/);
  assert.match(sql, /alter table reactivation_suggestions enable row level security/);
  assert.match(sql, /is_company_member\(company_id\)/);
  assert.match(sql, /create unique index if not exists reactivation_suggestions_client_slot_uidx/);
  assert.match(sql, /on reactivation_suggestions \(client_id, suggested_date, suggested_time\)/);
  assert.match(sql, /check \(status in \('aprovada', 'enviada', 'descartada'\)\)/);
  assert.doesNotMatch(sql.toLowerCase(), /desconto/);
  // Nada de função de envio automática: a mensagem só sai da tela, após aprovação.
  assert.doesNotMatch(sql, /wa_send_message|pg_cron/);
});

test("nada de desconto, tela nova ou envio automático no código da sprint", () => {
  // O comentário em reactivation.ts menciona a palavra ao dizer que NÃO há
  // desconto — por isso o teste tira os comentários antes de procurar.
  const stripComments = (src) => src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const files = [
    "lib/hive/reactivation.ts",
    "components/reactivation-suggestion.tsx",
    "app/(app)/inicio/page.tsx",
    "app/(app)/clientes/page.tsx",
    "lib/hive/push-alerts.ts",
    "supabase/functions/push-appointment-alerts/index.ts",
  ];
  for (const f of files) {
    const src = stripComments(read(f));
    assert.doesNotMatch(src.toLowerCase(), /desconto/, f);
  }
  assert.doesNotMatch(read("app/(app)/inicio/page.tsx"), /href="\/reativacao/);
  assert.doesNotMatch(read("components/reactivation-suggestion.tsx"), /setInterval|setTimeout/);
});

// --- Correção do "a cada 1 dias" (11/12/2026) ----------------------------
// Ritmo só é afirmado com 3+ visitas (2+ intervalos). Um único intervalo
// (2 visitas) não é ritmo — e "1 dias" nem existe em português.

test("ritmo: plural certo (1 dia / 2 dias) e só afirmado com 3+ visitas", () => {
  assert.equal(rel.daysLabel(1), "1 dia");
  assert.equal(rel.daysLabel(2), "2 dias");
  assert.equal(rel.daysLabel(28), "28 dias");
  // 2 visitas = 1 único intervalo: média existe, ritmo NÃO é afirmável.
  const duas = rel.computeClientRelationship([iso(58), iso(57)], NOW);
  assert.equal(duas.avgIntervalDays, 1);
  assert.equal(duas.hasReliableRhythm, false);
  assert.equal(rel.rhythmLabel(duas), null);
  // 3 visitas = 2 intervalos: ritmo afirmável.
  const tres = rel.computeClientRelationship([iso(103), iso(75), iso(47)], NOW);
  assert.equal(tres.hasReliableRhythm, true);
  assert.equal(rel.rhythmLabel(tres), "a cada 28 dias");
  // 3 visitas com intervalo de 1 dia: ritmo afirmável, plural certo.
  const diario = rel.computeClientRelationship([iso(3), iso(2), iso(1)], NOW);
  assert.equal(diario.avgIntervalDays, 1);
  assert.equal(rel.rhythmLabel(diario), "a cada 1 dia");
  // 1 visita ou nenhuma: sem ritmo.
  assert.equal(rel.computeClientRelationship([iso(90)], NOW).hasReliableRhythm, false);
  assert.equal(rel.computeClientRelationship([], NOW).hasReliableRhythm, false);
  assert.equal(rel.rhythmLabel(rel.computeClientRelationship([iso(90)], NOW)), null);
});

test("a linha da sugestão não afirma ritmo com histórico fraco (o caso da Dienefa)", () => {
  // Dienefa: 2 visitas com 1 dia entre elas, última há 57 dias. A sugestão
  // continua válida (ela está sumida), mas sem inventar ritmo.
  const dienefa = input("dienefa", "Dienefa", [58, 57]);
  const [s] = reactivation.buildReactivationSuggestions([dienefa], GAPS, NOW);
  assert.equal(s.hasReliableRhythm, false);
  assert.equal(
    reactivation.suggestionLine(s),
    "Chame a Dienefa: faz 57 dias desde a última visita. Ofereça sex, 11/12 às 14h."
  );
  assert.doesNotMatch(reactivation.suggestionLine(s), /a cada/);
  assert.doesNotMatch(reactivation.suggestionLine(s), /1 dias/);
  // Com 3 visitas, o ritmo aparece — e a mensagem continua sem desconto.
  const ana = input("ana", "Ana Silva", [103, 75, 47]);
  const [sa] = reactivation.buildReactivationSuggestions([ana], GAPS, NOW);
  assert.equal(sa.hasReliableRhythm, true);
  assert.match(reactivation.suggestionLine(sa), /ela fazia Manutenção a cada 28 dias/);
  // Plural de 1 dia na linha, com ritmo afirmável e sem serviço nomeado.
  const direta = {
    clientName: "Ana Silva",
    serviceName: null,
    avgIntervalDays: 1,
    daysSinceLastVisit: 1,
    hasReliableRhythm: true,
    slot: { dateStr: "2026-12-11", time: "14:00" },
  };
  assert.equal(
    reactivation.suggestionLine(direta),
    "Chame a Ana: faz 1 dia, ela voltava a cada 1 dia. Ofereça sex, 11/12 às 14h."
  );
});

test("reagendamento: a sugestão carrega se o ritmo é afirmável", () => {
  const v = (d) => `${d}T17:30:00Z`;
  const nowNov26 = new Date("2026-11-26T18:00:00Z");
  const tres = rebooking.suggestNextVisit([v("2026-10-01"), v("2026-10-29"), v("2026-11-26")], nowNov26);
  assert.equal(tres.hasReliableRhythm, true);
  const duas = rebooking.suggestNextVisit([v("2026-09-01"), v("2026-09-29")], new Date("2026-12-11T15:00:00Z"));
  assert.equal(duas.hasReliableRhythm, false);
});

test("ritmo afirmado só via helper e só com ritmo confiável — em todo o código", () => {
  const stripComments = (src) => src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const files = [
    "lib/hive/reactivation.ts",
    "lib/hive/rebooking.ts",
    "lib/hive/relationship.ts",
    "app/(app)/agenda/[id]/page.tsx",
    "app/(app)/inicio/page.tsx",
    "app/(app)/clientes/[id]/page.tsx",
    "app/(app)/clientes/page.tsx",
    "lib/hive/clients-data.ts",
  ];
  for (const f of files) {
    const src = stripComments(read(f));
    // Ninguém monta "a cada ${...} dias" na mão — só o helper, via daysLabel.
    assert.doesNotMatch(src, /a cada \$\{[^}]*\} dias/, f);
    // Nem "a cada 1 dias" em nenhum outro formato.
    assert.doesNotMatch(src, /a cada 1 dias/, f);
  }
  // As telas que mostram ritmo consultam o portão de confiabilidade.
  assert.match(read("app/(app)/agenda/[id]/page.tsx"), /hasReliableRhythm/);
  assert.match(read("app/(app)/inicio/page.tsx"), /hasReliableRhythm/);
  assert.match(read("app/(app)/clientes/[id]/page.tsx"), /rhythmLabel/);
});

test("sem ritmo confiável, nenhuma tela afirma padrão nem estimativa", () => {
  // Ficha: estimativa e "fora do padrão" só atrás do portão de confiabilidade;
  // sem ritmo, o texto neutro é "Há N dias sem voltar".
  const ficha = read("app/(app)/clientes/[id]/page.tsx");
  assert.match(ficha, /hasReliableRhythm && \(/);
  assert.match(ficha, /daysWithoutReturnLabel/);
  // Lista de clientes: o título do alerta também respeita o portão.
  const lista = read("app/(app)/clientes/page.tsx");
  assert.match(lista, /hasReliableRhythm/);
  assert.match(lista, /daysWithoutReturnLabel/);
});

test("cartão da cliente na lista navega no primeiro clique (âncora block)", () => {
  // Âncora inline em volta do cartão fragmenta a área clicável e o toque
  // nas bordas se perde; block faz o cartão inteiro ser o link. Os botões
  // Aprovar/Descartar ficam fora do link, na sugestão abaixo do cartão.
  const lista = read("app/(app)/clientes/page.tsx");
  assert.match(lista, /<Link href=\{`\/clientes\/\$\{c\.id\}`\} className="block">/);
});
