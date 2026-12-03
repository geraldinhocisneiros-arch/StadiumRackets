-- Mensalidades da escolinha geradas automaticamente todo dia 1.
--
-- Até aqui alguém precisava abrir Turmas → "Gerar mensalidades" (Kids/Tênis
-- e Pickleball) todo mês. Esquecer = aluno com crédito adiantado "sobrando"
-- e receita que não foi cobrada; não há outro alerta.
--
-- 1) Os geradores/prévias exigem usuário da equipe logado (auth.uid()). O
--    pg_cron roda sem usuário, como "postgres" — o mesmo session_user do SQL
--    do painel. Pelo site (PostgREST) o session_user é sempre "authenticator",
--    então a liberação não abre nada para quem usa o app.
-- 2) escolinha_auto_generate_fees(): roda os dois geradores (idempotentes —
--    ON CONFLICT por aluno/mês) e avisa a equipe no sino com o resumo e quem
--    ficou de fora por falta de valor no cadastro.
-- 3) pg_cron: dia 1, 00:05 de Recife (03:05 UTC).
DO $mig$
DECLARE
  _fn text;
  _def text;
  _new text;
BEGIN
  FOREACH _fn IN ARRAY ARRAY[
    'public.tennis_school_generate_fees',
    'public.tennis_school_fee_preview',
    'public.pickleball_class_generate_fees',
    'public.pickleball_class_fee_preview'
  ] LOOP
    _def := pg_get_functiondef(_fn::regproc);
    IF position('session_user = ''postgres''' IN _def) > 0 THEN
      CONTINUE;
    END IF;
    _new := replace(
      _def,
      'IF NOT public._is_class_staff(auth.uid()) THEN',
      'IF NOT (public._is_class_staff(auth.uid()) OR session_user = ''postgres'') THEN'
    );
    IF _new = _def THEN
      RAISE EXCEPTION 'Checagem de permissão não encontrada em %', _fn;
    END IF;
    EXECUTE _new;
  END LOOP;
END
$mig$;

CREATE OR REPLACE FUNCTION public.escolinha_auto_generate_fees(
  _month date DEFAULT date_trunc('month', (now() AT TIME ZONE 'America/Recife'))::date
)
RETURNS TABLE(program text, generated integer, total numeric, sem_valor integer, erro text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _m date := date_trunc('month', _month)::date;
  _label text := to_char(date_trunc('month', _month), 'MM/YYYY');
  _gen int;
  _tot numeric;
  _sv int;
  _sv_names text;
  _err text;
  _body text := '';
  _total_gen int := 0;
  _total_sum numeric := 0;
  _has_problem boolean := false;
  _staff record;
  _p text;
BEGIN
  FOREACH _p IN ARRAY ARRAY['kids', 'pickleball'] LOOP
    _gen := 0; _tot := 0; _sv := 0; _sv_names := NULL; _err := NULL;
    BEGIN
      IF _p = 'kids' THEN
        SELECT g.generated, g.total INTO _gen, _tot FROM public.tennis_school_generate_fees(_m) g;
        SELECT count(*), string_agg(pv.full_name, ', ' ORDER BY pv.full_name)
          INTO _sv, _sv_names
          FROM public.tennis_school_fee_preview(_m) pv WHERE pv.status = 'sem_valor';
      ELSE
        SELECT g.generated, g.total INTO _gen, _tot FROM public.pickleball_class_generate_fees(_m) g;
        SELECT count(*), string_agg(pv.full_name, ', ' ORDER BY pv.full_name)
          INTO _sv, _sv_names
          FROM public.pickleball_class_fee_preview(_m) pv WHERE pv.status = 'sem_valor';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      _err := SQLERRM;
    END;

    _total_gen := _total_gen + COALESCE(_gen, 0);
    _total_sum := _total_sum + COALESCE(_tot, 0);
    _body := _body
      || CASE WHEN _p = 'kids' THEN 'Escolinha Kids/Tênis' ELSE 'Pickleball' END || ': '
      || CASE
           WHEN _err IS NOT NULL THEN 'ERRO — ' || _err || '. Gere manualmente em Turmas.'
           ELSE COALESCE(_gen, 0) || ' lançada(s), ' || to_char(COALESCE(_tot, 0), 'FM999G999G990D00')
                || CASE WHEN COALESCE(_sv, 0) > 0
                        THEN '. SEM VALOR no cadastro (não cobrados): ' || _sv_names
                        ELSE '' END
         END
      || E'.\n';
    IF _err IS NOT NULL OR COALESCE(_sv, 0) > 0 THEN
      _has_problem := true;
    END IF;

    program := _p; generated := COALESCE(_gen, 0); total := COALESCE(_tot, 0);
    sem_valor := COALESCE(_sv, 0); erro := _err;
    RETURN NEXT;
  END LOOP;

  FOR _staff IN
    SELECT DISTINCT ur.user_id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin'::public.app_role, 'diretoria'::public.app_role, 'recepcionista'::public.app_role)
  LOOP
    INSERT INTO public.app_notifications (kind, user_id, title, body, requires_ack, metadata, dedup_key)
    VALUES (
      'escolinha_fees_generated',
      _staff.user_id,
      'Mensalidades ' || _label || ' geradas automaticamente'
        || CASE WHEN _has_problem THEN ' — atenção' ELSE '' END,
      rtrim(_body, E'\n'),
      _has_problem,
      jsonb_build_object('month', _m, 'generated', _total_gen, 'total', _total_sum),
      'escolinha_fees_generated|' || _m::text || '|' || _staff.user_id::text
    )
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.escolinha_auto_generate_fees(date) FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'escolinha_mensalidades_dia_1';
SELECT cron.schedule(
  'escolinha_mensalidades_dia_1',
  '5 3 1 * *',
  $cron$ SELECT public.escolinha_auto_generate_fees(); $cron$
);
