// Turmas (Escolinha Kids e pickleball) no perfil do cliente: saldo de
// reposições, frequência na chamada e histórico de aulas.
//
// Dados: client_class_history (uma linha por aula prevista na matrícula, com o
// status da chamada; NULL = aula passada sem chamada) e
// pickleball_makeup_balance (saldo de reposições, separado por programa —
// reposição só vale no mesmo programa). Reposição não vence.
// Ver supabase/migrations/20261201120000_historico_turmas_cliente.sql.
import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, TriangleAlert } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { fmtBRL } from "@/lib/format";
import { fmtDateBR, weekdayShort } from "@/lib/court-map";
import { monthLabel, type ClassProgram } from "@/lib/pickleball-classes";
import { cn } from "@/lib/utils";

interface Row {
  class_date: string;
  start_time: string;
  end_time: string;
  class_id: string;
  class_name: string;
  program: string;
  kind: string; // 'turma' | 'reposicao' | 'avulso'
  status: string | null;
  amount: number | null;
}

interface Balance {
  earned: number;
  used: number;
  available: number;
}

const PROGRAMS: { key: ClassProgram; label: string }[] = [
  { key: "kids", label: "Escolinha Kids" },
  { key: "pickleball", label: "Pickleball" },
];

const STATUS: Record<string, { label: string; cls: string }> = {
  came: { label: "Veio", cls: "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400" },
  no_show: { label: "Faltou", cls: "bg-red-600/15 text-red-700 dark:text-red-400" },
  cancelled_ok: {
    label: "Cancelou no prazo · +1 reposição",
    cls: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
  },
  cancelled_late_waived: {
    label: "Cancelou fora do prazo · abonado · +1 reposição",
    cls: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  },
  cancelled_late_charged: {
    label: "Cancelou fora do prazo · sem reposição",
    cls: "bg-red-600/10 text-red-700 dark:text-red-400",
  },
};

const isCancel = (s: string | null) => !!s && s.startsWith("cancelled");

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const shiftMonth = (ym: string, delta: number) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y!, (m ?? 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

const weekdayOf = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1).getDay();
};

export function ClientClassHistoryCard({
  clientId,
  hideWhenEmpty = false,
}: {
  clientId: string;
  /** Some com o card quando o cliente nunca esteve em turma. */
  hideWhenEmpty?: boolean;
}) {
  const today = todayISO();
  const [month, setMonth] = useState<string | "all">(today.slice(0, 7));
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<Row[]>([]);
  const [balance, setBalance] = useState<Partial<Record<ClassProgram, Balance>>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setError(null);
      const [hist, ...bals] = await Promise.all([
        supabase.rpc("client_class_history", {
          _client_id: clientId,
          _from: "2020-01-01",
          _to: today,
        }),
        ...PROGRAMS.map((p) =>
          supabase.rpc("pickleball_makeup_balance", {
            _client_ids: [clientId],
            _program: p.key,
          }),
        ),
      ]);
      if (!alive) return;
      if (hist.error) setError(hist.error.message);
      setRows((hist.data ?? []) as Row[]);
      const b: Partial<Record<ClassProgram, Balance>> = {};
      PROGRAMS.forEach((p, i) => {
        const r = bals[i]?.data?.[0];
        if (r) b[p.key] = { earned: r.earned, used: r.used, available: r.available };
      });
      setBalance(b);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [clientId, today]);

  // Programas que aparecem: quem tem aula registrada ou saldo/uso de reposição.
  const programs = PROGRAMS.filter(
    (p) =>
      rows.some((r) => r.program === p.key) ||
      (balance[p.key]?.earned ?? 0) > 0 ||
      (balance[p.key]?.used ?? 0) > 0,
  );

  const visible = useMemo(
    () => (month === "all" ? rows : rows.filter((r) => r.class_date.startsWith(month))),
    [rows, month],
  );

  const stats = useMemo(() => {
    const turma = visible.filter((r) => r.kind === "turma");
    const came = turma.filter((r) => r.status === "came").length;
    const noShow = turma.filter((r) => r.status === "no_show").length;
    const cancelled = turma.filter((r) => isCancel(r.status)).length;
    const unmarked = turma.filter((r) => r.status == null).length;
    const marked = came + noShow + cancelled;
    return {
      came,
      noShow,
      cancelled,
      unmarked,
      marked,
      makeups: visible.filter((r) => r.kind === "reposicao").length,
      dropIns: visible.filter((r) => r.kind === "avulso").length,
      rate: marked > 0 ? Math.round((came / marked) * 100) : null,
    };
  }, [visible]);

  if (hideWhenEmpty && !loading && !error && programs.length === 0) return null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
        <CardTitle className="text-base">Turmas: frequência e reposições</CardTitle>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            aria-label="Mês anterior"
            onClick={() => setMonth((m) => shiftMonth(m === "all" ? today.slice(0, 7) : m, -1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-[8.5rem] text-center text-sm font-medium capitalize">
            {month === "all" ? "Todo o período" : monthLabel(`${month}-01`)}
          </span>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            aria-label="Próximo mês"
            disabled={month !== "all" && month >= today.slice(0, 7)}
            onClick={() => setMonth((m) => shiftMonth(m === "all" ? today.slice(0, 7) : m, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant={month === "all" ? "default" : "outline"}
            onClick={() => setMonth(month === "all" ? today.slice(0, 7) : "all")}
          >
            Tudo
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-6">
            <Loader2 className="h-4 w-4 animate-spin" />
            Carregando…
          </div>
        ) : error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : programs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Este cliente não está em nenhuma turma.</p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {programs.map((p) => {
                const b = balance[p.key] ?? { earned: 0, used: 0, available: 0 };
                return (
                  <div key={p.key} className="rounded-md border p-3">
                    <div className="text-xs text-muted-foreground">
                      Reposições a usar · {p.label}
                    </div>
                    <div
                      className={cn(
                        "text-2xl font-semibold tabular-nums",
                        b.available > 0 && "text-emerald-600 dark:text-emerald-400",
                      )}
                    >
                      {b.available}
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      Ganhou {b.earned} · usou {b.used} · não vence
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid gap-3 grid-cols-2 sm:grid-cols-5">
              <Stat label="Veio" value={stats.came} tone="text-emerald-600 dark:text-emerald-400" />
              <Stat label="Faltou" value={stats.noShow} tone="text-red-600 dark:text-red-400" />
              <Stat label="Cancelou" value={stats.cancelled} />
              <Stat
                label="Sem chamada"
                value={stats.unmarked}
                tone={stats.unmarked > 0 ? "text-amber-600 dark:text-amber-400" : undefined}
              />
              <Stat
                label="Presença"
                value={stats.rate == null ? "—" : `${stats.rate}%`}
                sub={stats.marked > 0 ? `${stats.came} de ${stats.marked} marcadas` : undefined}
              />
            </div>

            {stats.unmarked > 0 && (
              <div className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-300">
                <TriangleAlert className="h-4 w-4 shrink-0" />
                <span>
                  {stats.unmarked} aula(s) sem chamada neste período. Não contam como presença nem
                  como falta, e por isso a presença pode estar errada. Faça a chamada pelo Mapa de
                  quadras.
                </span>
              </div>
            )}

            {(stats.makeups > 0 || stats.dropIns > 0) && (
              <div className="text-xs text-muted-foreground">
                {stats.makeups > 0 && `${stats.makeups} reposição(ões) feita(s)`}
                {stats.makeups > 0 && stats.dropIns > 0 && " · "}
                {stats.dropIns > 0 && `${stats.dropIns} aula(s) avulsa(s)`}
              </div>
            )}

            {visible.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma aula neste período.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {visible.map((r, i) => {
                  const st =
                    r.kind === "reposicao"
                      ? {
                          label: "Veio repor",
                          cls: "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400",
                        }
                      : r.kind === "avulso"
                        ? {
                            label: `Avulso ${fmtBRL(Number(r.amount ?? 0))}`,
                            cls: "bg-sky-600/15 text-sky-700 dark:text-sky-400",
                          }
                        : r.status
                          ? (STATUS[r.status] ?? { label: r.status, cls: "bg-muted" })
                          : {
                              label: "Sem chamada",
                              cls: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
                            };
                  return (
                    <li
                      key={`${r.kind}-${r.class_id}-${r.class_date}-${i}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <span className="tabular-nums">
                          {weekdayShort[weekdayOf(r.class_date)]} {fmtDateBR(r.class_date)}
                        </span>
                        <span className="text-muted-foreground">
                          {" "}
                          · {r.start_time.slice(0, 5)} · {r.class_name}
                          {programs.length > 1 &&
                            ` (${PROGRAMS.find((p) => p.key === r.program)?.label ?? r.program})`}
                        </span>
                      </div>
                      <span className={cn("rounded px-2 py-0.5 text-xs font-medium", st.cls)}>
                        {st.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: number | string;
  sub?: string;
  tone?: string;
}) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-xl font-semibold tabular-nums", tone)}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground mt-1">{sub}</div>}
    </div>
  );
}
