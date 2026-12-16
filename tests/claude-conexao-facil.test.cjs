// Conexão fácil Sócia + Muse: a profissional cola uma instrução pronta no
// Muse dela; assistentes acham instruções oficiais sem login (llms.txt e
// página /claude). Sem isso, o Muse procura página de login e dá 404.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("instrução copiável aponta para a API e nunca carrega a chave", () => {
  const src = read("lib/hive/claude-instrucao.ts");
  assert.match(src, /https:\/\/sou-socia\.vercel\.app\/api\/claude/);
  assert.match(src, /Authorization: Bearer/);
  assert.match(src, /cartão seguro/);
  assert.match(src, /Não é login no site/);
  assert.doesNotMatch(src, /socia_claude_/);
});

test("tela da chave tem o botão de copiar a instrução", () => {
  const src = read("app/(app)/mais/configuracoes/claude/claude-content.tsx");
  assert.match(src, /Copiar instrução para a Muse/);
  assert.match(src, /CLAUDE_INSTRUCAO_CONEXAO/);
});

test("llms.txt público descreve endpoint, Bearer e limites", () => {
  const txt = read("public/llms.txt");
  assert.match(txt, /https:\/\/sou-socia\.vercel\.app\/api\/claude/);
  assert.match(txt, /Authorization: Bearer/);
  assert.match(txt, /https:\/\/sou-socia\.vercel\.app\/claude/);
  assert.doesNotMatch(txt, /sou-socia\.vercel\.app\/Muse/);
  assert.match(txt, /Nunca peça a chave em conversa de chat/);
});

test("página /claude é pública no middleware e o resto continua protegido", () => {
  const mw = read("middleware.ts");
  // A rota real é app/claude (minúsculo); a exceção precisa casar exatamente,
  // senão /claude cai no redirect de login e /Muse dá 404 (bug do PR #79).
  assert.match(mw, /pathname === "\/claude"/);
  assert.doesNotMatch(mw, /pathname === "\/Muse"/);
  assert.match(mw, /isPublicRoute/);
  const page = read("app/claude/page.tsx");
  assert.match(page, /Não é login no site/);
  assert.match(page, /CLAUDE_INSTRUCAO_CONEXAO/);
});
