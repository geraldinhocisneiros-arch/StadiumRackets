-- Excluir usuário da equipe sem perder o histórico. Apagar a conta de vez
-- falhava ("Database error deleting user": cash_closings.closed_by é NOT NULL)
-- e, se passasse, apagaria o nome de quem fechou caixa e lançou pagamentos.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS removed_at timestamptz;
COMMENT ON COLUMN public.profiles.removed_at IS 'Usuário excluído: sem login e fora da lista de Usuários; o nome fica para o histórico (fechamentos, pagamentos).';
