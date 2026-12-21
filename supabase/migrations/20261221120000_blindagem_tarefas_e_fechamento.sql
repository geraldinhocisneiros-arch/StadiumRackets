-- Blindagem no banco: tarefas e fechamento de caixa.
--
-- 1) Tarefas: quem NÃO é admin/diretoria/criador só pode mexer em status, prazo
--    e conclusão (nada de título, responsáveis, supervisor, prioridade...), não
--    pode cancelar nem reabrir. Comentários não podem ser apagados (só admin)
--    nem ter a data forjada.
-- 2) Fechamento de caixa: o servidor recalcula o "sistema" por forma de
--    pagamento e guarda ao lado do que o navegador mandou
--    (server_totals_system / server_differences). Assim a recepcionista não
--    esconde divergência mandando um "sistema" igual ao contado. Não
--    sobrescreve os campos antigos — a página de divergências usa os do servidor
--    e avisa quando os dois não batem.

-- ───────────── 1) TAREFAS ─────────────
CREATE OR REPLACE FUNCTION public.tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  -- SQL editor / service_role (sem usuário logado): sem restrição.
  IF _uid IS NULL THEN
    RETURN NEW;
  END IF;
  IF public.has_role(_uid, 'admin'::public.app_role)
     OR public.has_role(_uid, 'diretoria'::public.app_role)
     OR OLD.created_by = _uid THEN
    RETURN NEW;
  END IF;

  IF (NEW.title, NEW.description, NEW.assigned_to, NEW.supervisor_id, NEW.priority,
      NEW.recurrence, NEW.recurrence_interval, NEW.parent_task_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.title, OLD.description, OLD.assigned_to, OLD.supervisor_id, OLD.priority,
      OLD.recurrence, OLD.recurrence_interval, OLD.parent_task_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Você só pode atualizar o andamento (status, prazo e conclusão) desta tarefa.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'cancelada'::public.task_status
     OR (OLD.status IN ('concluida'::public.task_status, 'cancelada'::public.task_status)
         AND NEW.status IS DISTINCT FROM OLD.status) THEN
    RAISE EXCEPTION 'Só admin ou diretoria cancela ou reabre uma tarefa.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tasks_guard_update ON public.tasks;
CREATE TRIGGER tasks_guard_update
  BEFORE UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.tasks_guard_update();

-- Comentário: só admin apaga; a data é sempre a do servidor.
DROP POLICY IF EXISTS task_updates_delete_author_admin ON public.task_updates;
CREATE POLICY task_updates_delete_admin ON public.task_updates FOR DELETE TO authenticated
USING (public.has_role(auth.uid(), 'admin'::public.app_role));

CREATE OR REPLACE FUNCTION public.task_updates_force_now()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.created_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_updates_force_now ON public.task_updates;
CREATE TRIGGER task_updates_force_now
  BEFORE INSERT ON public.task_updates
  FOR EACH ROW EXECUTE FUNCTION public.task_updates_force_now();

-- ───────────── 2) FECHAMENTO DE CAIXA ─────────────
ALTER TABLE public.cash_closings
  ADD COLUMN IF NOT EXISTS server_totals_system jsonb,
  ADD COLUMN IF NOT EXISTS server_differences jsonb;

-- Mesma regra do Caixa na tela (CashClosingDialog): pagamentos recebidos no dia
-- (fuso de Recife), do usuário do caixa quando informado, sem Estorno nem Saldo
-- anterior, sem conta corrente/transferência. Sempre as 4 formas + extras com valor.
CREATE OR REPLACE FUNCTION public.cash_closing_system_totals(_date date, _cash_user uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH t AS (
    SELECT p.method::text AS method, sum(p.amount) AS total
    FROM public.payments p
    LEFT JOIN public.client_categories c ON c.id = p.category_id
    WHERE p.received = true
      AND (p.paid_at AT TIME ZONE 'America/Recife')::date = _date
      AND (_cash_user IS NULL OR p.recorded_by = _cash_user)
      AND lower(btrim(coalesce(c.name, ''))) NOT IN ('estorno', 'saldo anterior')
      AND p.method::text NOT IN ('conta_corrente', 'transferencia')
    GROUP BY p.method::text
  ),
  m AS (
    SELECT unnest(ARRAY['dinheiro', 'pix', 'debito', 'credito']) AS method
    UNION
    SELECT method FROM t WHERE abs(total) >= 0.005
  )
  SELECT coalesce(jsonb_object_agg(m.method, round(coalesce(t.total, 0), 2)), '{}'::jsonb)
  FROM m LEFT JOIN t ON t.method = m.method;
$$;

CREATE OR REPLACE FUNCTION public.cash_closings_server_totals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _sys jsonb;
  _diff jsonb;
BEGIN
  _sys := public.cash_closing_system_totals(NEW.closing_date, NEW.cash_user_id);
  SELECT coalesce(jsonb_object_agg(k, round(
           coalesce((NEW.totals_counted ->> k)::numeric, 0) - coalesce((_sys ->> k)::numeric, 0), 2)),
         '{}'::jsonb)
    INTO _diff
    FROM (SELECT jsonb_object_keys(_sys) AS k
          UNION
          SELECT jsonb_object_keys(coalesce(NEW.totals_counted, '{}'::jsonb))) keys;
  NEW.server_totals_system := _sys;
  NEW.server_differences := _diff;
  NEW.closed_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cash_closings_server_totals ON public.cash_closings;
CREATE TRIGGER cash_closings_server_totals
  BEFORE INSERT ON public.cash_closings
  FOR EACH ROW EXECUTE FUNCTION public.cash_closings_server_totals();
