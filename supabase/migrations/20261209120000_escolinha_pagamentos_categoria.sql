-- Mensalidade de escolinha lançada como "Mensalista".
--
-- Em nov/2026 a recepção lançou a mensalidade de 22 alunos de turma (Kids =
-- Escolinha Tênis, e Pickleball) na categoria "Mensalista", que é a locação
-- fixa de quadra; mais 1 em dez/2026. O relatório por categoria mostrava a
-- Escolinha Tênis com R$ 800 em novembro quando ela recebeu ~R$ 7 mil.
--
-- Corrige só o que é inequívoco: pagamento em "Mensalista" de cliente que
--   * está matriculado em turma (client_schedules.class_id),
--   * NÃO tem nenhum horário fixo fora de turma (locação), e
--   * tem no cadastro a categoria "Escolinha Tenis" ou "Escolinha Pickleball".
-- O pagamento passa para a categoria do cadastro. Valor, data, forma de
-- pagamento e conta corrente não mudam (Mensalista e as duas escolinhas
-- geram o mesmo lançamento em C/C; o trigger só atualiza o existente).
-- Daqui pra frente o Caixa recusa "Mensalista" para aluno de escolinha.
UPDATE public.payments p
SET category_id = c.category_id
FROM public.clients c
JOIN public.client_categories cc ON cc.id = c.category_id
WHERE c.id = p.client_id
  AND cc.name IN ('Escolinha Tenis', 'Escolinha Pickleball')
  AND p.category_id = (SELECT id FROM public.client_categories WHERE name = 'Mensalista' LIMIT 1)
  AND EXISTS (
    SELECT 1 FROM public.client_schedules cs
    WHERE cs.client_id = p.client_id AND cs.class_id IS NOT NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.client_schedules cs
    WHERE cs.client_id = p.client_id AND cs.class_id IS NULL
  );
