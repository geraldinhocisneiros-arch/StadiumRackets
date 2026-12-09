import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ClassDayDialog, type ClassDayData } from "@/components/ClassDayDialog";
import { courtShort } from "@/lib/court-map";
import { cn } from "@/lib/utils";
import { useClassRollReminder } from "@/hooks/useClassRollReminder";

/**
 * Pop-up da chamada das turmas: a cada horário com turma, avisa a
 * recepcionista do horário que a chamada precisa ser feita e abre a chamada
 * direto daqui. Não fecha clicando fora; só sai quando a chamada está
 * completa ou com "Lembrar em 15 min". Ver useClassRollReminder.
 */
export function ClassRollReminderDialog({ enabled }: { enabled: boolean }) {
  const { rows, snooze, refresh, today } = useClassRollReminder(enabled);
  const [classDay, setClassDay] = useState<ClassDayData | null>(null);

  return (
    <>
      <Dialog open={rows.length > 0 && !classDay}>
        <DialogContent
          className="sm:max-w-lg max-h-[90vh] overflow-y-auto [&>button.absolute]:hidden"
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-amber-600" />
              Chamada da turma pendente
            </DialogTitle>
            <DialogDescription>
              Recepcionista do horário: faça a chamada destas turmas (Veio / Faltou / Cancelou). O
              aviso só some quando todos os alunos estiverem marcados.
            </DialogDescription>
          </DialogHeader>
          <ul className="divide-y rounded-md border">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <div className="font-medium">
                    {r.className}
                    {r.program === "kids" && (
                      <span className="ml-1 text-xs text-muted-foreground">(Kids)</span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {r.startTime}–{r.endTime}
                    {r.court != null && <> · {courtShort(r.court)}</>}
                    {r.teacherName && <> · Prof. {r.teacherName}</>}
                  </div>
                  <div
                    className={cn(
                      "text-xs font-medium",
                      r.overdue ? "text-red-600" : "text-amber-700 dark:text-amber-400",
                    )}
                  >
                    {r.overdue ? "Aula já terminou — " : ""}
                    {r.pendingCount} de {r.students.length} aluno(s) sem marcação
                  </div>
                </div>
                <Button
                  size="sm"
                  onClick={() =>
                    setClassDay({ fixed: r.students[0], siblings: r.students.slice(1) })
                  }
                >
                  Fazer chamada
                </Button>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={snooze}>
              Lembrar em 15 min
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ClassDayDialog
        data={classDay}
        date={today}
        onChanged={() => void refresh()}
        onOpenChange={(v) => {
          if (!v) {
            setClassDay(null);
            void refresh();
          }
        }}
      />
    </>
  );
}
