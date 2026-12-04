// Aviso no celular de WhatsApp desconectado/inativo (0058): texto do aviso, ligação na função de envio e regras
// da migration. O comportamento no banco é testado com Postgres real por supabase/tests/local/0058_local.sh.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const edge = read("supabase/functions/push-appointment-alerts/index.ts");
const sql = read("supabase/migrations/0058_push_whatsapp_alerts.sql");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

// Executa o trecho REAL do texto (minutesLabel + whatsappAlertNotification).
function loadNotifier() {
  const { transpileModule, ModuleKind } = require("typescript");
  const minutes = edge.match(/export function minutesLabel[\s\S]*?\n}\n/)[0];
  const body = edge.match(/\/\/ --- Texto do aviso de WhatsApp[\s\S]*?\n\/\/ -{20,}\n/)[0];
  const js = transpileModule([minutes, body].join("\n"), { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  const m = { exports: {} };
  new Function("exports", "module", js)(m.exports, m);
  return m.exports.whatsappAlertNotification;
}
const notify = loadNotifier();
const A = { companyId: "c1", company: "Studio Ana", minutes: 12 };

test("textos: inativo, erro, aparelho removido e reconectado", () => {
  assert.deepEqual(notify({ ...A, kind: "down", reason: "stale" }), {
    url: "/mais/configuracoes", tag: "whatsapp-c1", title: "WhatsApp inativo",
    body: "Studio Ana: sem sinal do servidor há 12 min. As mensagens automáticas podem não sair.",
  });
  assert.equal(notify({ ...A, kind: "down", reason: "error" }).title, "WhatsApp com erro");
  assert.equal(notify({ ...A, kind: "down", reason: "logged_out" }).title, "WhatsApp desconectado");
  assert.match(notify({ ...A, kind: "down", reason: "logged_out" }).body, /QR/);
  assert.deepEqual(notify({ ...A, kind: "recovered", reason: "stale" }), {
    url: "/mais/configuracoes", tag: "whatsapp-c1", title: "WhatsApp reconectado", body: "Studio Ana: voltou a funcionar.",
  });
});

test("o aviso de 'reconectado' usa a mesma tag e substitui o de 'fora do ar' no aparelho", () => {
  assert.equal(notify({ ...A, kind: "down", reason: "error" }).tag, notify({ ...A, kind: "recovered", reason: "error" }).tag);
});

test("tempo legível e nome da empresa tratado (espaços, vazio, tamanho)", () => {
  assert.match(notify({ ...A, kind: "down", reason: "stale", minutes: 90 }).body, /há 1 h 30 min\./);
  assert.match(notify({ ...A, kind: "down", reason: "stale", minutes: 0 }).body, /há 1 min\./);
  assert.match(notify({ ...A, company: "  Studio \n  Ana  ", kind: "down", reason: "error" }).body, /^Studio Ana:/);
  assert.match(notify({ ...A, company: "", kind: "down", reason: "error" }).body, /^Sua empresa:/);
  assert.ok(notify({ ...A, company: "x".repeat(200), kind: "down", reason: "error" }).body.startsWith("x".repeat(60) + ":"));
});

test("a função de envio reserva e envia sem derrubar os outros avisos", () => {
  assert.match(edge, /rpc\("push_claim_whatsapp_alerts"\)/);
  const section = edge.slice(edge.indexOf("// 1c)"), edge.indexOf("// 2) Aviso semanal"));
  assert.match(section, /try \{[\s\S]*push_claim_whatsapp_alerts[\s\S]*\} catch/);
  assert.match(section, /PGRST202/, "0058 ainda não aplicada: segue sem aviso");
  assert.match(section, /pushTo\(/);
  assert.ok(edge.indexOf("push_claim_due_alerts") < edge.indexOf("push_claim_whatsapp_alerts"), "primeiro o aviso de atendimento");
  assert.match(edge, /whatsapp: wa/);
});

test("migration 0058: só empresas que já conectaram, ativas, dono/admin, sem apagar nada", () => {
  assert.match(code, /connected_at is not null/);
  assert.match(code, /co\.status <> 'inativa'/);
  assert.match(code, /m\.role in \('owner', 'admin'\)/);
  assert.match(code, /interval '5 minutes'/);
  assert.match(code, /interval '6 hours'/);
  assert.match(code, /s\.status = 'logged_out' and s\.last_error is not null/, "desconectar pelo app não avisa");
  assert.doesNotMatch(code, /\bdrop table\b|\btruncate\b|delete from whatsapp_private|update whatsapp_private/i, "não mexe nos dados do WhatsApp");
  assert.match(code, /revoke all on function push_claim_whatsapp_alerts\(\) from public, anon, authenticated/);
  assert.match(code, /grant execute on function push_claim_whatsapp_alerts\(\) to service_role/);
});
