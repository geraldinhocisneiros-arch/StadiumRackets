import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { RequireAuth } from "@/components/RequireAuth";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtBRL } from "@/lib/format";
import { toast } from "sonner";
import { Eye, Printer, Trash2, Loader2, ArrowLeft, AlertTriangle, ClipboardCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { PAYMENT_METHOD_LABELS as METHOD_LABELS, CLOSING_METHODS } from "@/lib/payment-methods";
import { logAction } from "@/lib/audit";
import {
  buildClosingDocumentHtml,
  sumCounted,
  sumDifferences,
  type ClosingRecord,
} from "@/lib/cash-closing-doc";

export const Route = createFileRoute("/fechamentos")({
  component: () => (
    <RequireAuth rolesAllowed={["admin", "diretoria"]}>
      <FechamentosPage />
    </RequireAuth>
  ),
});

interface Row {
  id: string;
  closing_date: string;
  closed_at: string;
  closed_by: string;
  cash_user_id: string | null;
  totals_system: Record<string, number>;
  totals_counted: Record<string, number>;
  differences: Record<string, number>;
  pending_resolved: ClosingRecord["pending_resolved"];
  stock_report: ClosingRecord["stock_report"];
  remotes_report?: ClosingRecord["remotes_report"];
  notes: string | null;
  review_status: ReviewStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_counted: Record<string, number> | null;
  review_notes: string | null;
  // Recalculados pelo banco no momento do fechamento (gatilho
  // cash_closings_server_totals); não dependem do que o navegador enviou.
  server_totals_system: Record<string, number> | null;
  server_differences: Record<string, number> | null;
  divergence_justification?: string | null;
  closed_by_name: string | null;
  reviewed_by_name: string | null;
}

type ReviewStatus = "pendente" | "ok" | "divergente" | "legado";

const REVIEW_BADGE: Record<ReviewStatus, { label: string; className: string }> = {
  pendente: { label: "A conferir", className: "bg-yellow-500/15 text-yellow-700 border-yellow-500/40" },
  ok: { label: "OK", className: "bg-green-500/15 text-green-700 border-green-500/40" },
  divergente: { label: "Divergente", className: "bg-red-500/15 text-red-700 border-red-500/40" },
  legado: { label: "—", className: "text-muted-foreground" },
};

const MIN_REVIEW_NOTE = 10;

// Valor do sistema confiável: o recalculado pelo servidor, quando existe
// (fechamentos antigos só têm o que o navegador enviou).
const systemTotalsOf = (r: Pick<Row, "server_totals_system" | "totals_system">) =>
  r.server_totals_system ?? r.totals_system ?? {};
const differencesOf = (r: Pick<Row, "server_differences" | "differences">) =>
  r.server_differences ?? r.differences ?? {};

function FechamentosPage() {
  const { isAdmin, isDiretoria } = useAuth();
  const canDelete = isAdmin;
  const canView = isAdmin || isDiretoria;
  const canReview = isAdmin || isDiretoria;

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewing, setViewing] = useState<Row | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [onlyPending, setOnlyPending] = useState(false);
  const [reviewing, setReviewing] = useState<Row | null>(null);
  const [reviewCounted, setReviewCounted] = useState<Record<string, string>>({});
  const [reviewNotes, setReviewNotes] = useState("");
  const [reviewRevealed, setReviewRevealed] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from("cash_closings")
        // "*" de propósito: as colunas de conferência (review_*) e as do
        // servidor (server_*) vêm juntas, e a página abre igual mesmo se uma
        // migration ainda não tiver sido aplicada.
        .select("*")
        .order("closed_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      const list = (data ?? []) as unknown as Omit<Row, "closed_by_name" | "reviewed_by_name">[];
      const ids = Array.from(
        new Set(list.flatMap((r) => [r.closed_by, r.reviewed_by]).filter(Boolean) as string[]),
      );
      let nameMap: Record<string, string> = {};
      if (ids.length) {
        const { data: profs } = await supabase
          .from("profiles")
          .select("id, full_name, email")
          .in("id", ids);
        nameMap = Object.fromEntries(
          (profs ?? []).map((p) => [p.id, p.full_name?.trim() || p.email || "Usuário sem nome"]),
        );
      }
      setRows(
        list.map((r) => ({
          ...r,
          review_status: (r.review_status ?? "legado") as ReviewStatus,
          closed_by_name: nameMap[r.closed_by] ?? null,
          reviewed_by_name: r.reviewed_by ? nameMap[r.reviewed_by] ?? null : null,
        })),
      );
    } catch (e) {
      const msg = (e as { message?: string })?.message;
      toast.error(msg ? `Erro ao carregar fechamentos: ${msg}` : "Erro ao carregar fechamentos.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (canView) void loadAll();
    else setLoading(false);
  }, [canView]);

  const fetchReceivedItems = async (closingDate: string, cashUserId: string | null) => {
    const [y, m, d] = closingDate.split("-").map(Number);
    const start = new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).toISOString();
    const end = new Date(y, (m ?? 1) - 1, (d ?? 1) + 1, 0, 0, 0, 0).toISOString();
    let paysQuery = supabase
      .from("payments")
      .select("amount, method, notes, client_id, category_id, received, recorded_by, clients(full_name)")
      .eq("received", true)
      .gt("amount", 0)
      .gte("paid_at", start)
      .lt("paid_at", end);
    if (cashUserId) paysQuery = paysQuery.eq("recorded_by", cashUserId);
    const [paysRes, catsRes] = await Promise.all([
      paysQuery,
      supabase.from("client_categories").select("id, name"),
    ]);
    if (paysRes.error) throw paysRes.error;
    const catMap = new Map<string, string>();
    (catsRes.data ?? []).forEach((c) => catMap.set(c.id, c.name));
    return (paysRes.data ?? []).map((p) => ({
      client: (p.clients as { full_name?: string } | null)?.full_name ?? null,
      category: p.category_id ? catMap.get(p.category_id) ?? null : null,
      notes: p.notes,
      amount: Number(p.amount),
      method: p.method,
    }));
  };

  const buildHtmlFor = async (row: Row, opts?: { autoPrint?: boolean }) => {
    let items: Awaited<ReturnType<typeof fetchReceivedItems>> = [];
    try {
      // Fallback: se o fechamento antigo não tem cash_user_id salvo, filtra pelo usuário que fechou.
      const effectiveUserId = row.cash_user_id ?? row.closed_by ?? null;
      items = await fetchReceivedItems(row.closing_date, effectiveUserId);
    } catch (e) {
      console.warn("Falha ao buscar lançamentos do dia:", e);
    }
    return buildClosingDocumentHtml({ ...toRecord(row), received_items: items }, opts);
  };

  const handlePrint = async (row: Row) => {
    const html = await buildHtmlFor(row, { autoPrint: true });
    const w = window.open("", "_blank", "width=900,height=700");
    if (!w) {
      toast.error("Permita pop-ups para imprimir.");
      return;
    }
    w.document.write(html);
    w.document.close();
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeletingBusy(true);
    try {
      const { error } = await supabase.from("cash_closings").delete().eq("id", deleting.id);
      if (error) throw error;
      await logAction({
        entity: "cash_closing",
        entity_id: deleting.id,
        action: "delete",
        details: { closing_date: deleting.closing_date },
      });
      toast.success("Fechamento excluído.");
      setDeleting(null);
      if (viewing?.id === deleting.id) setViewing(null);
      await loadAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível excluir.");
    } finally {
      setDeletingBusy(false);
    }
  };

  // Formas do fechamento, na ordem do Caixa; extras (formas antigas) depois.
  const reviewMethods = (row: Row) => {
    const keys = new Set([
      ...Object.keys(systemTotalsOf(row)),
      ...Object.keys(row.totals_counted ?? {}),
    ]);
    return [
      ...CLOSING_METHODS.filter((m) => keys.has(m)),
      ...Array.from(keys).filter((m) => !CLOSING_METHODS.includes(m)),
    ];
  };

  const openReview = (row: Row) => {
    const init: Record<string, string> = {};
    reviewMethods(row).forEach((m) => {
      init[m] = "";
    });
    setReviewCounted(init);
    setReviewNotes("");
    setReviewRevealed(false);
    setReviewing(row);
  };

  const reviewCalc = (() => {
    if (!reviewing) return null;
    const sys = systemTotalsOf(reviewing);
    const rcp = reviewing.totals_counted ?? {};
    const lines = reviewMethods(reviewing).map((m) => {
      const raw = (reviewCounted[m] ?? "").trim();
      const filled = raw !== "" && !isNaN(Number(raw)) && Number(raw) >= 0;
      const ger = filled ? Number(raw) : 0;
      return {
        m,
        sys: Number(sys[m] ?? 0),
        rcp: Number(rcp[m] ?? 0),
        ger,
        filled,
        diffSys: ger - Number(sys[m] ?? 0),
        diffRcp: ger - Number(rcp[m] ?? 0),
      };
    });
    const allFilled = lines.every((l) => l.filled);
    const anyDiff = lines.some((l) => Math.abs(l.diffSys) >= 0.005 || Math.abs(l.diffRcp) >= 0.005);
    return { lines, allFilled, anyDiff };
  })();

  const submitReview = async (status: "ok" | "divergente") => {
    if (!reviewing || !reviewCalc) return;
    setReviewBusy(true);
    try {
      const counted: Record<string, number> = {};
      reviewCalc.lines.forEach((l) => (counted[l.m] = Number(l.ger.toFixed(2))));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (supabase as any).rpc("review_cash_closing", {
        _closing_id: reviewing.id,
        _status: status,
        _counted: counted,
        _notes: reviewNotes.trim(),
      });
      if (error) throw error;
      toast.success(status === "ok" ? "Fechamento conferido: OK." : "Fechamento marcado como divergente.");
      setReviewing(null);
      await loadAll();
    } catch (e) {
      const msg =
        e && typeof e === "object" && "message" in e && typeof e.message === "string"
          ? e.message
          : "Não foi possível salvar a conferência.";
      toast.error(msg);
    } finally {
      setReviewBusy(false);
    }
  };

  const pendingCount = rows.filter((r) => r.review_status === "pendente").length;
  const shownRows = onlyPending ? rows.filter((r) => r.review_status === "pendente") : rows;

  const [docHtml, setDocHtml] = useState("");
  useEffect(() => {
    if (!viewing) {
      setDocHtml("");
      return;
    }
    let cancelled = false;
    void buildHtmlFor(viewing).then((h) => {
      if (!cancelled) setDocHtml(h);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewing]);

  if (!canView) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            Você não tem permissão para ver o histórico de fechamentos.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Fechamentos de caixa</h1>
          <p className="text-sm text-muted-foreground">
            Histórico de todos os fechamentos registrados. Clique em "Ver" para abrir o documento.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link to="/financas" search={{ received: undefined, dateField: undefined }}>
            <ArrowLeft className="h-4 w-4 mr-2" /> Voltar para Finanças
          </Link>
        </Button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <CardTitle className="text-base">
              {rows.length} fechamento(s)
              {pendingCount > 0 && (
                <span className="ml-2 text-sm font-normal text-yellow-700">
                  • {pendingCount} aguardando conferência
                </span>
              )}
            </CardTitle>
            <Button
              size="sm"
              variant={onlyPending ? "default" : "outline"}
              onClick={() => setOnlyPending((v) => !v)}
            >
              {onlyPending ? "Mostrar todos" : "Só a conferir"}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : rows.length === 0 ? (
            <div className="text-sm text-muted-foreground py-8 text-center">
              Nenhum fechamento registrado ainda.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Data</TableHead>
                    <TableHead>Hora</TableHead>
                    <TableHead>Fechado por</TableHead>
                    <TableHead className="text-right">Total contado</TableHead>
                    <TableHead className="text-right">Diferença</TableHead>
                    <TableHead>Conferência</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shownRows.map((r) => {
                    const total = sumCounted(r.totals_counted);
                    const diff = sumDifferences(differencesOf(r));
                    const [y, m, d] = r.closing_date.split("-").map(Number);
                    const dateLabel = new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR");
                    const timeLabel = new Date(r.closed_at).toLocaleTimeString("pt-BR", {
                      hour: "2-digit",
                      minute: "2-digit",
                    });
                    return (
                      <TableRow key={r.id}>
                        <TableCell className="font-medium">{dateLabel}</TableCell>
                        <TableCell>{timeLabel}</TableCell>
                        <TableCell>{r.closed_by_name ?? "—"}</TableCell>
                        <TableCell className="text-right">{fmtBRL(total)}</TableCell>
                        <TableCell
                          className={`text-right ${Math.abs(diff) < 0.005 ? "text-green-600" : "text-red-600"}`}
                        >
                          {fmtBRL(diff)}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={REVIEW_BADGE[r.review_status].className}>
                            {REVIEW_BADGE[r.review_status].label}
                          </Badge>
                          {r.review_status !== "legado" && r.review_status !== "pendente" && r.reviewed_by_name && (
                            <div className="text-xs text-muted-foreground mt-0.5">por {r.reviewed_by_name}</div>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            {canReview && r.review_status !== "legado" && (
                              <Button
                                size="sm"
                                variant={r.review_status === "pendente" ? "default" : "outline"}
                                onClick={() => openReview(r)}
                              >
                                <ClipboardCheck className="h-4 w-4 mr-1" />
                                {r.review_status === "pendente" ? "Conferir" : "Rever"}
                              </Button>
                            )}
                            <Button size="sm" variant="outline" onClick={() => setViewing(r)}>
                              <Eye className="h-4 w-4 mr-1" /> Ver
                            </Button>
                            {canDelete && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-red-600 hover:text-red-700"
                                onClick={() => setDeleting(r)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Visualizar documento */}
      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle>Documento de fechamento</DialogTitle>
            <DialogDescription>
              Visualização do fechamento salvo. Use "Imprimir" para gerar uma cópia.
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-auto rounded-md border bg-white">
            {viewing && (
              <iframe
                title="Fechamento"
                srcDoc={docHtml}
                className="w-full h-[65vh] border-0"
              />
            )}
          </div>
          <DialogFooter className="gap-2">
            {viewing && canDelete && (
              <Button
                variant="outline"
                className="text-red-600 hover:text-red-700 mr-auto"
                onClick={() => setDeleting(viewing)}
              >
                <Trash2 className="h-4 w-4 mr-2" /> Excluir
              </Button>
            )}
            <Button variant="outline" onClick={() => setViewing(null)}>
              Fechar
            </Button>
            {viewing && (
              <Button onClick={() => handlePrint(viewing)}>
                <Printer className="h-4 w-4 mr-2" /> Imprimir
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Conferência da gerência (às cegas: digita primeiro, compara depois) */}
      <Dialog open={!!reviewing} onOpenChange={(o) => !o && !reviewBusy && setReviewing(null)}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Conferir fechamento —{" "}
              {reviewing &&
                (() => {
                  const [y, m, d] = reviewing.closing_date.split("-").map(Number);
                  return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR");
                })()}
            </DialogTitle>
            <DialogDescription>
              {reviewRevealed
                ? "Compare o que você contou com o sistema e com a recepção."
                : "Reconte o dinheiro e os canhotos de cada forma e digite o que você encontrou. O sistema e a contagem da recepção só aparecem depois de você comparar."}
              {reviewing?.closed_by_name ? ` Fechado por ${reviewing.closed_by_name}.` : ""}
            </DialogDescription>
          </DialogHeader>

          {reviewing && reviewCalc && (
            <div className="space-y-3 text-sm">
              <div className="rounded-md border overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Forma</TableHead>
                      {reviewRevealed && <TableHead className="text-right">Sistema</TableHead>}
                      {reviewRevealed && <TableHead className="text-right">Recepção</TableHead>}
                      <TableHead className="text-right">Gerência</TableHead>
                      {reviewRevealed && <TableHead className="text-right">Dif. x sistema</TableHead>}
                      {reviewRevealed && <TableHead className="text-right">Dif. x recepção</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {reviewCalc.lines.map((l) => (
                      <TableRow key={l.m}>
                        <TableCell className="font-medium">{METHOD_LABELS[l.m] ?? l.m}</TableCell>
                        {reviewRevealed && <TableCell className="text-right">{fmtBRL(l.sys)}</TableCell>}
                        {reviewRevealed && (
                          <TableCell
                            className={`text-right ${Math.abs(l.rcp - l.sys) >= 0.005 ? "text-red-600" : ""}`}
                          >
                            {fmtBRL(l.rcp)}
                          </TableCell>
                        )}
                        <TableCell className="text-right">
                          {reviewRevealed ? (
                            <span className="font-medium">{fmtBRL(l.ger)}</span>
                          ) : (
                            <Input
                              inputMode="decimal"
                              className="ml-auto h-8 w-28 text-right"
                              value={reviewCounted[l.m] ?? ""}
                              onChange={(e) =>
                                setReviewCounted((c) => ({
                                  ...c,
                                  [l.m]: e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""),
                                }))
                              }
                              placeholder="0,00"
                            />
                          )}
                        </TableCell>
                        {reviewRevealed && (
                          <TableCell
                            className={`text-right ${
                              Math.abs(l.diffSys) < 0.005 ? "text-green-600" : "text-red-600 font-medium"
                            }`}
                          >
                            {fmtBRL(l.diffSys)}
                          </TableCell>
                        )}
                        {reviewRevealed && (
                          <TableCell
                            className={`text-right ${
                              Math.abs(l.diffRcp) < 0.005 ? "text-green-600" : "text-red-600 font-medium"
                            }`}
                          >
                            {fmtBRL(l.diffRcp)}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {!reviewRevealed && (
                <>
                  {!reviewCalc.allFilled && (
                    <div className="text-xs text-muted-foreground">
                      Preencha o valor encontrado em todas as formas (digite 0 se não houver).
                    </div>
                  )}
                  <div className="flex justify-end">
                    <Button onClick={() => setReviewRevealed(true)} disabled={!reviewCalc.allFilled}>
                      Comparar com o sistema
                    </Button>
                  </div>
                </>
              )}

              {reviewRevealed && (
                <>
                  {reviewing.divergence_justification && (
                    <div className="rounded-md border bg-muted/40 p-3">
                      <div className="font-medium mb-1">Justificativa da divergência (recepção)</div>
                      <div className="whitespace-pre-wrap text-muted-foreground">
                        {reviewing.divergence_justification}
                      </div>
                    </div>
                  )}
                  {reviewing.notes && (
                    <div className="rounded-md border bg-muted/40 p-3">
                      <div className="font-medium mb-1">Observação da recepção</div>
                      <div className="whitespace-pre-wrap text-muted-foreground">{reviewing.notes}</div>
                    </div>
                  )}

                  {reviewCalc.anyDiff ? (
                    <div className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-3">
                      <AlertTriangle className="h-4 w-4 mt-0.5 text-red-600" />
                      <div>
                        O que você contou não bate com o sistema ou com a recepção. Só é possível marcar como
                        divergente, apontando onde ficou a diferença.
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-md border border-green-500/40 bg-green-500/10 p-3 text-green-800">
                      Tudo bate: sistema, recepção e gerência.
                    </div>
                  )}

                  <div className="space-y-2">
                    <Label>
                      Onde ficou a divergência{" "}
                      {reviewCalc.anyDiff && <span className="text-destructive">*</span>}
                    </Label>
                    <Textarea
                      value={reviewNotes}
                      onChange={(e) => setReviewNotes(e.target.value)}
                      placeholder="Ex.: faltaram R$ 150 no dinheiro; canhoto de crédito de R$ 80 não estava no envelope."
                      rows={3}
                    />
                  </div>
                </>
              )}
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setReviewing(null)} disabled={reviewBusy}>
              Cancelar
            </Button>
            {reviewRevealed && (
              <>
                <Button
                  variant="outline"
                  className="text-red-600 hover:text-red-700"
                  onClick={() => submitReview("divergente")}
                  disabled={reviewBusy || reviewNotes.trim().length < MIN_REVIEW_NOTE}
                >
                  Divergente
                </Button>
                <Button
                  className="bg-green-600 hover:bg-green-700 text-white"
                  onClick={() => submitReview("ok")}
                  disabled={reviewBusy || !reviewCalc?.allFilled || reviewCalc.anyDiff}
                >
                  {reviewBusy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  OK, conferido
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmar exclusão */}
      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir fechamento?</DialogTitle>
            <DialogDescription>Esta ação não pode ser desfeita.</DialogDescription>
          </DialogHeader>
          <div className="flex items-start gap-2 rounded-md border border-yellow-500/40 bg-yellow-500/10 p-3 text-sm">
            <AlertTriangle className="h-4 w-4 mt-0.5 text-yellow-600" />
            <div>
              A exclusão remove apenas o <strong>registro do fechamento</strong>. Pagamentos marcados como
              pagos e ajustes de estoque já lançados no dia <strong>não serão revertidos</strong>.
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)} disabled={deletingBusy}>
              Cancelar
            </Button>
            <Button
              onClick={handleDelete}
              disabled={deletingBusy}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deletingBusy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Excluir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function toRecord(r: Row): ClosingRecord {
  return {
    closing_date: r.closing_date,
    closed_at: r.closed_at,
    closed_by_name: r.closed_by_name,
    totals_system: r.totals_system ?? {},
    totals_counted: r.totals_counted ?? {},
    differences: r.differences ?? {},
    pending_resolved: r.pending_resolved ?? [],
    stock_report: r.stock_report ?? [],
    remotes_report: r.remotes_report ?? [],
    notes: r.notes,
  };
}
