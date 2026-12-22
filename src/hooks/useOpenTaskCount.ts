import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

/** Disparado pela Gestão sempre que as tarefas mudam (concluir, criar, editar...). */
export const TASKS_CHANGED_EVENT = "tasks:changed";

/**
 * Quantas tarefas em aberto ou em andamento a pessoa tem, como responsável
 * (principal ou co-responsável) ou como supervisor. Cada tarefa conta uma vez,
 * mesmo que a pessoa seja responsável e supervisora. Atualiza ao
 * trocar de tela, ao voltar para a aba do navegador, quando a Gestão avisa que
 * algo mudou e a cada minuto (pega tarefa nova passada por outra pessoa).
 */
export function useOpenTaskCount(userId: string | null | undefined, pathname: string): number {
  const [count, setCount] = useState(0);

  const refresh = useCallback(async () => {
    if (!userId) {
      setCount(0);
      return;
    }
    const { data: mine } = await supabase
      .from("task_assignees")
      .select("task_id")
      .eq("user_id", userId);
    const filter = [`assigned_to.eq.${userId}`, `supervisor_id.eq.${userId}`];
    const ids = (mine ?? []).map((m) => m.task_id);
    if (ids.length) filter.push(`id.in.(${ids.join(",")})`);
    const { count: total, error } = await supabase
      .from("tasks")
      .select("id", { count: "exact", head: true })
      .or(filter.join(","))
      .in("status", ["pendente", "em_andamento"]);
    if (!error) setCount(total ?? 0);
  }, [userId]);

  useEffect(() => {
    void refresh();
  }, [refresh, pathname]);

  useEffect(() => {
    if (!userId) return;
    const onChange = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener(TASKS_CHANGED_EVENT, onChange);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(onChange, 60_000);
    return () => {
      window.removeEventListener(TASKS_CHANGED_EVENT, onChange);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [userId, refresh]);

  return count;
}
