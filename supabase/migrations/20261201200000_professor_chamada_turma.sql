-- Professor faz a chamada das PRÓPRIAS turmas (pickleball e Escolinha Kids).
--
-- Antes só admin/diretoria/recepção (_is_class_staff) podiam marcar
-- Veio/Faltou/Cancelou e lançar reposição. Agora o professor responsável pela
-- turma (pickleball_classes.teacher_id) também pode, pelo mapa dele.
--
-- Continua só com a equipe:
--   * abonar / tirar abono de cancelamento fora do prazo (dá reposição);
--   * aluno avulso (gera débito na conta do cliente).

CREATE OR REPLACE FUNCTION public._can_take_class_roll(_uid uuid, _class_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT public._is_class_staff(_uid)
      OR (
        public.has_role(_uid, 'professor'::public.app_role)
        AND EXISTS (
          SELECT 1
            FROM public.pickleball_classes pc
            JOIN public.teachers t ON t.id = pc.teacher_id
           WHERE pc.id = _class_id AND t.user_id = _uid
        )
      );
$$;

REVOKE ALL ON FUNCTION public._can_take_class_roll(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._can_take_class_roll(uuid, uuid) TO authenticated;

-- Chamada -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pickleball_class_mark_attendance(
  _schedule_id uuid, _date date, _status text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _cs public.client_schedules%ROWTYPE;
  _cur text;
  _new text := _status;
  _starts timestamptz;
BEGIN
  SELECT * INTO _cs FROM public.client_schedules WHERE id = _schedule_id;
  IF _cs.id IS NULL OR _cs.class_id IS NULL THEN
    RAISE EXCEPTION 'Matrícula de turma não encontrada.';
  END IF;
  IF NOT public._can_take_class_roll(auth.uid(), _cs.class_id) THEN
    RAISE EXCEPTION 'Sem permissão para fazer a chamada desta turma.';
  END IF;
  IF _status IN ('cancelled_late_waived', 'cancelled_late_charged')
     AND NOT public._is_class_staff(auth.uid()) THEN
    RAISE EXCEPTION 'Só a recepção/diretoria pode abonar cancelamento.';
  END IF;
  IF _date IS NULL OR EXTRACT(DOW FROM _date)::int <> _cs.weekday
     OR (_cs.valid_from IS NOT NULL AND _cs.valid_from > _date)
     OR (_cs.valid_until IS NOT NULL AND _cs.valid_until < _date) THEN
    RAISE EXCEPTION 'O aluno não tem aula dessa turma nesse dia.';
  END IF;

  SELECT status INTO _cur FROM public.client_schedule_attendance
  WHERE client_schedule_id = _schedule_id AND attendance_date = _date;

  IF _new = 'cancelled' THEN
    _starts := (_date + _cs.start_time) AT TIME ZONE 'America/Recife';
    _new := CASE WHEN now() <= _starts - interval '12 hours'
                 THEN 'cancelled_ok' ELSE 'cancelled_late_charged' END;
    IF _cur IN ('cancelled_ok', 'cancelled_late_waived', 'cancelled_late_charged') THEN
      RETURN _cur;
    END IF;
  ELSIF _new = 'cancelled_late_waived' THEN
    IF _cur IS DISTINCT FROM 'cancelled_late_charged' THEN
      RAISE EXCEPTION 'Só dá para abonar um cancelamento fora do prazo.';
    END IF;
  ELSIF _new = 'cancelled_late_charged' THEN
    IF _cur IS DISTINCT FROM 'cancelled_late_waived' THEN
      RAISE EXCEPTION 'Esse cancelamento não está abonado.';
    END IF;
  ELSIF _new IS NOT NULL AND _new NOT IN ('came', 'no_show') THEN
    RAISE EXCEPTION 'Situação inválida.';
  END IF;

  IF _cur IN ('cancelled_ok', 'cancelled_late_waived')
     AND _new IS DISTINCT FROM 'cancelled_ok' AND _new IS DISTINCT FROM 'cancelled_late_waived'
     AND (SELECT b.available FROM public.pickleball_makeup_balance(
            ARRAY[_cs.client_id], public._class_program(_cs.class_id)) b) <= 0 THEN
    RAISE EXCEPTION 'A reposição desse cancelamento já foi usada. Remova a reposição antes de mudar.';
  END IF;

  IF _new IS NULL THEN
    DELETE FROM public.client_schedule_attendance
    WHERE client_schedule_id = _schedule_id AND attendance_date = _date;
    RETURN NULL;
  END IF;

  INSERT INTO public.client_schedule_attendance
    (client_schedule_id, attendance_date, status, amount, created_by)
  VALUES (_schedule_id, _date, _new, NULL, auth.uid())
  ON CONFLICT (client_schedule_id, attendance_date)
  DO UPDATE SET status = EXCLUDED.status, amount = NULL, payment_id = NULL, updated_at = now();
  RETURN _new;
END;
$$;

-- Reposição: lançar ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pickleball_class_add_makeup(
  _class_id uuid, _client_id uuid, _date date
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _c public.pickleball_classes%ROWTYPE;
  _id uuid;
BEGIN
  IF NOT public._can_take_class_roll(auth.uid(), _class_id) THEN
    RAISE EXCEPTION 'Sem permissão para lançar reposição nesta turma.';
  END IF;
  SELECT * INTO _c FROM public.pickleball_classes WHERE id = _class_id FOR UPDATE;
  IF _c.id IS NULL THEN RAISE EXCEPTION 'Turma não encontrada.'; END IF;
  IF EXTRACT(DOW FROM _date)::int <> _c.weekday
     OR (_c.valid_from IS NOT NULL AND _c.valid_from > _date)
     OR (_c.valid_until IS NOT NULL AND _c.valid_until < _date) THEN
    RAISE EXCEPTION 'Essa turma não tem aula nesse dia.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.client_schedules
    WHERE class_id = _class_id AND client_id = _client_id
      AND (valid_from IS NULL OR valid_from <= _date)
      AND (valid_until IS NULL OR valid_until >= _date)
  ) THEN
    RAISE EXCEPTION 'Esse aluno já é desta turma — marque a presença na chamada.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.class_drop_ins
    WHERE class_id = _class_id AND client_id = _client_id AND class_date = _date
  ) THEN
    RAISE EXCEPTION 'Esse aluno já está lançado como avulso nesta aula.';
  END IF;
  IF COALESCE((SELECT b.available FROM public.pickleball_makeup_balance(ARRAY[_client_id], _c.program) b), 0) <= 0 THEN
    RAISE EXCEPTION 'Esse aluno não tem reposição disponível.';
  END IF;
  IF _c.capacity IS NOT NULL AND public._class_occupied_on(_class_id, _date) >= _c.capacity THEN
    RAISE EXCEPTION 'Turma cheia nesse dia (% vagas). Só abre vaga se algum aluno cancelar.', _c.capacity;
  END IF;

  INSERT INTO public.pickleball_class_makeups (client_id, class_id, class_date)
  VALUES (_client_id, _class_id, _date)
  RETURNING id INTO _id;
  RETURN _id;
END;
$$;

-- Reposição: remover ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pickleball_class_remove_makeup(_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _class uuid;
BEGIN
  SELECT class_id INTO _class FROM public.pickleball_class_makeups WHERE id = _id;
  IF _class IS NULL THEN RETURN; END IF;
  IF NOT public._can_take_class_roll(auth.uid(), _class) THEN
    RAISE EXCEPTION 'Sem permissão.';
  END IF;
  DELETE FROM public.pickleball_class_makeups WHERE id = _id;
END;
$$;

-- Mapa do professor: passa a saber qual horário é turma (cor própria e
-- clique abre a chamada em vez de "cancelar aula").
CREATE OR REPLACE FUNCTION public.teacher_map_schedules(_weekday integer, _date date DEFAULT NULL::date)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH my_teacher AS (
    SELECT id FROM public.teachers WHERE user_id = auth.uid()
  ),
  gate AS (
    SELECT 1 WHERE public.has_role(auth.uid(), 'professor'::public.app_role)
  )
  SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb), '[]'::jsonb) FROM (
    SELECT
      s.id, s.weekday, s.start_time, s.end_time, s.court,
      s.valid_from, s.valid_until,
      ((s.teacher_id IN (SELECT id FROM my_teacher))
        OR (c.teacher_id IN (SELECT id FROM my_teacher))) AS is_own,
      s.client_id,
      CASE WHEN c.id IS NOT NULL THEN jsonb_build_object('id', c.id, 'full_name', c.full_name) END AS clients,
      s.teacher_id,
      CASE WHEN t.id IS NOT NULL THEN jsonb_build_object('id', t.id, 'name', t.name) END AS teachers,
      CASE WHEN (s.teacher_id IN (SELECT id FROM my_teacher))
             OR (c.teacher_id IN (SELECT id FROM my_teacher))
           THEN s.notes END AS notes,
      s.class_id,
      CASE WHEN pc.id IS NOT NULL
           THEN jsonb_build_object('id', pc.id, 'name', pc.name, 'program', pc.program,
                                   'teacher_id', pc.teacher_id) END AS pickleball_classes
    FROM public.client_schedules s
    LEFT JOIN public.clients c ON c.id = s.client_id
    LEFT JOIN public.teachers t ON t.id = s.teacher_id
    LEFT JOIN public.pickleball_classes pc ON pc.id = s.class_id
    WHERE s.weekday = _weekday
      AND (_date IS NULL OR public.client_schedule_valid_on(s.valid_from, s.valid_until, _date))
      AND EXISTS (SELECT 1 FROM gate)
  ) x;
$$;
