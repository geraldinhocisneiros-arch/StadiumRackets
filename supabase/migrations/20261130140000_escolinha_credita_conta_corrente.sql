-- Pagamento de mensalidade de escolinha no Caixa com "Crédito" marcado não
-- chegava à conta corrente: "Escolinha Tenis" e "Escolinha Pickleball" não
-- estavam na lista de categorias que geram account_entries. O débito da
-- mensalidade ficava aberto e o aluno continuava como inadimplente
-- (caso Pepeu, 30/11/2026).
--
-- Acrescenta as duas categorias à lista nas funções de INSERT e UPDATE,
-- preservando o restante da definição que está em produção.
DO $mig$
DECLARE
  _fn text;
  _def text;
  _new text;
BEGIN
  FOREACH _fn IN ARRAY ARRAY['public.payment_to_account_entry', 'public.payment_update_account_entry'] LOOP
    _def := pg_get_functiondef(_fn::regproc);
    IF position('''escolinha tenis''' IN _def) > 0 THEN
      CONTINUE;
    END IF;
    _new := replace(
      _def,
      '''ranking feminino'', ''ranking dupla'')',
      '''ranking feminino'', ''ranking dupla'', ''escolinha tenis'', ''escolinha pickleball'')'
    );
    IF _new = _def THEN
      RAISE EXCEPTION 'Lista de categorias não encontrada em %', _fn;
    END IF;
    EXECUTE _new;
  END LOOP;
END
$mig$;

-- Reprocessa pagamentos de escolinha já lançados com Crédito/Débito em C/C
-- que ficaram sem lançamento na conta corrente (o trigger de UPDATE cria).
UPDATE public.payments p
SET notes = p.notes
FROM public.client_categories cc
WHERE cc.id = p.category_id
  AND cc.name IN ('Escolinha Tenis', 'Escolinha Pickleball')
  AND p.client_id IS NOT NULL
  AND p.to_account = true
  AND p.account_direction IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.account_entries e WHERE e.payment_id = p.id);
