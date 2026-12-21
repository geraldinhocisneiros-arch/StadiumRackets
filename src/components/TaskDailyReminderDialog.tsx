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
import { useNotificationsContext } from "@/hooks/useNotifications";
import { dateISO, fmtDateBR } from "@/lib/court-map";
import { taskPersonLabel } from "@/lib/task-people";

interface ReminderTask {
  id: string;
  title: string;
  description: string | null;
  next_followup_at: string | null;
  priority: "baixa" | "media" | "alta";
  assigned_to: string;
  supervisor_id: string | null;
  lastUpdateAt: string | null;
  /** Nomes dos responsáveis (mostrado ao supervisor). */
  responsibles: string;
  /** Sou só o supervisor (não executo a tarefa). */
  supervisedOnly: boolean;
}

const ackKey = (userId: string, day: string) => `sr.task-daily-ack.${userId}.${day}`;

function daysBetween(fromISO: string, toISO: string): number {
  const a = new Date(`${fromISO}T00:00:00`).getTime();
  const b = new Date(`${toISO}T00:00:00`).getTime();
  return Math.round((b - a) / 86_400_000);
}

/**
 * Aviso diário das tarefas: quando a pessoa entra no sistema, lista o que é
 * dela (atrasado, vence hoje, em aberto sem prazo) e, se ela supervisiona
 * tarefas, o que está atrasado ou vence hoje pra ela cobrar. Não fecha
 * clicando fora; "Ciente" cala o aviso só por hoje — tarefa atrasada volta
 * amanhã até ser concluída. Quem não tem nada na lista não vê o aviso.
 */
export function TaskDailyReminderDialog({
  enabled,
  currentPath,
  ackExcludeKinds = [],
}: {
  enabled: boolean;
  currentPath: string;
  /** Tipos de aviso que não abrem pop-up de ciência (mesma lista do NotificationAckModal). */
  ackExcludeKinds?: string[];
}) {
  const { user } = useAuth();
  const { items: notifications } = useNotificationsContext();
  // Nunca dois pop-ups juntos: se há aviso aguardando ciência (ex.: "Nova tarefa
  // adicionada"), este espera a vez e aparece assim que a pessoa dá o "OK".
  const waitingAck = notifications.some(
    (n) => n.requires_ack && !n.read_at && !ackExcludeKinds.includes(n.kind),
  );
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
      // Tarefas em que sou responsável (principal ou co-responsável) ou supervisor.
      const { data: mine } = await supabase
        .from("task_assignees")
        .select("task_id")
        .eq("user_id", userId);
      const myIds = (mine ?? []).map((m) => m.task_id);
      const filter = [`assigned_to.eq.${userId}`, `supervisor_id.eq.${userId}`];
      if (myIds.length) filter.push(`id.in.(${myIds.join(",")})`);
      const { data: rows, error } = await supabase
        .from("tasks")
        .select("id, title, description, next_followup_at, priority, assigned_to, supervisor_id")
        .or(filter.join(","))
        .in("status", ["pendente", "em_andamento"]);
      if (error || !rows || cancelled) return;
      // Responsável: venceu, vence hoje ou sem prazo. Supervisor: só venceu ou vence hoje.
      const onlySupervising = (t: {
        id: string;
        assigned_to: string;
        supervisor_id: string | null;
      }) => t.supervisor_id === userId && t.assigned_to !== userId && !myIds.includes(t.id);
      const due = rows.filter((t) =>
        onlySupervising(t)
          ? !!t.next_followup_at && t.next_followup_at <= today
          : !t.next_followup_at || t.next_followup_at <= today,
      );
      if (due.length === 0) return;
      const dueIds = due.map((t) => t.id);
      const [{ data: ups }, { data: assg }] = await Promise.all([
        supabase
          .from("task_updates")
          .select("task_id, created_at")
          .in("task_id", dueIds)
          .order("created_at", { ascending: false }),
        supabase.from("task_assignees").select("task_id, user_id").in("task_id", dueIds),
      ]);
      const last = new Map<string, string>();
      (ups ?? []).forEach((u) => {
        if (!last.has(u.task_id)) last.set(u.task_id, u.created_at);
      });
      const names = new Map<string, string[]>();
      (assg ?? []).forEach((a) => {
        const label = taskPersonLabel(a.user_id);
        if (label) names.set(a.task_id, [...(names.get(a.task_id) ?? []), label]);
      });
      if (cancelled) return;
      setTasks(
        due.map((t) => ({
          ...t,
          lastUpdateAt: last.get(t.id) ?? null,
          supervisedOnly: onlySupervising(t),
          responsibles: (names.get(t.id) ?? [taskPersonLabel(t.assigned_to) ?? "—"]).join(" + "),
        })),
      );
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
  if (!open || waitingAck || currentPath === "/tarefas") return null;

  const today = dateISO(new Date());
  const mineTasks = tasks.filter((t) => !t.supervisedOnly);
  const supervised = tasks.filter((t) => t.supervisedOnly);
  const overdue = mineTasks.filter((t) => t.next_followup_at && t.next_followup_at < today);
  const dueToday = mineTasks.filter((t) => t.next_followup_at === today);
  const noDate = mineTasks.filter((t) => !t.next_followup_at);

  const renderList = (list: ReminderTask[], showDelay: boolean, showWho = false) => (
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
            {t.description && (
              <p className="whitespace-pre-line break-words text-sm text-muted-foreground">
                {t.description}
              </p>
            )}
            {showWho && (
              <div className="text-xs text-muted-foreground">Responsável: {t.responsibles}</div>
            )}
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
            comente o motivo e marque o novo prazo. Quem supervisiona acompanha se foi feito.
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
        {supervised.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">
              Você supervisiona — cobre o andamento ({supervised.length})
            </h3>
            {renderList(supervised, true, true)}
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
