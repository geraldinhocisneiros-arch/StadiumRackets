import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { APP_TZ, todayISO } from "@/lib/format";
import { timeToHours, weekdayOfISO, type FixedSchedule } from "@/lib/court-map";

const CHECK_INTERVAL_MS = 60_000;
const SNOOZE_MS = 15 * 60_000;
const SNOOZE_STORAGE_KEY = "sr_class_roll_reminder_snooze_until";

// Status da chamada de turma (ver ClassDayDialog). Qualquer um deles conta
// como "aluno já marcado".
const ROLL_STATUSES = [
  "came",
  "no_show",
  "cancelled_ok",
  "cancelled_late_charged",
  "cancelled_late_waived",
];

export interface PendingClassRoll {
  /** class_id + horário: a mesma turma pode ter 2 horários no dia. */
  key: string;
  classId: string;
  className: string;
  program: "kids" | "pickleball";
  startTime: string;
  endTime: string;
  court: number | null;
  teacherName: string | null;
  students: FixedSchedule[];
  pendingCount: number;
  /** A aula já terminou e a chamada continua em aberto. */
  overdue: boolean;
}

function recifeNowHours(): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: APP_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return (get("hour") % 24) + get("minute") / 60;
}

function snoozedUntil(): number {
  try {
    return Number(window.localStorage.getItem(SNOOZE_STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

interface ExceptionRow {
  client_schedule_id: string;
  start_time: string | null;
  end_time: string | null;
}

/** Turmas de hoje que já começaram e têm aluno sem chamada marcada. */
async function fetchPendingClassRolls(date: string): Promise<PendingClassRoll[] | null> {
  const nowH = recifeNowHours();
  const { data, error } = await supabase
    .from("client_schedules")
    .select(
      "*, clients!client_id(id, full_name), teachers(id, name), pickleball_classes(id, name, program)",
    )
    .eq("weekday", weekdayOfISO(date))
    .not("class_id", "is", null)
    .or(`valid_from.is.null,valid_from.lte.${date}`)
    .or(`valid_until.is.null,valid_until.gte.${date}`);
  if (error) return null;

  // Só turmas cujo horário já começou.
  const started = ((data ?? []) as FixedSchedule[]).filter(
    (s) => timeToHours(s.start_time) <= nowH,
  );
  if (started.length === 0) return [];
  const ids = started.map((s) => s.id);

  const [excRes, attRes] = await Promise.all([
    supabase
      .from("client_schedule_exceptions")
      .select("client_schedule_id, start_time, end_time")
      .lte("exception_date", date)
      .or(`range_end.gte.${date},and(range_end.is.null,exception_date.eq.${date})`)
      .in("client_schedule_id", ids),
    supabase
      .from("client_schedule_attendance")
      .select("client_schedule_id, status")
      .eq("attendance_date", date)
      .in("client_schedule_id", ids),
  ]);
  if (excRes.error || attRes.error) return null;

  // Aluno com exceção (folga/férias) cobrindo o horário não entra na chamada,
  // igual ao mapa.
  const excBySched = new Map<string, ExceptionRow[]>();
  for (const e of (excRes.data ?? []) as ExceptionRow[]) {
    const arr = excBySched.get(e.client_schedule_id) ?? [];
    arr.push(e);
    excBySched.set(e.client_schedule_id, arr);
  }
  const excluded = (s: FixedSchedule) =>
    (excBySched.get(s.id) ?? []).some((e) => {
      if (!e.start_time || !e.end_time) return true;
      return (
        timeToHours(e.start_time) < timeToHours(s.end_time) &&
        timeToHours(e.end_time) > timeToHours(s.start_time)
      );
    });
  const marked = new Set(
    ((attRes.data ?? []) as { client_schedule_id: string; status: string }[])
      .filter((a) => ROLL_STATUSES.includes(a.status))
      .map((a) => a.client_schedule_id),
  );

  const groups = new Map<string, PendingClassRoll>();
  for (const s of started) {
    if (!s.class_id || excluded(s)) continue;
    const key = `${s.class_id}|${s.start_time}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        classId: s.class_id,
        className: s.pickleball_classes?.name ?? "Turma",
        program: s.pickleball_classes?.program === "kids" ? "kids" : "pickleball",
        startTime: s.start_time.slice(0, 5),
        endTime: s.end_time.slice(0, 5),
        court: s.court,
        teacherName: s.teachers?.name ?? null,
        students: [],
        pendingCount: 0,
        overdue: timeToHours(s.end_time) <= nowH,
      };
      groups.set(key, g);
    }
    g.students.push(s);
    if (!marked.has(s.id)) g.pendingCount += 1;
  }
  return [...groups.values()]
    .filter((g) => g.pendingCount > 0)
    .sort(
      (a, b) => a.startTime.localeCompare(b.startTime) || a.className.localeCompare(b.className),
    );
}

/**
 * Lembrete da chamada das turmas (pickleball e Escolinha Kids): quando o
 * horário de uma turma começa, abre o pop-up para a recepcionista fazer a
 * chamada. Só sai da lista quando todos os alunos da turma estão marcados
 * (Veio/Faltou/Cancelou); turma que já terminou sem chamada continua
 * aparecendo como atrasada. "Lembrar em 15 min" só adia.
 */
export function useClassRollReminder(enabled: boolean) {
  const [rows, setRows] = useState<PendingClassRoll[]>([]);
  const [snoozeTick, setSnoozeTick] = useState(0);

  const refresh = useCallback(async () => {
    if (Date.now() < snoozedUntil()) return;
    const next = await fetchPendingClassRolls(todayISO());
    if (next) setRows(next);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setRows([]);
      return;
    }
    void refresh();
    const id = window.setInterval(() => void refresh(), CHECK_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [enabled, refresh, snoozeTick]);

  const snooze = useCallback(() => {
    try {
      window.localStorage.setItem(SNOOZE_STORAGE_KEY, String(Date.now() + SNOOZE_MS));
    } catch {
      // sem localStorage o adiamento vale só até o próximo minuto.
    }
    setRows([]);
    setSnoozeTick((t) => t + 1);
  }, []);

  const visible = enabled && Date.now() >= snoozedUntil() ? rows : [];
  return { rows: visible, snooze, refresh, today: todayISO() };
}
