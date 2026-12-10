// Exportação de CSV (A6) — lógica pura (lib/hive/csv.ts).
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load-ts.cjs");
const { toCSV, parseCSV } = load("lib/hive/csv.ts");

test("toCSV: linhas simples, sem aspas quando não precisa", () => {
  assert.equal(toCSV([["Serviço", "Vendas", "Faturamento"], ["Manutenção", 3, 270]]), "Serviço,Vendas,Faturamento\r\nManutenção,3,270\r\n");
});

test("toCSV: vírgula, aspas e quebra de linha escapadas (RFC 4180)", () => {
  assert.equal(
    toCSV([["Nome", "Obs"], ["Ana, Maria", 'disse "oi"'], ["Bia", "linha1\nlinha2"]]),
    'Nome,Obs\r\n"Ana, Maria","disse ""oi"""\r\nBia,"linha1\nlinha2"\r\n'
  );
});

test("toCSV: null/undefined viram campo vazio; ida e volta com parseCSV", () => {
  const rows = [["Cliente", "Visitas", "Total"], ["Tainá", 2, 180], ["Sem nome", null, undefined]];
  assert.deepEqual(parseCSV(toCSV(rows)), [["Cliente", "Visitas", "Total"], ["Tainá", "2", "180"], ["Sem nome", "", ""]]);
});
