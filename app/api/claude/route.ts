// Integração Sócia + Muse — API v1.
// POST /api/claude  { "action": "...", "params": { ... } }
// Autenticação: Authorization: Bearer socia_claude_... (ou x-api-key).
// A chave resolve a empresa no servidor e TODA consulta é filtrada por ela.
// Escrita (criar/cancelar) é ação explícita e separada; quem confirma antes
// é a conversa no Muse da profissional. Não existe ação de enviar mensagem
// a cliente, mexer em preço/Pix/WhatsApp/assinatura ou apagar registro.
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { futureAppointmentsFrom, FUTURE_APPOINTMENT_STATUSES } from "@/lib/hive/relationship";
import {
  CLAUDE_ACTIONS,
  RATE_LIMIT_PER_HOUR,
  computeLapsed,
  extractKey,
  freeWindows,
  hasConflict,
  hashKey,
  isDateOnly,
  isValidKeyFormat,
  round2,
  spDateTimeISO,
  spDayEndISO,
  spDayStartISO,
  spToday,
  summarizePayments,
  weekdayOf,
  type ClaudeAction,
} from "@/lib/hive/claude-api";

export const dynamic = "force-dynamic";

type Admin = ReturnType<typeof createAdminClient>;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status });
}

function spTime(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

export async function GET() {
  return json({
    ok: true,
    servico: "Sócia + Muse",
    como_usar:
      "POST /api/claude com Authorization: Bearer <chave de conexão> e corpo { action, params }. " +
      "Antes de criar ou cancelar agendamento, confirme com a profissional na conversa.",
    acoes: {
      agenda: "params: { inicio?, fim? } datas YYYY-MM-DD (padrão: hoje até +7 dias)",
      horarios_livres: "params: { data, duracao_minutos? }",
      clientes: "params: { busca? } nome ou parte do nome",
      financeiro_resumo: "params: { inicio?, fim? } datas YYYY-MM-DD (padrão: mês atual)",
      sumidas: "params: {} clientes fora do ritmo (3+ visitas)",
      servicos: "params: {} serviços ativos com duração e preço",
      criar_agendamento:
        "params: { cliente_id? ou cliente_nome, servico_id? ou servico_nome, data, hora } — confirme antes",
      cancelar_agendamento: "params: { agendamento_id } — confirme antes",
    },
  });
}

export async function POST(req: Request) {
  const key = extractKey(req.headers);
  if (!isValidKeyFormat(key)) {
    return json({ ok: false, erro: "Chave de conexão ausente ou inválida." }, 401);
  }

  let action: string;
  let params: Record<string, unknown>;
  try {
    const body = await req.json();
    action = String(body?.action ?? "");
    params = (body?.params ?? {}) as Record<string, unknown>;
  } catch {
    return json({ ok: false, erro: "Corpo inválido. Envie { action, params }." }, 400);
  }
  if (!(CLAUDE_ACTIONS as readonly string[]).includes(action)) {
    return json({ ok: false, erro: `Ação desconhecida: ${action}.` }, 400);
  }

  const admin = createAdminClient();
  const { data: keyRow } = await admin
    .from("claude_connection_keys")
    .select("id, company_id, revoked_at")
    .eq("key_hash", hashKey(key))
    .maybeSingle();

  if (!keyRow || keyRow.revoked_at) {
    return json({ ok: false, erro: "Chave de conexão inválida ou desconectada." }, 401);
  }
  const companyId: string = keyRow.company_id;

  // Rate limit generoso para uso humano; corta abuso/vazamento.
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin
    .from("claude_connection_log")
    .select("id", { count: "exact", head: true })
    .eq("key_id", keyRow.id)
    .gte("created_at", hourAgo);
  if ((count ?? 0) >= RATE_LIMIT_PER_HOUR) {
    return json({ ok: false, erro: "Limite de uso por hora atingido. Tente mais tarde." }, 429);
  }

  let result: NextResponse;
  try {
    result = await runAction(admin, companyId, action as ClaudeAction, params);
  } catch {
    result = json({ ok: false, erro: "Erro interno ao executar a ação." }, 500);
  }

  await admin.from("claude_connection_log").insert({
    key_id: keyRow.id,
    company_id: companyId,
    action,
    ok: result.status < 400,
  });
  await admin
    .from("claude_connection_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", keyRow.id);

  return result;
}

async function runAction(
  admin: Admin,
  companyId: string,
  action: ClaudeAction,
  p: Record<string, unknown>
): Promise<NextResponse> {
  switch (action) {
    case "agenda": {
      const inicio = isDateOnly(p.inicio) ? p.inicio : spToday();
      const fim = isDateOnly(p.fim) ? p.fim : inicio;
      const { data, error } = await admin
        .from("appointments")
        .select("id, scheduled_start, scheduled_end, status, price, clients(name), services(name)")
        .eq("company_id", companyId)
        .gte("scheduled_start", spDayStartISO(inicio))
        .lt("scheduled_start", spDayEndISO(fim))
        .order("scheduled_start");
      if (error) throw error;
      return json({
        ok: true,
        periodo: { inicio, fim },
        agendamentos: (data ?? []).map((a: any) => ({
          id: a.id,
          cliente: a.clients?.name ?? null,
          servico: a.services?.name ?? null,
          inicio: a.scheduled_start,
          fim: a.scheduled_end,
          status: a.status,
          preco: Number(a.price) || 0,
        })),
      });
    }

    case "horarios_livres": {
      const data = isDateOnly(p.data) ? p.data : spToday();
      const duracao = Math.max(15, Math.min(480, Number(p.duracao_minutos) || 60));
      const weekday = weekdayOf(data);
      const [{ data: hours }, { data: appts }, { data: blocks }] = await Promise.all([
        admin
          .from("business_hours")
          .select("start_time, end_time, professional_member_id")
          .eq("company_id", companyId)
          .eq("weekday", weekday),
        admin
          .from("appointments")
          .select("scheduled_start, scheduled_end, status")
          .eq("company_id", companyId)
          .gte("scheduled_start", spDayStartISO(data))
          .lt("scheduled_start", spDayEndISO(data))
          .not("status", "in", "(cancelado,nao_compareceu)"),
        admin
          .from("blocked_times")
          .select("start_at, end_at")
          .eq("company_id", companyId)
          .lt("start_at", spDayEndISO(data))
          .gt("end_at", spDayStartISO(data)),
      ]);
      const open = (hours ?? [])
        .filter((h: any) => !h.professional_member_id)
        .map((h: any) => ({ start: String(h.start_time).slice(0, 5), end: String(h.end_time).slice(0, 5) }));
      const busy = [
        ...(appts ?? []).map((a: any) => ({ start: spTime(a.scheduled_start), end: spTime(a.scheduled_end) })),
        ...(blocks ?? []).map((b: any) => ({ start: spTime(b.start_at), end: spTime(b.end_at) })),
      ];
      return json({
        ok: true,
        data,
        duracao_minutos: duracao,
        horarios_livres: open.length ? freeWindows(open, busy, duracao) : [],
        observacao: open.length ? undefined : "Sem horário de funcionamento cadastrado para este dia.",
      });
    }

    case "clientes": {
      const busca = typeof p.busca === "string" ? p.busca.trim() : "";
      let q = admin
        .from("clients")
        .select("id, name, phone, last_visit_at, archived_at")
        .eq("company_id", companyId)
        .is("archived_at", null)
        .order("name")
        .limit(50);
      if (busca) q = q.ilike("name", `%${busca}%`);
      const { data: clients, error } = await q;
      if (error) throw error;
      const ids = (clients ?? []).map((c: any) => c.id);
      const [{ data: visits }, { data: pending }] = await Promise.all([
        ids.length
          ? admin
              .from("appointments")
              .select("client_id")
              .eq("company_id", companyId)
              .eq("status", "concluido")
              .in("client_id", ids)
          : Promise.resolve({ data: [] as any[] }),
        ids.length
          ? admin
              .from("payments")
              .select("client_id, amount, paid_amount, status")
              .eq("company_id", companyId)
              .in("status", ["pendente", "parcial"])
              .in("client_id", ids)
          : Promise.resolve({ data: [] as any[] }),
      ]);
      const visitCount = new Map<string, number>();
      for (const v of visits ?? []) visitCount.set(v.client_id, (visitCount.get(v.client_id) ?? 0) + 1);
      const pendingBy = new Map<string, number>();
      for (const pay of pending ?? []) {
        const open = Math.max(0, (Number(pay.amount) || 0) - (Number(pay.paid_amount) || 0));
        pendingBy.set(pay.client_id, (pendingBy.get(pay.client_id) ?? 0) + open);
      }
      return json({
        ok: true,
        clientes: (clients ?? []).map((c: any) => ({
          id: c.id,
          nome: c.name,
          telefone: c.phone,
          ultima_visita: c.last_visit_at,
          total_visitas: visitCount.get(c.id) ?? 0,
          pendencia: round2(pendingBy.get(c.id) ?? 0),
        })),
      });
    }

    case "financeiro_resumo": {
      const today = spToday();
      const inicio = isDateOnly(p.inicio) ? p.inicio : today.slice(0, 8) + "01";
      const fim = isDateOnly(p.fim) ? p.fim : today;
      const [{ data: payments }, { data: expenses }] = await Promise.all([
        admin
          .from("payments")
          .select("amount, paid_amount, status, paid_at, created_at")
          .eq("company_id", companyId)
          .gte("created_at", spDayStartISO(inicio))
          .lt("created_at", spDayEndISO(fim)),
        admin
          .from("expenses")
          .select("amount, status")
          .eq("company_id", companyId)
          .gte("created_at", spDayStartISO(inicio))
          .lt("created_at", spDayEndISO(fim)),
      ]);
      const { recebido, aReceber } = summarizePayments(payments ?? []);
      const despesas = round2(
        (expenses ?? [])
          .filter((e: any) => e.status === "pago")
          .reduce((s: number, e: any) => s + (Number(e.amount) || 0), 0)
      );
      return json({
        ok: true,
        periodo: { inicio, fim },
        recebido,
        a_receber: aReceber,
        despesas_pagas: despesas,
        resultado: round2(recebido - despesas),
      });
    }

    case "sumidas": {
      const [{ data: done }, { data: future }, { data: clients }] = await Promise.all([
        admin
          .from("appointments")
          .select("client_id, scheduled_start")
          .eq("company_id", companyId)
          .eq("status", "concluido"),
        // Quem tem atendimento marcado (hoje em diante, ativo) não é sumida;
        // cancelado/falta não tiram ninguém da lista.
        admin
          .from("appointments")
          .select("client_id")
          .eq("company_id", companyId)
          .in("status", [...FUTURE_APPOINTMENT_STATUSES])
          .gte("scheduled_start", futureAppointmentsFrom()),
        admin.from("clients").select("id, name").eq("company_id", companyId).is("archived_at", null),
      ]);
      const byClient = new Map<string, string[]>();
      for (const a of done ?? []) {
        const arr = byClient.get(a.client_id) ?? [];
        arr.push(a.scheduled_start);
        byClient.set(a.client_id, arr);
      }
      const names = new Map((clients ?? []).map((c: any) => [c.id, c.name]));
      const lapsed = computeLapsed(
        byClient,
        new Set((future ?? []).map((a: any) => a.client_id)),
        spToday()
      ).filter((l) => names.has(l.clientId));
      return json({
        ok: true,
        sumidas: lapsed.map((l) => ({
          cliente_id: l.clientId,
          nome: names.get(l.clientId),
          visitas: l.visits,
          ritmo_medio_dias: l.avgIntervalDays,
          dias_desde_ultima_visita: l.daysSinceLastVisit,
          dias_atrasada: l.overdueDays,
        })),
      });
    }

    case "servicos": {
      const { data, error } = await admin
        .from("services")
        .select("id, name, description, duration_minutes, price")
        .eq("company_id", companyId)
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return json({
        ok: true,
        servicos: (data ?? []).map((s: any) => ({
          id: s.id,
          nome: s.name,
          descricao: s.description,
          duracao_minutos: s.duration_minutes,
          preco: Number(s.price) || 0,
        })),
      });
    }

    case "criar_agendamento": {
      const data = p.data;
      const hora = typeof p.hora === "string" ? p.hora : "";
      if (!isDateOnly(data)) return json({ ok: false, erro: "Informe data válida (YYYY-MM-DD)." }, 400);
      const startISO = spDateTimeISO(data, hora);
      if (!startISO) return json({ ok: false, erro: "Informe hora válida (HH:MM)." }, 400);

      // Serviço: por id ou nome, sempre dentro da empresa da chave.
      let service: any = null;
      if (typeof p.servico_id === "string") {
        const { data: s } = await admin
          .from("services")
          .select("id, name, duration_minutes, price")
          .eq("company_id", companyId)
          .eq("id", p.servico_id)
          .maybeSingle();
        service = s;
      } else if (typeof p.servico_nome === "string" && p.servico_nome.trim()) {
        const { data: s } = await admin
          .from("services")
          .select("id, name, duration_minutes, price")
          .eq("company_id", companyId)
          .eq("active", true)
          .ilike("name", `%${p.servico_nome.trim()}%`)
          .limit(2);
        if ((s ?? []).length > 1) {
          return json(
            { ok: false, erro: "Mais de um serviço com esse nome. Pergunte qual é.", opcoes: (s ?? []).map((x: any) => x.name) },
            409
          );
        }
        service = s?.[0] ?? null;
      }
      if (!service) return json({ ok: false, erro: "Serviço não encontrado nesta empresa." }, 404);

      // Cliente: existente por id/nome, ou nova pelo nome informado.
      let client: any = null;
      if (typeof p.cliente_id === "string") {
        const { data: c } = await admin
          .from("clients")
          .select("id, name")
          .eq("company_id", companyId)
          .eq("id", p.cliente_id)
          .maybeSingle();
        client = c;
        if (!client) return json({ ok: false, erro: "Cliente não encontrada nesta empresa." }, 404);
      } else if (typeof p.cliente_nome === "string" && p.cliente_nome.trim()) {
        const nome = p.cliente_nome.trim();
        const { data: found } = await admin
          .from("clients")
          .select("id, name")
          .eq("company_id", companyId)
          .is("archived_at", null)
          .ilike("name", nome)
          .limit(2);
        if ((found ?? []).length > 1) {
          return json(
            { ok: false, erro: "Mais de uma cliente com esse nome. Pergunte qual é.", opcoes: found!.map((x: any) => x.name) },
            409
          );
        }
        if (found?.[0]) client = found[0];
        else {
          const { data: created, error } = await admin
            .from("clients")
            .insert({ company_id: companyId, name: nome })
            .select("id, name")
            .single();
          if (error) throw error;
          client = created;
        }
      } else {
        return json({ ok: false, erro: "Informe cliente_id ou cliente_nome." }, 400);
      }

      // Profissional: a dona da empresa (v1).
      const { data: owner } = await admin
        .from("company_members")
        .select("id")
        .eq("company_id", companyId)
        .eq("role", "owner")
        .eq("active", true)
        .limit(1)
        .maybeSingle();
      if (!owner) return json({ ok: false, erro: "Empresa sem dona ativa." }, 409);

      const endISO = new Date(Date.parse(startISO) + service.duration_minutes * 60000).toISOString();

      // Conflito: mesma regra do app; o banco (exclusion constraint) é a
      // autoridade final, aqui devolvemos erro amigável antes.
      const { data: busy } = await admin
        .from("appointments")
        .select("scheduled_start, scheduled_end")
        .eq("company_id", companyId)
        .eq("professional_member_id", owner.id)
        .not("status", "in", "(cancelado,nao_compareceu)")
        .lt("scheduled_start", endISO)
        .gt("scheduled_end", startISO);
      if (
        hasConflict(
          startISO,
          endISO,
          (busy ?? []).map((b: any) => ({ start: b.scheduled_start, end: b.scheduled_end }))
        )
      ) {
        return json({ ok: false, erro: "Esse horário já está ocupado. Ofereça outro horário." }, 409);
      }

      const { data: inserted, error } = await admin
        .from("appointments")
        .insert({
          company_id: companyId,
          client_id: client.id,
          service_id: service.id,
          professional_member_id: owner.id,
          scheduled_start: startISO,
          scheduled_end: endISO,
          price: service.price,
          status: "agendado",
          origin: "interna",
        })
        .select("id")
        .single();
      if (error) {
        if ((error as any).code === "23P01") {
          return json({ ok: false, erro: "Esse horário acabou de ser ocupado. Ofereça outro." }, 409);
        }
        throw error;
      }
      return json({
        ok: true,
        agendamento: {
          id: inserted.id,
          cliente: client.name,
          servico: service.name,
          data,
          hora,
          duracao_minutos: service.duration_minutes,
          preco: Number(service.price) || 0,
        },
      });
    }

    case "cancelar_agendamento": {
      const id = typeof p.agendamento_id === "string" ? p.agendamento_id : "";
      if (!id) return json({ ok: false, erro: "Informe agendamento_id." }, 400);
      const { data: appt } = await admin
        .from("appointments")
        .select("id, status, scheduled_start, clients(name), services(name)")
        .eq("company_id", companyId)
        .eq("id", id)
        .maybeSingle();
      if (!appt) return json({ ok: false, erro: "Agendamento não encontrado nesta empresa." }, 404);
      if (appt.status === "cancelado") {
        return json({ ok: true, ja_estava_cancelado: true, agendamento_id: id });
      }
      const { error } = await admin
        .from("appointments")
        .update({ status: "cancelado" })
        .eq("company_id", companyId)
        .eq("id", id);
      if (error) throw error;
      await admin.from("appointment_status_history").insert({
        appointment_id: id,
        status: "cancelado",
        note: "Cancelado pela conexão com o Muse",
      });
      return json({
        ok: true,
        cancelado: {
          id,
          cliente: (appt as any).clients?.name ?? null,
          servico: (appt as any).services?.name ?? null,
          inicio: appt.scheduled_start,
        },
      });
    }
  }
}
