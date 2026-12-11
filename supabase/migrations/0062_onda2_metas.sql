-- Onda 2 (item 6) — meta mensal de faturamento por negócio.
-- ARQUIVO APENAS: aplicar depois do merge, com aprovação do Patrick.
-- Sem a migration, o painel de metas fica no estado vazio e salvar mostra
-- o aviso, sem quebrar o Financeiro (a consulta cai para a de antes).
alter table public.companies
  add column if not exists monthly_revenue_goal numeric
  check (monthly_revenue_goal is null or monthly_revenue_goal >= 0);

comment on column public.companies.monthly_revenue_goal is
  'Meta mensal de faturamento (R$) da Onda 2, item 6. Nula = sem meta cadastrada.';
