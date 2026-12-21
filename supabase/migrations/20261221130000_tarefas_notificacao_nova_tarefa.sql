-- Aviso "Nova tarefa adicionada" para cada pessoa marcada como responsável.
--
-- Nasce no banco (gatilho em task_assignees), então não depende do navegador de
-- quem cria a tarefa. A tela de edição regrava a lista de responsáveis
-- (apaga e insere de novo); a chave única (task_id + user_id) em dedup_key
-- evita avisar de novo quem já tinha sido avisado por esta tarefa.

CREATE OR REPLACE FUNCTION public.notify_task_assigned()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _task record;
  _body text;
BEGIN
  SELECT title, next_followup_at, status INTO _task FROM public.tasks WHERE id = NEW.task_id;
  IF NOT FOUND OR _task.status IN ('concluida'::public.task_status, 'cancelada'::public.task_status) THEN
    RETURN NEW;
  END IF;

  _body := '"' || _task.title || '"'
    || CASE WHEN _task.next_followup_at IS NOT NULL
            THEN ' — prazo ' || to_char(_task.next_followup_at, 'DD/MM')
            ELSE '' END;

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

DROP TRIGGER IF EXISTS task_assignees_notify ON public.task_assignees;
CREATE TRIGGER task_assignees_notify
  AFTER INSERT ON public.task_assignees
  FOR EACH ROW EXECUTE FUNCTION public.notify_task_assigned();
