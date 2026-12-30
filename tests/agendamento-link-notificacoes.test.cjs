// Ajustes da noite de 30/12/2026: notificações para a profissional nos dois
// canais, habilitação que ativa o link e dia vazio com aprovação.
// Lógica pura + conferência de que a migration 0067 espelha no servidor.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./load-ts.cjs");
const bw = load("lib/hive/booking-window.ts");
const msg = load("lib/hive/booking-link-message.ts");

const sql = fs.readFileSync(
  path.join(__dirname, "..", "supabase", "migrations", "0067_link_notificacoes_habilitacao_dia_vazio.sql"),
  "utf8"
);

test("textos da notificação à profissional: marcação, pedido e remarcação", () => {
  const base = { clientName: "Tainá Silva", serviceName: "Manutenção", whenLabel: "quarta-feira (07/01), às 09:00" };

  assert.equal(msg.professionalNotificationTitle("marcacao_link"), "Nova marcação pelo link");
  assert.equal(msg.professionalNotificationTitle("pedido_aprovacao"), "Pedido pelo link aguardando você");
  assert.equal(msg.professionalNotificationTitle("remarcacao_link"), "Remarcação pelo link");

  const marcacao = msg.professionalNotificationBody({ kind: "marcacao_link", ...base });
  assert.match(marcacao, /Tainá Silva · Manutenção marcou pelo link para quarta-feira \(07\/01\), às 09:00/);
  assert.match(marcacao, /Já está na sua agenda/);

  const pedido = msg.professionalNotificationBody({ kind: "pedido_aprovacao", ...base });
  assert.match(pedido, /pediu quarta-feira/);
  assert.match(pedido, /horário está reservado: aprove ou recuse/);

  const remarcacao = msg.professionalNotificationBody({ kind: "remarcacao_link", ...base });
  assert.match(remarcacao, /remarcou pelo link para quarta-feira/);

  const whats = msg.professionalWhatsAppMessage({ kind: "pedido_aprovacao", ...base });
  assert.match(whats, /^🔔 Pedido pelo link aguardando você/);
  assert.match(whats, /É só abrir a Sócia para aprovar ou recusar\.$/);
  const whatsMarcacao = msg.professionalWhatsAppMessage({ kind: "marcacao_link", ...base });
  assert.match(whatsMarcacao, /É só abrir a Sócia para ver na agenda\.$/);
});

test("dia vazio: tarde e manhã são solicitação, nunca marcação livre", () => {
  const r = bw.computeLinkSlots({
    windows: [{ start: 8 * 60, end: 18 * 60 }],
    appointments: [],
    blocked: [],
    durationMinutes: 60,
    canRequestMorning: true,
  });
  assert.deepEqual(r.direct, []);
  assert.ok(r.emptyDayRequest.includes("14:00"));
  assert.ok(r.morningRequest.includes("09:00"));
});

test("migration 0067: notificações no app com RLS de membro e dedupe", () => {
  assert.match(sql, /create table if not exists public\.company_notifications/);
  assert.match(sql, /kind text not null check \(kind in \('marcacao_link', 'pedido_aprovacao', 'remarcacao_link'\)\)/);
  assert.match(sql, /unique \(company_id, dedupe_key\)/);
  assert.match(sql, /create policy company_notifications_select[\s\S]*is_company_member\(company_id\)/);
  assert.match(sql, /create or replace function public\.mark_company_notifications_read/);
  assert.match(sql, /grant execute on function public\.mark_company_notifications_read\(uuid\) to authenticated/);
});

test("migration 0067: aviso no WhatsApp do negócio sem cliente na fila", () => {
  // Constraint relaxada: envio exige destino e texto, não mais cliente.
  assert.match(sql, /drop constraint if exists wa_outbox_send_fields/);
  assert.match(sql, /check \(kind <> 'send_text' or \(to_phone is not null and body is not null\)\)/);
  assert.match(sql, /whatsapp_private\.enqueue_send\(\s*a\.company_id, null, a\.id, v_target/);
  assert.match(sql, /'prof-notify:' \|\| p_kind \|\| ':' \|\| a\.id/);
  // Textos espelhados da lib.
  assert.match(sql, /Nova marcação pelo link/);
  assert.match(sql, /Pedido pelo link aguardando você/);
  assert.match(sql, /Remarcação pelo link/);
  assert.match(sql, /É só abrir a Sócia para aprovar ou recusar\./);
  // A marcação chama o aviso com o tipo certo; falha do aviso não desfaz.
  assert.match(sql, /perform whatsapp_private\.notify_professional_booking\(/);
  assert.match(sql, /when v_status = 'aguardando_aprovacao' then 'pedido_aprovacao'/);
  assert.match(sql, /when v_grant\.id is not null then 'remarcacao_link'/);
  assert.match(sql, /raise warning 'notificação à profissional não criada/);
});

test("migration 0067: habilitada usa o link com a chave geral desligada", () => {
  assert.match(sql, /create or replace function whatsapp_private\.link_open_for_company/);
  assert.match(sql, /coalesce\(cl\.online_booking_allowed, false\)/);
  // Página pública abre para habilitada; acesso conferido na marcação.
  assert.match(sql, /not whatsapp_private\.link_open_for_company\(c\.id\)/);
  assert.match(sql, /'can_book_directly', coalesce\(v_allowed, false\)/);
  assert.match(sql, /'can_request', coalesce\(c\.online_booking_enabled, false\) or coalesce\(v_allowed, false\)/);
  // Sem chave geral e sem habilitação/remarcação: recusa sem criar cliente.
  assert.match(sql, /if not found and not coalesce\(c\.online_booking_enabled, false\) then/);
  assert.match(sql, /and not coalesce\(v_client\.online_booking_allowed, false\)\s*\n\s*and v_grant\.id is null then/);
  // Remarcação liberada não depende mais da chave geral.
  assert.doesNotMatch(sql, /g\.used_at is null and g\.expires_at > p_now\s*\n\s*and coalesce\(c\.online_booking_enabled/);
});

test("migration 0067: dia sem atendimento sempre aguarda aprovação", () => {
  assert.match(sql, /if not v_has_anchor then/);
  assert.match(sql, /Dia sem atendimento NUNCA é marcação livre/);
  // Manhã de dia vazio continua só para quem marca direto.
  assert.match(sql, /if v_start_local < time '12:00' and not v_direct then/);
  // Não sobrou o caminho antigo de tarde direta em dia vazio.
  assert.doesNotMatch(sql, /Dia vazio: tarde direto/);
  assert.doesNotMatch(sql, /neste dia os horários abrem à tarde\. Para de manhã, use a opção de solicitar/i);
  // Janela colada nos demais dias continua recusando buraco.
  assert.match(sql, /a\.scheduled_end = p_start or a\.scheduled_start = p_end/);
  assert.match(sql, /Escolha um horário colado em um atendimento já marcado\./);
});
