-- Histórico de turmas do cliente (perfil do cliente e "Meus clientes" do
-- professor): frequência na chamada, reposições feitas e aulas avulsas.
--
-- Uma linha por aula prevista na matrícula (client_schedules.class_id) dentro
-- do período, já com o status da chamada (client_schedule_attendance). Aula
-- passada sem chamada volta com status NULL = "sem marcação" — de propósito:
-- o buraco na chamada tem que aparecer, não virar presença nem falta.
-- Aula de hoje só entra se já foi marcada (pode ainda não ter acontecido).
--
-- Quem vê: secretaria, diretoria e admin (_is_class_staff) — qualquer cliente;
-- professor — só clientes que ele enxerga (teacher_visible_client_ids).
-- O saldo de reposições continua vindo de pickleball_makeup_balance.

CREATE OR REPLACE FUNCTION public.client_class_history(
  _client_id uuid, _from date, _to date
) RETURNS TABLE(
  class_date date,
  start_time time,
  end_time time,
  class_id uuid,
  class_name text,
  program text,
  kind text,        -- 'turma' | 'reposicao' | 'avulso'
  status text,      -- chamada (só 'turma'); NULL = sem marcação
  amount numeric    -- valor da aula avulsa
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH allowed AS (
    SELECT public._is_class_staff(auth.uid())
        OR (public.has_role(auth.uid(), 'professor'::public.app_role)
            AND _client_id IN (SELECT public.teacher_visible_client_ids(auth.uid()))) AS ok
  ),
  today AS (SELECT (now() AT TIME ZONE 'America/Recife')::date AS d),
  enr AS (
    SELECT cs.id, cs.weekday, cs.start_time, cs.end_time, pc.id AS class_id,
           pc.name, pc.program,
           GREATEST(COALESCE(cs.valid_from, cs.created_at::date),
                    COALESCE(pc.valid_from, '-infinity'::date), _from) AS d0,
           LEAST(COALESCE(cs.valid_until, 'infinity'::date),
                 COALESCE(pc.valid_until, 'infinity'::date), _to,
                 (SELECT d FROM today)) AS d1
    FROM public.client_schedules cs
    JOIN public.pickleball_classes pc ON pc.id = cs.class_id
    WHERE cs.client_id = _client_id
  ),
  expected AS (
    SELECT e.id AS schedule_id, g::date AS d
    FROM enr e,
         generate_series(e.d0, e.d1, interval '1 day') g
    WHERE e.d0 <= e.d1 AND EXTRACT(DOW FROM g)::int = e.weekday
  ),
  marked AS (
    SELECT a.client_schedule_id AS schedule_id, a.attendance_date AS d, a.status
    FROM public.client_schedule_attendance a
    JOIN enr e ON e.id = a.client_schedule_id
    WHERE a.attendance_date BETWEEN _from AND _to
  ),
  turma AS (
    SELECT COALESCE(m.schedule_id, x.schedule_id) AS schedule_id,
           COALESCE(m.d, x.d) AS d, m.status
    FROM expected x
    FULL JOIN marked m ON m.schedule_id = x.schedule_id AND m.d = x.d
  )
  SELECT t.d, e.start_time, e.end_time, e.class_id, e.name, e.program,
         'turma'::text, t.status, NULL::numeric
  FROM turma t JOIN enr e ON e.id = t.schedule_id
  WHERE (SELECT ok FROM allowed)
    AND (t.status IS NOT NULL OR t.d < (SELECT d FROM today))
  UNION ALL
  SELECT mk.class_date, pc.start_time, pc.end_time, pc.id, pc.name, pc.program,
         'reposicao', NULL, NULL
  FROM public.pickleball_class_makeups mk
  JOIN public.pickleball_classes pc ON pc.id = mk.class_id
  WHERE (SELECT ok FROM allowed)
    AND mk.client_id = _client_id AND mk.class_date BETWEEN _from AND _to
  UNION ALL
  SELECT di.class_date, pc.start_time, pc.end_time, pc.id, pc.name, pc.program,
         'avulso', NULL, di.amount
  FROM public.class_drop_ins di
  JOIN public.pickleball_classes pc ON pc.id = di.class_id
  WHERE (SELECT ok FROM allowed)
    AND di.client_id = _client_id AND di.class_date BETWEEN _from AND _to
  ORDER BY 1 DESC, 2 DESC;
$$;
REVOKE ALL ON FUNCTION public.client_class_history(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_class_history(uuid, date, date) TO authenticated;

-- Saldo de reposições: professor também só dos clientes que ele enxerga.
-- (Antes: qualquer professor via o saldo de qualquer cliente.)
CREATE OR REPLACE FUNCTION public.pickleball_makeup_balance(_client_ids uuid[], _program text DEFAULT NULL)
RETURNS TABLE(client_id uuid, earned integer, used integer, available integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH ids AS (SELECT DISTINCT unnest(_client_ids) AS client_id),
  e AS (
    SELECT cs.client_id, count(*)::int AS n
    FROM public.client_schedule_attendance a
    JOIN public.client_schedules cs ON cs.id = a.client_schedule_id
    JOIN public.pickleball_classes pc ON pc.id = cs.class_id
    WHERE a.status IN ('cancelled_ok', 'cancelled_late_waived')
      AND cs.client_id = ANY(_client_ids)
      AND (_program IS NULL OR pc.program = _program)
    GROUP BY cs.client_id
  ),
  u AS (
    SELECT mk.client_id, count(*)::int AS n
    FROM public.pickleball_class_makeups mk
    JOIN public.pickleball_classes pc ON pc.id = mk.class_id
    WHERE mk.client_id = ANY(_client_ids)
      AND (_program IS NULL OR pc.program = _program)
    GROUP BY mk.client_id
  )
  SELECT ids.client_id, COALESCE(e.n, 0), COALESCE(u.n, 0), COALESCE(e.n, 0) - COALESCE(u.n, 0)
  FROM ids LEFT JOIN e ON e.client_id = ids.client_id LEFT JOIN u ON u.client_id = ids.client_id
  WHERE public._is_class_staff(auth.uid())
     OR (public.has_role(auth.uid(), 'professor'::public.app_role)
         AND ids.client_id IN (SELECT public.teacher_visible_client_ids(auth.uid())));
$$;
REVOKE ALL ON FUNCTION public.pickleball_makeup_balance(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pickleball_makeup_balance(uuid[], text) TO authenticated;
