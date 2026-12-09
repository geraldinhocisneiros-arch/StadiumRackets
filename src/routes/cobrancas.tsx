import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { RequireAuth } from "@/components/RequireAuth";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CobrancaCaseActions } from "@/components/CobrancaFollowupReminderDialog";
import { supabase } from "@/integrations/supabase/client";
import { fmtBRL, fmtDateTime } from "@/lib/format";
import {
  checkDueAt,
  fetchCobrancaCases,
  isCheckDue,
  type CobrancaCase,
} from "@/lib/cobranca-followups";

export const Route = createFileRoute("/cobrancas")({
  ssr: false,
  head: () => ({
    meta: [{ title: "Acompanhamento de cobrança • Stadium Rackets" }],
  }),
  component: () => (
    <RequireAuth rolesAllowed={["admin", "diretoria", "recepcionista"]} debtInfo>
      <CobrancasPage />
    </RequireAuth>
  ),
});

const RESOLVED_DAYS = 30;

function ClientLink({ c }: { c: CobrancaCase }) {
  return (
    <Link
      to="/clientes/$clientId"
      params={{ clientId: c.client_id }}
      className="font-medium hover:underline underline-offset-2"
    >
      {c.client_name}
    </Link>
  );
}

function CobrancasPage() {
  const [active, setActive] = useState<CobrancaCase[]>([]);
  const [resolved, setResolved] = useState<CobrancaCase[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    // A lista ativa roda a baixa automática antes; a de resolvidos vem depois.
    const a = await fetchCobrancaCases("active");
    const r = await fetchCobrancaCases("resolved");
    if (a) setActive(a);
    if (r) {
      const since = Date.now() - RESOLVED_DAYS * 24 * 3600 * 1000;
      setResolved(r.filter((c) => c.resolved_at && new Date(c.resolved_at).getTime() >= since));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const channel = supabase
      .channel("cobrancas-followups")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "cobranca_followups" },
        () => void load(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "account_entries" },
        () => void load(),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [load]);

  const sorted = useMemo(() => [...active].sort((x, y) => checkDueAt(x) - checkDueAt(y)), [active]);
  const dueCount = active.filter((c) => isCheckDue(c)).length;
  const openDebt = active.reduce((s, c) => s + Math.max(0, -c.current_balance), 0);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Acompanhamento de cobrança</h1>
        <p className="text-sm text-muted-foreground">
          Toda cobrança enviada por WhatsApp na aba Inadimplentes entra aqui com a data da mensagem.
          3 dias depois a recepção recebe um lembrete para verificar. O caso sai sozinho quando um
          pagamento é lançado na conta do cliente.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Casos em aberto</p>
            <p className="mt-1 text-2xl font-bold">{active.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              Verificar hoje (3+ dias)
            </p>
            <p className="mt-1 text-2xl font-bold text-rose-600">{dueCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Valor em aberto</p>
            <p className="mt-1 text-2xl font-bold">{fmtBRL(openDebt)}</p>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="abertos">
        <TabsList>
          <TabsTrigger value="abertos">Em aberto ({active.length})</TabsTrigger>
          <TabsTrigger value="resolvidos">
            Resolvidos — últimos {RESOLVED_DAYS} dias ({resolved.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="abertos" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Em aberto</CardTitle>
              <CardDescription>Os mais antigos para verificar aparecem primeiro.</CardDescription>
            </CardHeader>
            <CardContent>
              {loading ? (
                <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Cliente</TableHead>
                      <TableHead>Mensagem enviada</TableHead>
                      <TableHead className="text-right">Devia no envio</TableHead>
                      <TableHead className="text-right">Deve hoje</TableHead>
                      <TableHead>Verificar</TableHead>
                      <TableHead>Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sorted.map((c) => {
                      const due = isCheckDue(c);
                      return (
                        <TableRow key={c.id}>
                          <TableCell>
                            <ClientLink c={c} />
                            {c.send_count > 1 && (
                              <div className="text-xs text-muted-foreground">
                                {c.send_count} mensagens
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {fmtDateTime(c.last_sent_at)}
                          </TableCell>
                          <TableCell className="text-right">
                            {fmtBRL(Math.max(0, -c.balance_at_last_send))}
                          </TableCell>
                          <TableCell className="text-right font-medium text-rose-600">
                            {fmtBRL(Math.max(0, -c.current_balance))}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {due ? (
                              <Badge variant="destructive">Verificar agora</Badge>
                            ) : (
                              <span className="text-sm text-muted-foreground">
                                {fmtDateTime(new Date(checkDueAt(c)).toISOString())}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <CobrancaCaseActions c={c} onDone={() => void load()} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {sorted.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                          Nenhuma cobrança em aberto.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="resolvidos" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Resolvidos</CardTitle>
              <CardDescription>
                Baixa automática (pagamento lançado na conta ou saldo em dia) ou confirmada pela
                recepção.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Mensagem enviada</TableHead>
                    <TableHead>Resolvido em</TableHead>
                    <TableHead>Como</TableHead>
                    <TableHead className="text-right">Deve hoje</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {resolved.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell>
                        <ClientLink c={c} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {fmtDateTime(c.last_sent_at)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {c.resolved_at ? fmtDateTime(c.resolved_at) : "—"}
                      </TableCell>
                      <TableCell className="text-sm">{c.resolved_note ?? "—"}</TableCell>
                      <TableCell
                        className={
                          c.current_balance < 0
                            ? "text-right font-medium text-rose-600"
                            : "text-right text-muted-foreground"
                        }
                      >
                        {c.current_balance < 0 ? fmtBRL(-c.current_balance) : "em dia"}
                      </TableCell>
                    </TableRow>
                  ))}
                  {resolved.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                        Nenhum caso resolvido nos últimos {RESOLVED_DAYS} dias.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
