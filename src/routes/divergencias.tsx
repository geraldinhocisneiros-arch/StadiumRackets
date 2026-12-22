import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { RequireAuth } from "@/components/RequireAuth";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fmtBRL } from "@/lib/format";
import { toast } from "sonner";
import { Eye, Loader2, ArrowLeft, AlertTriangle } from "lucide-react";
import { PAYMENT_METHOD_LABELS as METHOD_LABELS, CLOSING_METHODS } from "@/lib/payment-methods";

export const Route = createFileRoute("/divergencias")({
  component: () => (
    <RequireAuth rolesAllowed={["admin", "diretoria"]}>
      <DivergenciasPage />
    </RequireAuth>
  ),
});

interface ClosingRow {
  id: string;
  closing_date: string;
  closed_at: string;
  closed_by: string;
  cash_user_id: string | null;
  totals_system: Record<string, number> | null;
  totals_counted: Record<string, number> | null;
  differences: Record<string, number> | null;
  /** Calculados pelo servidor no momento do fechamento (null nos fechamentos antigos). */
  server_totals_system: Record<string, number> | null;
  server_differences: Record<string, number> | null;
  notes: string | null;
  divergence_justification: string | null;
}

interface Row extends ClosingRow {
  /** Quem operou o caixa (usuário filtrado no fechamento, ou quem fechou). */
  responsibleId: string;
  responsibleName: string;
  closedByName: string;
  /** "Sistema" usado: o do servidor quando existe, senão o gravado pelo navegador. */
  systemUsed: Record<string, number>;
  /** O "sistema" que o navegador mandou difere do que o servidor calculou. */
  systemMismatch: boolean;
  /** Diferença por forma (conferido − sistema). */
  diffs: Record<string, number>;
  /** Soma só das sobras (positivas) e só das faltas (negativas). */
  surplus: number;
  shortage: number;
  hasDivergence: boolean;
}

const EPS = 0.005;

const toISODate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const fmtDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR");
};

// Falta = caixa com menos do que o sistema esperava; sobra = com mais.
function DiffCell({ value }: { value: number }) {
  if (Math.abs(value) < EPS) return <span className="text-muted-foreground">—</span>;
  return (
    <span className={value < 0 ? "text-red-600 font-medium" : "text-amber-600 font-medium"}>
      {value > 0 ? "+" : ""}
      {fmtBRL(value)}
    </span>
  );
}

function DivergenciasPage() {
  const { isAdmin, isDiretoria } = useAuth();
  const canView = isAdmin || isDiretoria;

  const [from, setFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return toISODate(d);
  });
  const [to, setTo] = useState(() => toISODate(new Date()));
  const [userFilter, setUserFilter] = useState("all");
  const [onlyDivergent, setOnlyDivergent] = useState(true);

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewing, setViewing] = useState<Row | null>(null);

  useEffect(() => {
    if (!canView) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const { data, error } = await supabase
          .from("cash_closings")
          .select(
            "id, closing_date, closed_at, closed_by, cash_user_id, totals_system, totals_counted, differences, server_totals_system, server_differences, notes, divergence_justification",
          )
          .gte("closing_date", from)
          .lte("closing_date", to)
          .order("closed_at", { ascending: false })
          .limit(1000);
        if (error) throw error;
        const list = (data ?? []) as unknown as ClosingRow[];

        const ids = Array.from(
          new Set(list.flatMap((r) => [r.closed_by, r.cash_user_id]).filter(Boolean) as string[]),
        );
        let nameMap: Record<string, string> = {};
        if (ids.length) {
          const { data: profs } = await supabase
            .from("profiles")
            .select("id, full_name")
            .in("id", ids);
          nameMap = Object.fromEntries((profs ?? []).map((p) => [p.id, p.full_name ?? ""]));
        }

        const built: Row[] = list.map((r) => {
          const clientSys = r.totals_system ?? {};
          // Fechamentos novos trazem o "sistema" calculado pelo servidor: é ele
          // que vale, porque o do navegador pode ser adulterado para esconder
          // divergência. Os antigos só têm o do navegador.
          const serverSys = r.server_totals_system;
          const sys = serverSys ?? clientSys;
          const cnt = r.totals_counted ?? {};
          const methods = new Set([
            ...Object.keys(sys),
            ...Object.keys(cnt),
            ...Object.keys(r.differences ?? {}),
            ...Object.keys(r.server_differences ?? {}),
          ]);
          const diffs: Record<string, number> = {};
          methods.forEach((m) => {
            // Recalcula a partir dos totais (fonte da verdade); cai para o
            // campo `differences` só se o fechamento antigo não tiver totais.
            const d =
              m in sys || m in cnt
                ? Number(cnt[m] ?? 0) - Number(sys[m] ?? 0)
                : Number((r.server_differences ?? r.differences)?.[m] ?? 0);
            diffs[m] = Number(d.toFixed(2));
          });
          const systemMismatch =
            !!serverSys &&
            Array.from(new Set([...Object.keys(serverSys), ...Object.keys(clientSys)])).some(
              (m) => Math.abs(Number(serverSys[m] ?? 0) - Number(clientSys[m] ?? 0)) >= EPS,
            );
          const vals = Object.values(diffs);
          const responsibleId = r.cash_user_id ?? r.closed_by;
          return {
            ...r,
            responsibleId,
            responsibleName: nameMap[responsibleId] || "—",
            closedByName: nameMap[r.closed_by] || "—",
            systemUsed: sys,
            systemMismatch,
            diffs,
            surplus: vals.filter((v) => v > EPS).reduce((s, v) => s + v, 0),
            shortage: vals.filter((v) => v < -EPS).reduce((s, v) => s + v, 0),
            hasDivergence: vals.some((v) => Math.abs(v) >= EPS),
          };
        });
        if (!cancelled) setRows(built);
      } catch (e) {
        if (!cancelled)
          toast.error(e instanceof Error ? e.message : "Erro ao carregar divergências.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [canView, from, to]);

  const userOptions = useMemo(() => {
    const m = new Map<string, string>();
    rows.forEach((r) => m.set(r.responsibleId, r.responsibleName));
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const byUser = useMemo(
    () => (userFilter === "all" ? rows : rows.filter((r) => r.responsibleId === userFilter)),
    [rows, userFilter],
  );
  const visible = useMemo(
    () => (onlyDivergent ? byUser.filter((r) => r.hasDivergence) : byUser),
    [byUser, onlyDivergent],
  );

  // Colunas: as quatro formas do Caixa + formas extras que tiveram divergência.
  const methodCols = useMemo(() => {
    const extra = new Set<string>();
    byUser.forEach((r) =>
      Object.entries(r.diffs).forEach(([m, v]) => {
        if (!CLOSING_METHODS.includes(m) && Math.abs(v) >= EPS) extra.add(m);
      }),
    );
    return [...CLOSING_METHODS, ...Array.from(extra)];
  }, [byUser]);

  const summary = useMemo(() => {
    const shortage = byUser.reduce((s, r) => s + r.shortage, 0);
    const surplus = byUser.reduce((s, r) => s + r.surplus, 0);
    const withDiv = byUser.filter((r) => r.hasDivergence).length;
    return { shortage, surplus, net: shortage + surplus, withDiv, total: byUser.length };
  }, [byUser]);

  const perUser = useMemo(() => {
    const m = new Map<
      string,
      { name: string; closings: number; withDiv: number; shortage: number; surplus: number }
    >();
    rows.forEach((r) => {
      const cur = m.get(r.responsibleId) ?? {
        name: r.responsibleName,
        closings: 0,
        withDiv: 0,
        shortage: 0,
        surplus: 0,
      };
      cur.closings += 1;
      if (r.hasDivergence) cur.withDiv += 1;
      cur.shortage += r.shortage;
      cur.surplus += r.surplus;
      m.set(r.responsibleId, cur);
    });
    return Array.from(m.values()).sort((a, b) => a.shortage - b.shortage);
  }, [rows]);

  if (!canView) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            Você não tem permissão para ver as divergências de caixa.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Divergências de caixa</h1>
          <p className="text-sm text-muted-foreground">
            Diferença entre o que o sistema esperava e o que a recepção contou, por forma de
            pagamento. A recepção só vê a diferença depois de fechar,
            quando precisa justificar.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link to="/fechamentos">
            <ArrowLeft className="h-4 w-4 mr-2" /> Fechamentos
          </Link>
        </Button>
      </div>

      <Card>
        <CardContent className="pt-6 flex flex-wrap items-end gap-4">
          <div className="space-y-1">
            <Label htmlFor="div-from">De</Label>
            <Input
              id="div-from"
              type="date"
              value={from}
              max={to}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
              className="w-40"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="div-to">Até</Label>
            <Input
              id="div-to"
              type="date"
              value={to}
              min={from}
              onChange={(e) => e.target.value && setTo(e.target.value)}
              className="w-40"
            />
          </div>
          <div className="space-y-1">
            <Label>Responsável pelo caixa</Label>
            <Select value={userFilter} onValueChange={setUserFilter}>
              <SelectTrigger className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                {userOptions.map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm pb-2">
            <Checkbox
              checked={onlyDivergent}
              onCheckedChange={(v) => setOnlyDivergent(v === true)}
            />
            Só com divergência
          </label>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-normal text-muted-foreground">
              Fechamentos com divergência
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold">
            {summary.withDiv}{" "}
            <span className="text-sm font-normal text-muted-foreground">de {summary.total}</span>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-normal text-muted-foreground">
              Faltas (caixa abaixo do sistema)
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold text-red-600">
            {fmtBRL(summary.shortage)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-normal text-muted-foreground">
              Sobras (caixa acima do sistema)
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold text-amber-600">
            {fmtBRL(summary.surplus)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-normal text-muted-foreground">
              Saldo líquido
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold">
            {fmtBRL(summary.net)}
            <div className="text-xs font-normal text-muted-foreground">
              Faltas e sobras de formas diferentes se anulam aqui — olhe cada uma separadamente.
            </div>
          </CardContent>
        </Card>
      </div>

      {perUser.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Por responsável (no período)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Responsável</TableHead>
                    <TableHead className="text-right">Fechamentos</TableHead>
                    <TableHead className="text-right">Com divergência</TableHead>
                    <TableHead className="text-right">Faltas</TableHead>
                    <TableHead className="text-right">Sobras</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {perUser.map((u) => (
                    <TableRow key={u.name}>
                      <TableCell className="font-medium">{u.name}</TableCell>
                      <TableCell className="text-right">{u.closings}</TableCell>
                      <TableCell className="text-right">{u.withDiv}</TableCell>
                      <TableCell className="text-right">
                        <DiffCell value={u.shortage} />
                      </TableCell>
                      <TableCell className="text-right">
                        <DiffCell value={u.surplus} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{visible.length} fechamento(s)</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : visible.length === 0 ? (
            <div className="text-sm text-muted-foreground py-8 text-center">
              {onlyDivergent ? "Nenhuma divergência no período." : "Nenhum fechamento no período."}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Data</TableHead>
                    <TableHead>Responsável</TableHead>
                    {methodCols.map((m) => (
                      <TableHead key={m} className="text-right">
                        {METHOD_LABELS[m] ?? m}
                      </TableHead>
                    ))}
                    <TableHead className="text-right">Faltas</TableHead>
                    <TableHead className="text-right">Sobras</TableHead>
                    <TableHead className="text-right" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium whitespace-nowrap">
                        {fmtDate(r.closing_date)}
                        {r.systemMismatch && (
                          <span
                            title="O 'sistema' enviado pelo navegador difere do calculado pelo servidor. Vale o do servidor."
                            className="ml-1 inline-block align-middle"
                          >
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        {r.responsibleName}
                        {r.hasDivergence && r.closing_date >= "2026-12-22" && (
                          <div
                            className={`max-w-56 truncate text-xs ${r.divergence_justification ? "text-muted-foreground" : "text-red-600"}`}
                            title={r.divergence_justification ?? undefined}
                          >
                            {r.divergence_justification ?? "Sem justificativa"}
                          </div>
                        )}
                      </TableCell>
                      {methodCols.map((m) => (
                        <TableCell key={m} className="text-right whitespace-nowrap">
                          <DiffCell value={r.diffs[m] ?? 0} />
                        </TableCell>
                      ))}
                      <TableCell className="text-right whitespace-nowrap">
                        <DiffCell value={r.shortage} />
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <DiffCell value={r.surplus} />
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" onClick={() => setViewing(r)}>
                          <Eye className="h-4 w-4 mr-1" /> Detalhe
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={2} className="font-semibold">
                      Total
                    </TableCell>
                    {methodCols.map((m) => (
                      <TableCell key={m} className="text-right font-semibold whitespace-nowrap">
                        <DiffCell value={visible.reduce((s, r) => s + (r.diffs[m] ?? 0), 0)} />
                      </TableCell>
                    ))}
                    <TableCell className="text-right font-semibold whitespace-nowrap">
                      <DiffCell value={visible.reduce((s, r) => s + r.shortage, 0)} />
                    </TableCell>
                    <TableCell className="text-right font-semibold whitespace-nowrap">
                      <DiffCell value={visible.reduce((s, r) => s + r.surplus, 0)} />
                    </TableCell>
                    <TableCell />
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="max-w-2xl">
          {viewing && (
            <>
              <DialogHeader>
                <DialogTitle>
                  Fechamento de {fmtDate(viewing.closing_date)} — {viewing.responsibleName}
                </DialogTitle>
                <DialogDescription>
                  Fechado por {viewing.closedByName} às{" "}
                  {new Date(viewing.closed_at).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  .
                </DialogDescription>
              </DialogHeader>
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Forma</TableHead>
                      <TableHead className="text-right">Sistema</TableHead>
                      <TableHead className="text-right">Contado</TableHead>
                      <TableHead className="text-right">Diferença</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {Object.keys(viewing.diffs)
                      .sort((a, b) => {
                        const ai = CLOSING_METHODS.indexOf(a);
                        const bi = CLOSING_METHODS.indexOf(b);
                        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
                      })
                      .map((m) => (
                        <TableRow key={m}>
                          <TableCell className="font-medium">{METHOD_LABELS[m] ?? m}</TableCell>
                          <TableCell className="text-right">
                            {fmtBRL(Number(viewing.systemUsed[m] ?? 0))}
                          </TableCell>
                          <TableCell className="text-right">
                            {fmtBRL(Number(viewing.totals_counted?.[m] ?? 0))}
                          </TableCell>
                          <TableCell className="text-right">
                            <DiffCell value={viewing.diffs[m]} />
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
              </div>
              {viewing.systemMismatch && (
                <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                  <AlertTriangle className="h-4 w-4 mt-0.5 text-amber-600" />
                  <div>
                    O valor de "sistema" enviado pelo navegador no fechamento é diferente do que o
                    servidor calculou na hora. Os números acima já usam o do servidor. Pode ser um
                    pagamento lançado enquanto o fechamento estava aberto — ou adulteração: vale
                    conferir.
                  </div>
                </div>
              )}
              {viewing.hasDivergence && viewing.closing_date >= "2026-12-22" && (
                <div className="rounded-md border p-3 text-sm">
                  <div className="text-xs text-muted-foreground mb-1">Justificativa da recepção</div>
                  {viewing.divergence_justification ?? (
                    <span className="font-medium text-red-600">Ainda não justificou</span>
                  )}
                </div>
              )}
              {viewing.notes && (
                <div className="rounded-md border p-3 text-sm">
                  <div className="text-xs text-muted-foreground mb-1">Observação da recepção</div>
                  {viewing.notes}
                </div>
              )}
              {!viewing.hasDivergence && (
                <Badge variant="secondary" className="w-fit">
                  Sem divergência
                </Badge>
              )}
              <DialogFooter>
                <Button asChild variant="outline">
                  <Link to="/fechamentos">Ver documento em Fechamentos</Link>
                </Button>
                <Button onClick={() => setViewing(null)}>Fechar</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
