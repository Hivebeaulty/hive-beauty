// Privacidade dos ganhos (olhinho): preferência e encobrimento dos valores.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./load-ts.cjs");
const p = load("lib/hive/privacy.ts");

test("primeira vez (sem preferência salva): valores visíveis", () => {
  assert.equal(p.parseMoneyHidden(null), false);
  assert.equal(p.parseMoneyHidden(undefined), false);
  assert.equal(p.parseMoneyHidden(""), false);
  assert.equal(p.parseMoneyHidden("0"), false);
  assert.equal(p.parseMoneyHidden("lixo"), false);
});

test("preferência salva encoberta só com '1', ida e volta", () => {
  assert.equal(p.parseMoneyHidden("1"), true);
  assert.equal(p.parseMoneyHidden(p.serializeMoneyHidden(true)), true);
  assert.equal(p.parseMoneyHidden(p.serializeMoneyHidden(false)), false);
});

test("encoberto vira •••• sem vazar o valor; visível formata em R$", () => {
  assert.equal(p.displayMoney(180, true), "••••");
  assert.equal(p.displayMoney(12345.67, true), "••••");
  assert.equal(p.displayMoney(null, true), "••••");
  assert.match(p.displayMoney(180, false), /180,00/);
});

test("olhinho presente na home, Financeiro e relatórios; valores usam o formatador", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("components/dashboard/today-summary.tsx"), /MoneyPrivacyToggle/);
  assert.match(read("app/(app)/financeiro/financeiro-content.tsx"), /MoneyPrivacyToggle/);
  assert.match(read("app/(app)/mais/relatorios/page.tsx"), /MoneyPrivacyToggle/);
  for (const f of [
    "components/dashboard/today-summary.tsx",
    "components/dashboard/morning-summary.tsx",
    "components/reports/rankings.tsx",
    "app/(app)/inicio/page.tsx",
    "app/(app)/financeiro/financeiro-content.tsx",
    "app/(app)/mais/relatorios/page.tsx",
  ]) {
    assert.match(read(f), /useMoneyFormatter/, f);
  }
});
