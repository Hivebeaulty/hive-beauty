// Mobile ajustado à tela do celular (12/12/2026): as grades do polish de
// PC (PR #70) nasceram sem grid-cols-1 — a coluna implícita do CSS grid é
// dimensionada pelo conteúdo (auto) e estourava a largura do celular,
// deixando a tela "larga" com margens mínimas. Estes testes guardam a
// correção e o formato pt-BR do dinheiro ("R$ 180,00", nunca "180.00").
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./load-ts.cjs");

const root = path.join(__dirname, "..");
const appDir = path.join(root, "app", "(app)");

function tsxFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith(".tsx") ? [p] : [];
  });
}

test("grades do app declaram grid-cols-1 na base (celular não estoura)", () => {
  const offenders = [];
  for (const file of tsxFiles(appDir)) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/className="grid ([^"]*)"/g)) {
      const classes = m[1].split(/\s+/);
      const hasBaseCols = classes.some((c) => /^grid-cols-/.test(c));
      if (!hasBaseCols) offenders.push(`${path.relative(root, file)}: grid ${m[1]}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("fileiras de pílulas quebram de linha em vez de cortar na direita", () => {
  const offenders = [];
  for (const file of tsxFiles(appDir)) {
    const src = fs.readFileSync(file, "utf8");
    if (src.includes("flex gap-1.5 overflow-x-auto")) offenders.push(path.relative(root, file));
  }
  assert.deepEqual(offenders, []);
});

test("dinheiro em pt-BR com vírgula (nunca ponto decimal)", () => {
  const { formatMoney } = load(path.join(root, "lib/hive/format.ts"));
  assert.match(formatMoney(180), /180,00/);
  assert.doesNotMatch(formatMoney(180), /180\.00/);
  assert.match(formatMoney(1234.5), /1\.234,50/);
});

// Botões cortados no celular (12/12/2026): cabeçalho título + botões sem
// flex-wrap estourava a largura — "+ Recebimento" cortava no Financeiro e
// "+ Novo" na Agenda; a página mais larga que a tela também deslocava a
// barra inferior fixa. Estes testes guardam a correção.
function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

test("cabeçalhos título + botões quebram de linha no celular", () => {
  const pageHeader = read("components/ui/page-header.tsx");
  assert.match(pageHeader, /flex flex-wrap items-start justify-between/);
  assert.doesNotMatch(pageHeader, /shrink-0/);

  const agenda = read("app/(app)/agenda/page.tsx");
  assert.match(agenda, /flex flex-wrap items-center justify-between/);

  const relatorios = read("app/(app)/mais/relatorios/page.tsx");
  assert.match(relatorios, /flex flex-wrap items-start justify-between/);
});

test("barra inferior acima da grade da agenda e com safe-area", () => {
  const nav = read("components/app-nav.tsx");
  assert.match(nav, /fixed inset-x-0 bottom-0 z-40/);
  assert.match(nav, /pb-\[env\(safe-area-inset-bottom/);

  const layout = read("app/(app)/layout.tsx");
  assert.match(layout, /pb-\[calc\(5rem\+env\(safe-area-inset-bottom/);
});

test("body sem overflow horizontal (página nunca mais larga que a tela)", () => {
  const globals = read("app/globals.css");
  assert.match(globals, /overflow-x:\s*clip/);
});
