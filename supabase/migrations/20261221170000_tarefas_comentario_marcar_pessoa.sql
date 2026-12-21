-- Comentários da Gestão: marcar pessoas ("@Daniela") e avisar com pop-up.
--
-- * task_updates.mentions: quem foi marcado no comentário (só as 5 pessoas da
--   Gestão; o autor nunca recebe aviso dele mesmo).
-- * Quem é marcado passa a enxergar a tarefa e a conversa (ler e comentar), mesmo
--   sem ser responsável/supervisor — senão o botão "Abrir conversa" do aviso não
--   abriria nada. Marcar NÃO dá poder de concluir/editar a tarefa (isso continua
--   com is_task_participant).
-- * Cada pessoa marcada recebe um aviso que pede ciência (pop-up) com o texto.

ALTER TABLE public.task_updates
  ADD COLUMN IF NOT EXISTS mentions uuid[] NOT NULL DEFAULT '{}';

-- Marcado em algum comentário da tarefa.
CREATE OR REPLACE FUNCTION public.is_task_mentioned(_task_id uuid, _uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.task_updates u
    WHERE u.task_id = _task_id AND _uid = ANY (u.mentions)
  );
$$;
GRANT EXECUTE ON FUNCTION public.is_task_mentioned(uuid, uuid) TO authenticated;

-- Só as 5 pessoas da Gestão podem ser marcadas; tira duplicados e o próprio autor.
CREATE OR REPLACE FUNCTION public.task_updates_sanitize_mentions()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.mentions := coalesce((
    SELECT array_agg(DISTINCT m)
    FROM unnest(coalesce(NEW.mentions, '{}'::uuid[])) AS m
    WHERE m IN (
      'a196c1ea-56ac-47a1-9440-018a6835e95a'::uuid,
      '20e6092a-50dd-4fd6-af78-a056cb4f5bb0'::uuid,
      'e8e8128d-0074-4a07-8c48-5a068375b963'::uuid,
      '47df7655-d623-4a14-9d29-a62aa0f5e562'::uuid,
      '13d0ae52-b4eb-41b4-9661-fcd5ea17bdc6'::uuid
    )
    AND m <> NEW.author_id
  ), '{}'::uuid[]);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_updates_sanitize_mentions ON public.task_updates;
CREATE TRIGGER task_updates_sanitize_mentions
  BEFORE INSERT ON public.task_updates
  FOR EACH ROW EXECUTE FUNCTION public.task_updates_sanitize_mentions();

-- Aviso (pop-up com ciência) para cada pessoa marcada.
CREATE OR REPLACE FUNCTION public.notify_task_update_mentions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _title text;
  _m uuid;
BEGIN
  IF coalesce(array_length(NEW.mentions, 1), 0) = 0 THEN
    RETURN NEW;
  END IF;
  SELECT title INTO _title FROM public.tasks WHERE id = NEW.task_id;

  FOREACH _m IN ARRAY NEW.mentions LOOP
    INSERT INTO public.app_notifications
      (kind, user_id, title, body, requires_ack, metadata, dedup_key)
    VALUES (
      'task_comment_mention',
      _m,
      'Nova mensagem na Gestão',
      public.task_person_label(NEW.author_id) || ' marcou você na tarefa "' || coalesce(_title, '') || '":'
        || E'\n\n' || btrim(NEW.content),
      true,
      jsonb_build_object('task_id', NEW.task_id, 'update_id', NEW.id),
      'task_comment_mention:' || NEW.id::text || ':' || _m::text
    )
    ON CONFLICT (dedup_key) DO NOTHING;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_updates_notify_mentions ON public.task_updates;
CREATE TRIGGER task_updates_notify_mentions
  AFTER INSERT ON public.task_updates
  FOR EACH ROW EXECUTE FUNCTION public.notify_task_update_mentions();

-- Quem foi marcado vê a tarefa e a conversa e pode comentar.
DROP POLICY IF EXISTS tasks_select_scoped ON public.tasks;
CREATE POLICY tasks_select_scoped ON public.tasks FOR SELECT TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR public.has_role(auth.uid(), 'diretoria'::public.app_role)
  OR public.is_task_participant(id, auth.uid())
  OR public.is_task_mentioned(id, auth.uid())
);

DROP POLICY IF EXISTS task_updates_select_scoped ON public.task_updates;
CREATE POLICY task_updates_select_scoped ON public.task_updates FOR SELECT TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR public.has_role(auth.uid(), 'diretoria'::public.app_role)
  OR author_id = auth.uid()
  OR public.is_task_participant(task_id, auth.uid())
  OR public.is_task_mentioned(task_id, auth.uid())
);

DROP POLICY IF EXISTS task_updates_insert_scoped ON public.task_updates;
CREATE POLICY task_updates_insert_scoped ON public.task_updates FOR INSERT TO authenticated
WITH CHECK (
  author_id = auth.uid()
  AND (
    public.has_role(auth.uid(), 'admin'::public.app_role)
    OR public.has_role(auth.uid(), 'diretoria'::public.app_role)
    OR public.is_task_participant(task_id, auth.uid())
    OR public.is_task_mentioned(task_id, auth.uid())
  )
);
