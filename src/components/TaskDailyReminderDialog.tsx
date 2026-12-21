import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, CalendarCheck, MessageSquare } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { dateISO, fmtDateBR } from "@/lib/court-map";

interface ReminderTask {
  id: string;
  title: string;
  next_followup_at: string | null;
  priority: "baixa" | "media" | "alta";
  lastUpdateAt: string | null;
}

const ackKey = (userId: string, day: string) => `sr.task-daily-ack.${userId}.${day}`;

function daysBetween(fromISO: string, toISO: string): number {
  const a = new Date(`${fromISO}T00:00:00`).getTime();
  const b = new Date(`${toISO}T00:00:00`).getTime();
  return Math.round((b - a) / 86_400_000);
}

/**
 * Aviso diário das tarefas: quando a recepcionista entra no sistema, lista o
 * que está atrasado, o que vence hoje e o que está em aberto sem prazo, pra
 * ela saber o que fazer sem abrir a Gestão. Não fecha clicando fora; "Ciente"
 * cala o aviso só por hoje — tarefa atrasada volta amanhã até ser concluída.
 */
export function TaskDailyReminderDialog({
  enabled,
  currentPath,
}: {
  enabled: boolean;
  currentPath: string;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<ReminderTask[]>([]);
  const [open, setOpen] = useState(false);
  const userId = user?.id;

  useEffect(() => {
    if (!enabled || !userId) return;
    const today = dateISO(new Date());
    if (window.localStorage.getItem(ackKey(userId, today)) === "1") return;
    let cancelled = false;
    void (async () => {
      const { data: rows, error } = await supabase
        .from("tasks")
        .select("id, title, next_followup_at, priority")
        .eq("assigned_to", userId)
        .in("status", ["pendente", "em_andamento"]);
      if (error || !rows || cancelled) return;
      // Só interessa o que venceu, vence hoje ou não tem prazo.
      const due = (rows as Omit<ReminderTask, "lastUpdateAt">[]).filter(
        (t) => !t.next_followup_at || t.next_followup_at <= today,
      );
      if (due.length === 0) return;
      const { data: ups } = await supabase
        .from("task_updates")
        .select("task_id, created_at")
        .in(
          "task_id",
          due.map((t) => t.id),
        )
        .order("created_at", { ascending: false });
      const last = new Map<string, string>();
      (ups ?? []).forEach((u) => {
        if (!last.has(u.task_id)) last.set(u.task_id, u.created_at);
      });
      if (cancelled) return;
      setTasks(due.map((t) => ({ ...t, lastUpdateAt: last.get(t.id) ?? null })));
      setOpen(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, userId]);

  const acknowledge = (goToTasks: boolean) => {
    if (userId) window.localStorage.setItem(ackKey(userId, dateISO(new Date())), "1");
    setOpen(false);
    if (goToTasks) void navigate({ to: "/tarefas" });
  };

  // Na própria Gestão ela já está vendo as tarefas.
  if (!open || currentPath === "/tarefas") return null;

  const today = dateISO(new Date());
  const overdue = tasks.filter((t) => t.next_followup_at && t.next_followup_at < today);
  const dueToday = tasks.filter((t) => t.next_followup_at === today);
  const noDate = tasks.filter((t) => !t.next_followup_at);

  const renderList = (list: ReminderTask[], showDelay: boolean) => (
    <ul className="divide-y rounded-md border">
      {list.map((t) => {
        const late = showDelay && t.next_followup_at ? daysBetween(t.next_followup_at, today) : 0;
        const silentDays = t.lastUpdateAt
          ? daysBetween(dateISO(new Date(t.lastUpdateAt)), today)
          : null;
        return (
          <li key={t.id} className="space-y-0.5 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="font-medium">
                {t.priority === "alta" && <span className="mr-1 text-destructive">●</span>}
                {t.title}
              </span>
              {t.next_followup_at && (
                <span className={late > 0 ? "text-sm font-semibold text-destructive" : "text-sm"}>
                  {fmtDateBR(t.next_followup_at)}
                  {late > 0 && ` (${late} dia${late > 1 ? "s" : ""} de atraso)`}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <MessageSquare className="h-3 w-3" />
              {silentDays === null
                ? "Sem nenhum comentário ainda"
                : silentDays === 0
                  ? "Comentário hoje"
                  : `Último comentário há ${silentDays} dia${silentDays > 1 ? "s" : ""}`}
            </div>
          </li>
        );
      })}
    </ul>
  );

  return (
    <Dialog open>
      <DialogContent
        className="sm:max-w-lg max-h-[90vh] overflow-y-auto [&>button.absolute]:hidden"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarCheck className="h-5 w-5 text-primary" />
            Suas tarefas de hoje
          </DialogTitle>
          <DialogDescription>
            Abra cada tarefa na Gestão e registre o andamento. Se não der para concluir hoje,
            comente o motivo e marque o novo prazo.
          </DialogDescription>
        </DialogHeader>
        {overdue.length > 0 && (
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-destructive">
              <AlertTriangle className="h-4 w-4" /> Atrasadas ({overdue.length})
            </h3>
            {renderList(overdue, true)}
          </section>
        )}
        {dueToday.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Para hoje ({dueToday.length})</h3>
            {renderList(dueToday, false)}
          </section>
        )}
        {noDate.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-muted-foreground">
              Em aberto, sem prazo ({noDate.length})
            </h3>
            {renderList(noDate, false)}
          </section>
        )}
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => acknowledge(false)}>
            Ciente
          </Button>
          <Button onClick={() => acknowledge(true)}>Abrir tarefas</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
