// Pedido da Dienefa testando (31/12/2026): o fluxo do link nunca expõe para
// a cliente que o dia está sem atendimento. Pedido aguardando aprovação é
// "horário pré-agendado", com o horário reservado e a resposta no WhatsApp.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const page = fs.readFileSync(
  path.join(__dirname, "..", "app", "agendar", "[companyId]", "page.tsx"),
  "utf8"
);

test("link: nenhum texto da cliente expõe dia sem atendimento", () => {
  assert.doesNotMatch(page, /ainda não há atendimento marcado/);
  assert.doesNotMatch(page, /não há atendimento/);
  assert.doesNotMatch(page, /dia (está )?vazio/);
});

test("link: pedido aguardando aprovação é horário pré-agendado", () => {
  assert.match(page, /Horário pré-agendado\. Aguarde a confirmação do estúdio/);
  assert.match(page, /fica reservado para você/);
  assert.match(page, /resposta chega no seu WhatsApp/);
});
