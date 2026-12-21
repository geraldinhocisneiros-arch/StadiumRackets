-- "Nova tarefa adicionada": a mensagem agora leva a tarefa inteira (descrição,
-- prazo, prioridade, responsáveis, supervisor e quem passou a tarefa), pra
-- pessoa ler tudo no próprio aviso, sem abrir a Gestão.

-- Nome curto de quem pode ser responsável/supervisor (igual a src/lib/task-people.ts).
CREATE OR REPLACE FUNCTION public.task_person_label(_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE _id
    WHEN 'a196c1ea-56ac-47a1-9440-018a6835e95a'::uuid THEN 'Johny'
    WHEN '20e6092a-50dd-4fd6-af78-a056cb4f5bb0'::uuid THEN 'Geraldo'
    WHEN 'e8e8128d-0074-4a07-8c48-5a068375b963'::uuid THEN 'Daniela'
    WHEN '47df7655-d623-4a14-9d29-a62aa0f5e562'::uuid THEN 'Kiu'
    WHEN '13d0ae52-b4eb-41b4-9661-fcd5ea17bdc6'::uuid THEN 'Vanessa'
    ELSE coalesce(
      (SELECT NULLIF(split_part(btrim(coalesce(p.full_name, '')), ' ', 1), '')
         FROM public.profiles p WHERE p.id = _id),
      'Alguém')
  END;
$$;

CREATE OR REPLACE FUNCTION public.notify_task_assigned()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _task record;
  _who text;
  _body text;
BEGIN
  SELECT title, description, next_followup_at, priority, status, supervisor_id, created_by
    INTO _task FROM public.tasks WHERE id = NEW.task_id;
  IF NOT FOUND OR _task.status IN ('concluida'::public.task_status, 'cancelada'::public.task_status) THEN
    RETURN NEW;
  END IF;

  -- AFTER ROW roda no fim do comando: todos os responsáveis marcados já estão na tabela.
  SELECT string_agg(public.task_person_label(a.user_id), ' + '
                    ORDER BY public.task_person_label(a.user_id))
    INTO _who
    FROM public.task_assignees a WHERE a.task_id = NEW.task_id;

  _body := '"' || _task.title || '"';
  IF _task.description IS NOT NULL AND btrim(_task.description) <> '' THEN
    _body := _body || E'\n\n' || btrim(_task.description);
  END IF;
  _body := _body
    || E'\n\nPrazo: ' || CASE WHEN _task.next_followup_at IS NOT NULL
                              THEN to_char(_task.next_followup_at, 'DD/MM/YYYY')
                              ELSE 'sem prazo definido' END
    || E'\nPrioridade: ' || CASE _task.priority::text
                              WHEN 'alta' THEN 'Alta'
                              WHEN 'media' THEN 'Média'
                              ELSE 'Baixa' END
    || E'\nResponsáveis: ' || coalesce(_who, public.task_person_label(NEW.user_id));
  IF _task.supervisor_id IS NOT NULL THEN
    _body := _body || E'\nSupervisor: ' || public.task_person_label(_task.supervisor_id);
  END IF;
  _body := _body || E'\nPassada por: ' || public.task_person_label(_task.created_by);

  INSERT INTO public.app_notifications
    (kind, user_id, title, body, requires_ack, metadata, dedup_key)
  VALUES (
    'task_assigned',
    NEW.user_id,
    'Nova tarefa adicionada',
    _body,
    true,
    jsonb_build_object('task_id', NEW.task_id),
    'task_assigned:' || NEW.task_id::text || ':' || NEW.user_id::text
  )
  ON CONFLICT (dedup_key) DO NOTHING;

  RETURN NEW;
END;
$$;
