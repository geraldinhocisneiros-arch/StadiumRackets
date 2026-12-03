-- Mensalidade só para quem está matriculado em turma.
--
-- O valor da mensalidade sai da frequência (dias por semana na turma). Quem
-- está só na categoria Escolinha (sem turma) não tem frequência conhecida —
-- o sistema assumia 1x e cobrava R$ 200 de quem treina 2x, ou cobrava quem
-- nem é aluno. Agora essas linhas aparecem na prévia como 'sem_turma' e os
-- geradores (manual e automático do dia 1), que só lançam 'gerar', não os
-- cobram. A recepção matricula o aluno na turma e a cobrança passa a sair.

CREATE OR REPLACE FUNCTION public.tennis_school_fee_preview(_month date)
 RETURNS TABLE(client_id uuid, full_name text, amount numeric, classes text, status text, from_category boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _m date := date_trunc('month', _month)::date;
  _m_end date := (date_trunc('month', _month) + interval '1 month - 1 day')::date;
  _desc text := public._tennis_fee_description(date_trunc('month', _month)::date);
BEGIN
  IF NOT (public._is_class_staff(auth.uid()) OR session_user = 'postgres') THEN
    RAISE EXCEPTION 'Sem permissão.';
  END IF;
  RETURN QUERY
  WITH m AS (
    SELECT cs.client_id, count(*)::int AS n,
           string_agg(pc.name || ' (' || (ARRAY['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'])[pc.weekday + 1]
                      || ' ' || to_char(pc.start_time, 'HH24:MI') || ')', ', ' ORDER BY pc.weekday, pc.start_time) AS classes,
           true AS in_class
    FROM public.client_schedules cs
    JOIN public.pickleball_classes pc ON pc.id = cs.class_id
    WHERE pc.program = 'kids'
      AND (cs.valid_from IS NULL OR cs.valid_from <= _m_end)
      AND (cs.valid_until IS NULL OR cs.valid_until >= _m)
    GROUP BY cs.client_id
  ),
  cat AS (
    SELECT c.id AS client_id, 1 AS n, 'Sem turma (categoria)'::text AS classes, false AS in_class
    FROM public.clients c
    JOIN public.client_categories cc ON cc.id = c.category_id
    WHERE c.active
      AND public._is_kids_category(cc.name)
      AND NOT EXISTS (SELECT 1 FROM m WHERE m.client_id = c.id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.client_schedules cs2
        JOIN public.pickleball_classes pc2 ON pc2.id = cs2.class_id
        WHERE cs2.client_id = c.id
          AND pc2.program = 'kids'
          AND pc2.valid_until IS NOT NULL
          AND pc2.valid_until < _m
      )
  ),
  todos AS (
    SELECT t.client_id, t.classes, t.in_class, c.kids_avulso,
           COALESCE(c.custom_amount,
                    CASE WHEN public._is_kids_category(cc.name) THEN cc.default_amount * t.n END,
                    0)::numeric AS amount
    FROM (SELECT * FROM m UNION ALL SELECT * FROM cat) t
    JOIN public.clients c ON c.id = t.client_id
    LEFT JOIN public.client_categories cc ON cc.id = c.category_id
  )
  SELECT t.client_id, c.full_name, t.amount, t.classes,
    CASE
      WHEN EXISTS (SELECT 1 FROM public.tennis_school_billing b
                   WHERE b.client_id = t.client_id AND b.reference_month = _m) THEN 'ja_gerada'
      WHEN EXISTS (SELECT 1 FROM public.account_entries e
                   WHERE e.client_id = t.client_id AND e.entry_type = 'debito' AND e.description = _desc) THEN 'ja_lancada'
      WHEN t.kids_avulso THEN 'avulso'
      WHEN NOT t.in_class THEN 'sem_turma'
      WHEN t.amount <= 0 THEN 'sem_valor'
      ELSE 'gerar'
    END,
    true
  FROM todos t JOIN public.clients c ON c.id = t.client_id
  ORDER BY c.full_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pickleball_class_fee_preview(_month date)
 RETURNS TABLE(client_id uuid, full_name text, amount numeric, classes text, status text, from_category boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _m date := date_trunc('month', _month)::date;
  _m_end date := (date_trunc('month', _month) + interval '1 month - 1 day')::date;
  _desc text := public._pickleball_fee_description(date_trunc('month', _month)::date);
BEGIN
  IF NOT (public._is_class_staff(auth.uid()) OR session_user = 'postgres') THEN
    RAISE EXCEPTION 'Sem permissão.';
  END IF;
  RETURN QUERY
  WITH m AS (
    SELECT cs.client_id,
           string_agg(pc.name || ' (' || (ARRAY['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'])[pc.weekday + 1]
                      || ' ' || to_char(pc.start_time, 'HH24:MI') || ')', ', ' ORDER BY pc.weekday, pc.start_time) AS classes,
           true AS in_class
    FROM public.client_schedules cs
    JOIN public.pickleball_classes pc ON pc.id = cs.class_id
    WHERE pc.program = 'pickleball'
      AND (cs.valid_from IS NULL OR cs.valid_from <= _m_end)
      AND (cs.valid_until IS NULL OR cs.valid_until >= _m)
    GROUP BY cs.client_id
  ),
  cat AS (
    SELECT c.id AS client_id,
           'Sem turma (categoria Escolinha Pickleball)'::text AS classes,
           false AS in_class
    FROM public.clients c
    JOIN public.client_categories cc ON cc.id = c.category_id
    WHERE c.active
      AND lower(btrim(cc.name)) = 'escolinha pickleball'
      AND NOT EXISTS (SELECT 1 FROM m WHERE m.client_id = c.id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.client_schedules cs2
        JOIN public.pickleball_classes pc2 ON pc2.id = cs2.class_id
        WHERE cs2.client_id = c.id
          AND pc2.program = 'pickleball'
          AND pc2.valid_until IS NOT NULL
          AND pc2.valid_until < _m
      )
  ),
  todos AS (
    SELECT t.client_id, t.classes, t.in_class,
           COALESCE(c.custom_amount,
                    CASE WHEN lower(btrim(cc.name)) = 'escolinha pickleball' THEN cc.default_amount END,
                    0)::numeric AS amount
    FROM (SELECT * FROM m UNION ALL SELECT * FROM cat) t
    JOIN public.clients c ON c.id = t.client_id
    LEFT JOIN public.client_categories cc ON cc.id = c.category_id
  )
  SELECT t.client_id, c.full_name, t.amount, t.classes,
    CASE
      WHEN EXISTS (SELECT 1 FROM public.pickleball_class_billing b
                   WHERE b.client_id = t.client_id AND b.reference_month = _m) THEN 'ja_gerada'
      WHEN EXISTS (SELECT 1 FROM public.account_entries e
                   WHERE e.client_id = t.client_id AND e.entry_type = 'debito' AND e.description = _desc) THEN 'ja_lancada'
      WHEN NOT t.in_class THEN 'sem_turma'
      WHEN t.amount <= 0 THEN 'sem_valor'
      ELSE 'gerar'
    END,
    true
  FROM todos t JOIN public.clients c ON c.id = t.client_id
  ORDER BY c.full_name;
END;
$function$;

-- Aviso do dia 1: inclui quantos ficaram de fora por não estarem em turma.
DO $mig$
DECLARE
  _def text := pg_get_functiondef('public.escolinha_auto_generate_fees(date)'::regprocedure);
  _new text;
BEGIN
  IF position('sem_turma' IN _def) > 0 THEN
    RETURN;
  END IF;
  _new := _def;
  _new := replace(_new, '  _sv_names text;', '  _sv_names text;' || chr(10) || '  _st int;');
  _new := replace(_new, '_sv := 0; _sv_names := NULL; _err := NULL;', '_sv := 0; _sv_names := NULL; _st := 0; _err := NULL;');
  _new := replace(_new,
    'FROM public.tennis_school_fee_preview(_m) pv WHERE pv.status = ''sem_valor'';',
    'FROM public.tennis_school_fee_preview(_m) pv WHERE pv.status = ''sem_valor'';' || chr(10) ||
    '        SELECT count(*) INTO _st FROM public.tennis_school_fee_preview(_m) pv WHERE pv.status = ''sem_turma'';');
  _new := replace(_new,
    'FROM public.pickleball_class_fee_preview(_m) pv WHERE pv.status = ''sem_valor'';',
    'FROM public.pickleball_class_fee_preview(_m) pv WHERE pv.status = ''sem_valor'';' || chr(10) ||
    '        SELECT count(*) INTO _st FROM public.pickleball_class_fee_preview(_m) pv WHERE pv.status = ''sem_turma'';');
  _new := replace(_new,
    '                        ELSE '''' END',
    '                        ELSE '''' END' || chr(10) ||
    '                || CASE WHEN COALESCE(_st, 0) > 0' || chr(10) ||
    '                        THEN ''. '' || _st || '' na categoria SEM TURMA (não cobrados — matricular na turma)''' || chr(10) ||
    '                        ELSE '''' END');
  _new := replace(_new,
    'IF _err IS NOT NULL OR COALESCE(_sv, 0) > 0 THEN',
    'IF _err IS NOT NULL OR COALESCE(_sv, 0) > 0 OR COALESCE(_st, 0) > 0 THEN');
  IF position('  _st int;' IN _new) = 0
     OR position('_st := 0;' IN _new) = 0
     OR (length(_new) - length(replace(_new, 'pv.status = ''sem_turma''', ''))) / length('pv.status = ''sem_turma''') <> 2
     OR position('matricular na turma' IN _new) = 0
     OR position('OR COALESCE(_st, 0) > 0 THEN' IN _new) = 0 THEN
    RAISE EXCEPTION 'Não consegui ajustar escolinha_auto_generate_fees';
  END IF;
  EXECUTE _new;
END
$mig$;
