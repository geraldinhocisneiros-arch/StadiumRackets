import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { RequireAuth } from "@/components/RequireAuth";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Loader2, CheckCircle2, AlertCircle } from "lucide-react";
import { fmtBRL, normalizeText } from "@/lib/format";

export const Route = createFileRoute("/meus-alunos")({
  ssr: false,
  head: () => ({
    meta: [{ title: "Meus alunos • Stadium Rackets" }],
  }),
  component: () => (
    <RequireAuth rolesAllowed={["professor"]}>
      <MeusAlunosPage />
    </RequireAuth>
  ),
});

interface StudentRow {
  client_id: string;
  full_name: string;
  debt_amount: number;
  open_items: number;
  open_since: string | null;
  last_payment_date: string | null;
  in_exception: boolean;
}

type Filter = "todos" | "abertos" | "em_dia";

function ddmmyyyy(ymd: string | null): string {
  if (!ymd) return "—";
  const [y, m, d] = ymd.split("-");
  return `${d}/${m}/${y}`;
}

function daysSince(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const then = new Date(y, m - 1, d).getTime();
  return Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
}

function MeusAlunosPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<StudentRow[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("abertos");

  useEffect(() => {
    (async () => {
      setLoading(true);
      const { data, error: err } = await supabase.rpc("teacher_students_payment_status", {});
      if (err) {
        console.error("[meus-alunos] teacher_students_payment_status", err);
        setError("Não consegui carregar seus alunos agora. Tente novamente em instantes.");
        setRows([]);
      } else {
        setError(null);
        setRows(
          (data ?? []).map((r) => ({
            client_id: r.client_id,
            full_name: r.full_name,
            debt_amount: Number(r.debt_amount) || 0,
            open_items: Number(r.open_items) || 0,
            open_since: r.open_since,
            last_payment_date: r.last_payment_date,
            in_exception: !!r.in_exception,
          })),
        );
      }
      setLoading(false);
    })();
  }, []);

  // Aluno em exceção do limite de débito não é cobrado pela recepção —
  // não conta como "em aberto" aqui também.
  const isOpen = (r: StudentRow) => r.debt_amount > 0 && !r.in_exception;

  const summary = useMemo(() => {
    const open = rows.filter(isOpen);
    return {
      total: rows.length,
      openCount: open.length,
      upToDate: rows.length - open.length,
      openAmount: open.reduce((s, r) => s + r.debt_amount, 0),
    };
  }, [rows]);

  const visible = useMemo(() => {
    const q = normalizeText(search.trim());
    return rows
      .filter((r) => {
        if (filter === "abertos" && !isOpen(r)) return false;
        if (filter === "em_dia" && isOpen(r)) return false;
        return !q || normalizeText(r.full_name).includes(q);
      })
      .sort((a, b) => {
        // Em aberto primeiro, do maior valor pro menor; depois por nome.
        const ao = isOpen(a) ? 1 : 0;
        const bo = isOpen(b) ? 1 : 0;
        if (ao !== bo) return bo - ao;
        if (ao && a.debt_amount !== b.debt_amount) return b.debt_amount - a.debt_amount;
        return a.full_name.localeCompare(b.full_name, "pt-BR");
      });
  }, [rows, search, filter]);

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Meus alunos</h1>
        <p className="text-sm text-muted-foreground">
          Situação de pagamento dos alunos vinculados a você. Use para lembrar o aluno de passar na
          recepção — o recebimento é sempre feito pela recepção.
        </p>
      </div>

      {loading ? (
        <div className="py-12 flex justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : error ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-destructive">{error}</CardContent>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Card>
              <CardHeader className="p-3 pb-1">
                <CardDescription>Alunos ativos</CardDescription>
                <CardTitle className="text-2xl">{summary.total}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="p-3 pb-1">
                <CardDescription>Em dia</CardDescription>
                <CardTitle className="text-2xl text-emerald-600">{summary.upToDate}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="p-3 pb-1">
                <CardDescription>Em aberto</CardDescription>
                <CardTitle className="text-2xl text-destructive">{summary.openCount}</CardTitle>
                <p className="text-xs text-muted-foreground">{fmtBRL(summary.openAmount)}</p>
              </CardHeader>
            </Card>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              placeholder="Buscar aluno…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="sm:max-w-xs"
            />
            <div className="flex gap-1">
              {(
                [
                  ["abertos", "Em aberto"],
                  ["em_dia", "Em dia"],
                  ["todos", "Todos"],
                ] as const
              ).map(([key, label]) => (
                <Button
                  key={key}
                  size="sm"
                  variant={filter === key ? "default" : "outline"}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>

          <Card>
            <CardContent className="p-0">
              {visible.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  {rows.length === 0
                    ? "Nenhum aluno ativo vinculado a você."
                    : "Nenhum aluno neste filtro."}
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Aluno</TableHead>
                      <TableHead>Situação</TableHead>
                      <TableHead className="text-right">Em aberto</TableHead>
                      <TableHead className="hidden sm:table-cell">Último pagamento</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((r) => {
                      const open = isOpen(r);
                      return (
                        <TableRow key={r.client_id}>
                          <TableCell className="font-medium">{r.full_name}</TableCell>
                          <TableCell>
                            {open ? (
                              <div className="space-y-0.5">
                                <Badge variant="destructive" className="gap-1">
                                  <AlertCircle className="h-3 w-3" /> Em aberto
                                </Badge>
                                {r.open_since && (
                                  <div className="text-xs text-muted-foreground">
                                    desde {ddmmyyyy(r.open_since)} ({daysSince(r.open_since)} dias)
                                  </div>
                                )}
                              </div>
                            ) : (
                              <Badge variant="secondary" className="gap-1 text-emerald-700">
                                <CheckCircle2 className="h-3 w-3" /> Em dia
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {open ? (
                              <span className="font-semibold text-destructive">
                                {fmtBRL(r.debt_amount)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </TableCell>
                          <TableCell className="hidden sm:table-cell text-sm text-muted-foreground">
                            {ddmmyyyy(r.last_payment_date)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
