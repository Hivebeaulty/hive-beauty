-- Onda 3, item 1 — reativação de sumidas: registro das decisões da
-- profissional (aprovar / descartar / enviar). Uma linha por sugestão
-- (cliente + horário oferecido): o upsert pela chave única permite a
-- profissional mudar de ideia sem duplicar. Só em arquivo: aplicar depois
-- do merge, com aprovação do Patrick (mesma disciplina das Ondas 1 e 2).
create table if not exists reactivation_suggestions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id) on delete cascade,
  client_id uuid not null references clients (id) on delete cascade,
  suggested_date date not null,
  suggested_time text not null,
  service_id uuid references services (id) on delete set null,
  service_name text,
  message_text text not null,
  status text not null default 'aprovada'
    check (status in ('aprovada', 'enviada', 'descartada')),
  send_key text unique,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  sent_at timestamptz
);
create unique index if not exists reactivation_suggestions_client_slot_uidx
  on reactivation_suggestions (client_id, suggested_date, suggested_time);
create index if not exists reactivation_suggestions_company_status_idx
  on reactivation_suggestions (company_id, status, created_at);
create index if not exists reactivation_suggestions_client_idx
  on reactivation_suggestions (client_id);

alter table reactivation_suggestions enable row level security;
drop policy if exists "reactivation_suggestions_all" on reactivation_suggestions;
create policy "reactivation_suggestions_all" on reactivation_suggestions for all
  using (is_company_member(company_id)) with check (is_company_member(company_id));
