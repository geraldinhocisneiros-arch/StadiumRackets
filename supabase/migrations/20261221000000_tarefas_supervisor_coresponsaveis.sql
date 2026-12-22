-- Tarefas: supervisor + vários responsáveis.
--
-- * tasks.supervisor_id: quem acompanha se o(s) responsável(is) fez/fizeram.
-- * task_assignees: todos os responsáveis da tarefa (inclui o principal).
--   tasks.assigned_to continua existindo e guarda o responsável "principal"
--   (o primeiro escolhido), pra nada que já lê essa coluna quebrar.
-- * Supervisor e co-responsáveis passam a ver a tarefa, comentar e atualizar.

ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS supervisor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.task_assignees (
  task_id uuid NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, user_id)
);

CREATE INDEX IF NOT EXISTS task_assignees_user_idx ON public.task_assignees (user_id);
CREATE INDEX IF NOT EXISTS tasks_supervisor_idx ON public.tasks (supervisor_id);

ALTER TABLE public.task_assignees ENABLE ROW LEVEL SECURITY;

-- Participante = criou, é responsável (principal ou co-responsável) ou supervisiona.
-- SECURITY DEFINER pra as políticas de tasks e task_assignees não se referenciarem
-- em ciclo (recursão infinita de RLS).
CREATE OR REPLACE FUNCTION public.is_task_participant(_task_id uuid, _uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tasks t
    WHERE t.id = _task_id
      AND (t.created_by = _uid OR t.assigned_to = _uid OR t.supervisor_id = _uid)
  ) OR EXISTS (
    SELECT 1 FROM public.task_assignees a
    WHERE a.task_id = _task_id AND a.user_id = _uid
  );
$$;

-- tasks
DROP POLICY IF EXISTS tasks_select_scoped ON public.tasks;
CREATE POLICY tasks_select_scoped ON public.tasks FOR SELECT TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR public.has_role(auth.uid(), 'diretoria'::public.app_role)
  OR public.is_task_participant(id, auth.uid())
);

DROP POLICY IF EXISTS tasks_update_owner_assignee_admin ON public.tasks;
CREATE POLICY tasks_update_owner_assignee_admin ON public.tasks FOR UPDATE TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR public.is_task_participant(id, auth.uid())
);

-- task_updates (comentários)
DROP POLICY IF EXISTS task_updates_select_scoped ON public.task_updates;
CREATE POLICY task_updates_select_scoped ON public.task_updates FOR SELECT TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR public.has_role(auth.uid(), 'diretoria'::public.app_role)
  OR author_id = auth.uid()
  OR public.is_task_participant(task_id, auth.uid())
);

DROP POLICY IF EXISTS task_updates_insert_scoped ON public.task_updates;
CREATE POLICY task_updates_insert_scoped ON public.task_updates FOR INSERT TO authenticated
WITH CHECK (
  author_id = auth.uid()
  AND (
    public.has_role(auth.uid(), 'admin'::public.app_role)
    OR public.has_role(auth.uid(), 'diretoria'::public.app_role)
    OR public.is_task_participant(task_id, auth.uid())
  )
);

-- task_assignees: quem participa lê; só quem criou a tarefa (ou admin) define os responsáveis.
DROP POLICY IF EXISTS task_assignees_select ON public.task_assignees;
CREATE POLICY task_assignees_select ON public.task_assignees FOR SELECT TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR public.has_role(auth.uid(), 'diretoria'::public.app_role)
  OR public.is_task_participant(task_id, auth.uid())
);

DROP POLICY IF EXISTS task_assignees_write ON public.task_assignees;
CREATE POLICY task_assignees_write ON public.task_assignees FOR ALL TO authenticated
USING (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR EXISTS (SELECT 1 FROM public.tasks t WHERE t.id = task_id AND t.created_by = auth.uid())
)
WITH CHECK (
  public.has_role(auth.uid(), 'admin'::public.app_role)
  OR EXISTS (SELECT 1 FROM public.tasks t WHERE t.id = task_id AND t.created_by = auth.uid())
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.task_assignees TO authenticated;
GRANT ALL ON public.task_assignees TO service_role;
GRANT EXECUTE ON FUNCTION public.is_task_participant(uuid, uuid) TO authenticated;
