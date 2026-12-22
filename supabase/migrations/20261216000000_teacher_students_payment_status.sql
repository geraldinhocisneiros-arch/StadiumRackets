-- Situação de pagamento dos alunos de cada professor.
--
-- O professor (papel "professor") passa a ver, na tela "Meus alunos", quais dos
-- SEUS alunos estão em dia e quais têm saldo em aberto, para ajudar a recepção
-- na cobrança. É somente leitura e devolve só o resumo (valor em aberto, desde
-- quando e último pagamento) — nunca o extrato nem as formas de pagamento.
--
-- Alunos do professor = professor principal do cadastro (clients.teacher_id) +
-- professores adicionais (client_teachers). Mesma regra de débito em aberto do
-- clients_open_debt: saldo da conta corrente negativo, cliente ativo, fora da
-- lista de exceções do limite de débito.
--
-- Professor só enxerga os próprios alunos. Admin/diretoria/recepção podem
-- passar _teacher_id para conferir o que determinado professor está vendo.

CREATE OR REPLACE FUNCTION public.teacher_students_payment_status(_teacher_id uuid DEFAULT NULL)
RETURNS TABLE(
  client_id uuid,
  full_name text,
  debt_amount numeric,
  open_items integer,
  open_since date,
  last_payment_date date,
  in_exception boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _is_staff boolean;
  _tid uuid;
BEGIN
  IF _uid IS NULL THEN
    RETURN;
  END IF;

  _is_staff :=
    public.has_role(_uid, 'admin'::public.app_role)
    OR public.has_role(_uid, 'diretoria'::public.app_role)
    OR public.has_role(_uid, 'recepcionista'::public.app_role);

  IF _is_staff THEN
    _tid := _teacher_id;
  ELSIF public.has_role(_uid, 'professor'::public.app_role) THEN
    SELECT t.id INTO _tid FROM public.teachers t WHERE t.user_id = _uid AND t.active LIMIT 1;
  END IF;

  IF _tid IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH mine AS (
    SELECT c.id AS cid FROM public.clients c WHERE c.teacher_id = _tid
    UNION
    SELECT ct.client_id FROM public.client_teachers ct WHERE ct.teacher_id = _tid
  ),
  bal AS (
    SELECT
      ae.client_id AS cid,
      SUM(CASE WHEN ae.entry_type = 'credito' THEN ae.amount ELSE -ae.amount END) AS saldo,
      MAX(CASE WHEN ae.entry_type = 'credito' THEN ae.entry_date END) AS last_credit
    FROM public.account_entries ae
    WHERE ae.client_id IN (SELECT cid FROM mine)
    GROUP BY ae.client_id
  ),
  ordered AS (
    -- Saldo corrente por lançamento: o débito "em aberto" são os débitos
    -- lançados desde a última vez que a conta ficou zerada/positiva
    -- (mesma lógica do client_open_debt_items).
    SELECT ae.client_id AS cid, ae.entry_type, ae.entry_date,
           ROW_NUMBER() OVER w AS pos,
           SUM(CASE WHEN ae.entry_type = 'credito' THEN ae.amount ELSE -ae.amount END)
             OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running
    FROM public.account_entries ae
    WHERE ae.client_id IN (SELECT cid FROM mine)
    WINDOW w AS (PARTITION BY ae.client_id ORDER BY ae.entry_date, ae.created_at, ae.id)
  ),
  last_ok AS (
    SELECT o.cid, COALESCE(MAX(o.pos) FILTER (WHERE o.running >= 0), 0) AS pos
    FROM ordered o GROUP BY o.cid
  ),
  items AS (
    SELECT o.cid, COUNT(*)::integer AS n, MIN(o.entry_date) AS since
    FROM ordered o JOIN last_ok l ON l.cid = o.cid
    WHERE o.pos > l.pos AND o.entry_type = 'debito'
    GROUP BY o.cid
  )
  SELECT
    c.id,
    c.full_name,
    CASE WHEN COALESCE(b.saldo, 0) < 0 THEN (-b.saldo)::numeric ELSE 0::numeric END,
    CASE WHEN COALESCE(b.saldo, 0) < 0 THEN COALESCE(i.n, 0) ELSE 0 END,
    CASE WHEN COALESCE(b.saldo, 0) < 0 THEN i.since ELSE NULL END,
    b.last_credit,
    EXISTS (SELECT 1 FROM public.debt_limit_exceptions e WHERE e.client_id = c.id AND e.active)
  FROM mine m
  JOIN public.clients c ON c.id = m.cid
  LEFT JOIN bal b ON b.cid = c.id
  LEFT JOIN items i ON i.cid = c.id
  WHERE c.active
  ORDER BY c.full_name;
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_students_payment_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teacher_students_payment_status(uuid) TO authenticated, service_role;
