-- Limpeza (2026-11-20, a pedido) — a página /beta (lista de espera) e a
-- rota administrativa de convites foram removidas do código; a tabela
-- `beta_signups` já havia sido apagada em produção (2026-11-19,
-- `drop table public.beta_signups;`). Esta migração existe só para que
-- um banco NOVO (criado a partir das migrações) fique igual à produção,
-- sem recriar uma tabela aposentada. `if exists`: em produção não faz
-- nada, porque a tabela já não existe. A migração antiga
-- (20260811000000_beta_signups.sql) fica como histórico.
drop table if exists public.beta_signups;
