// Push no celular das notificações do link (0068): texto do push, ligação na função de envio e
// regras da migration. O comportamento no banco (reserva uma vez só, sem aparelho não gasta,
// concorrência) é testado com Postgres real por supabase/tests/local/0068_local.sh.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const edge = read("supabase/functions/push-appointment-alerts/index.ts");
const sql = read("supabase/migrations/0068_push_notificacoes_link.sql");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

// Executa o trecho REAL do texto (linkNotificationPayload).
function loadPayload() {
  const { transpileModule, ModuleKind } = require("typescript");
  const body = edge.match(/export function linkNotificationPayload[\s\S]*?\n}\n/)[0];
  const js = transpileModule(body, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  const m = { exports: {} };
  new Function("exports", "module", js)(m.exports, m);
  return m.exports.linkNotificationPayload;
}
const payload = loadPayload();

test("push usa o título/corpo do sino e o toque abre /notificacoes", () => {
  assert.deepEqual(
    payload({
      id: "n1",
      title: "Pedido pelo link aguardando você",
      body: "Camila · Gel nas mãos pediu sexta-feira (02/01), às 14:00 pelo link. O horário está reservado: aprove ou recuse.",
    }),
    {
      title: "Pedido pelo link aguardando você",
      body: "Camila · Gel nas mãos pediu sexta-feira (02/01), às 14:00 pelo link. O horário está reservado: aprove ou recuse.",
      url: "/notificacoes",
      tag: "link-notification-n1",
    }
  );
  assert.equal(payload({ id: "n2", title: "Nova marcação pelo link", body: "x" }).url, "/notificacoes");
  assert.equal(payload({ id: "n3", title: "Remarcação pelo link", body: "x" }).tag, "link-notification-n3");
});

test("texto tratado: espaços, vazio e tamanho", () => {
  assert.equal(payload({ id: "n", title: "  Nova \n marcação  ", body: "  a   b " }).title, "Nova marcação");
  assert.equal(payload({ id: "n", title: "", body: "" }).title, "Nova notificação");
  assert.equal(payload({ id: "n", title: "x".repeat(200), body: "y".repeat(300) }).title.length, 80);
  assert.equal(payload({ id: "n", title: "x", body: "y".repeat(300) }).body.length, 200);
});

test("a função de envio reserva e envia sem derrubar os outros avisos", () => {
  assert.match(edge, /rpc\("push_claim_link_notifications"\)/);
  const section = edge.slice(edge.indexOf("// 1d)"), edge.indexOf("// 2) Aviso semanal"));
  assert.match(section, /try \{[\s\S]*push_claim_link_notifications[\s\S]*\} catch/);
  assert.match(section, /PGRST202/, "0068 ainda não aplicada: segue sem push do link");
  assert.match(section, /linkNotificationPayload\(/);
  assert.match(section, /pushTo\(/);
  assert.ok(edge.indexOf("push_claim_due_alerts") < edge.indexOf("push_claim_link_notifications"), "primeiro o aviso de atendimento");
  assert.match(edge, /link,/);
});

test("migration 0068: marca o enviado, uma vez só, sem apagar nada", () => {
  assert.match(code, /add column if not exists push_sent_at timestamptz/);
  assert.match(code, /n\.push_sent_at is null/);
  assert.match(code, /set push_sent_at = now\(\)/);
  assert.match(code, /for update of n skip locked/, "duas execuções não reservam a mesma");
  assert.match(code, /interval '24 hours'/, "aviso velho não chega atrasado");
  assert.match(code, /m\.id = n\.professional_member_id/, "profissional do atendimento primeiro");
  assert.match(code, /m\.role in \('owner', 'admin'\)/, "sem aparelho dela, dono/admin");
  assert.match(code, /join push_subscriptions ps on ps\.user_id = m\.user_id/, "sem aparelho inscrito, não reserva");
  assert.doesNotMatch(code, /\bdrop table\b|\btruncate\b|delete from/i, "não apaga nada");
  assert.match(code, /revoke all on function public\.push_claim_link_notifications\(\) from public, anon, authenticated/);
  assert.match(code, /grant execute on function public\.push_claim_link_notifications\(\) to service_role/);
});
