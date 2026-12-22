-- Categorias renomeadas pela recepção:
--   "Mensalista"     -> "Conta Corrente"
--   "Aluguel quadra" -> "Aluguel quadra avulsa"
--
-- O banco reconhece estas categorias pelo NOME. Sem este ajuste, lançamento em
-- "Conta Corrente" deixa de gerar movimento na conta do cliente, o aluguel de
-- quadra avulsa deixa de virar débito quando fica pendente, e o alerta de limite
-- de débito ignora os clientes da categoria. Os nomes antigos continuam valendo.
-- (O app faz o mesmo em src/lib/category.ts — CATEGORY_ALIASES.)

CREATE OR REPLACE FUNCTION public.is_avulso_category_norm(_norm text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(_norm, '') IN ('avulso', 'aluguel quadra', 'aluguel de quadra', 'aluguel quadra avulsa');
$$;

-- Reescreve as funções a partir da definição que já está no banco (só troca o
-- trecho do nome), pra não copiar corpo de função e correr risco de divergir.
DO $migr$
DECLARE
  _spec text[];
  _specs text[][] := ARRAY[
    ARRAY['payment_to_account_entry',
          $a$'mensalista', 'debito avulso'$a$,
          $b$'mensalista', 'conta corrente', 'debito avulso'$b$],
    ARRAY['payment_update_account_entry',
          $a$'mensalista', 'debito avulso'$a$,
          $b$'mensalista', 'conta corrente', 'debito avulso'$b$],
    ARRAY['debt_limit_alerts_list',
          $a$lower(cc.name) = 'mensalista'$a$,
          $b$lower(btrim(cc.name)) IN ('mensalista', 'conta corrente')$b$],
    ARRAY['debt_limit_check_and_alert',
          $a$lower(cc.name) = 'mensalista'$a$,
          $b$lower(btrim(cc.name)) IN ('mensalista', 'conta corrente')$b$],
    ARRAY['_client_remaining_sessions_amount',
          $a$lower(trim(COALESCE(_category_name, ''))) = 'mensalista'$a$,
          $b$lower(trim(COALESCE(_category_name, ''))) IN ('mensalista', 'conta corrente')$b$]
  ];
  _i int;
  _oid oid;
  _def text;
BEGIN
  FOR _i IN 1 .. array_length(_specs, 1) LOOP
    FOR _oid IN
      SELECT p.oid FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = _specs[_i][1]
    LOOP
      _def := pg_get_functiondef(_oid);
      IF position(_specs[_i][3] IN _def) > 0 THEN
        CONTINUE; -- já ajustada
      END IF;
      IF position(_specs[_i][2] IN _def) = 0 THEN
        RAISE EXCEPTION 'Função % mudou: trecho esperado não encontrado', _specs[_i][1];
      END IF;
      EXECUTE replace(_def, _specs[_i][2], _specs[_i][3]);
    END LOOP;
  END LOOP;
END
$migr$;
