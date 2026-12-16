import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { RequireAuth } from "@/components/RequireAuth";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fmtBRL, fmtDate, monthEndISO, monthStartISO, normalizeText, todayISO } from "@/lib/format";
import { fetchAll } from "@/lib/fetchAll";
import { useUrlState } from "@/hooks/useUrlState";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { toast } from "sonner";

export const Route = createFileRoute("/escolinhas")({
  component: () => (
    <RequireAuth rolesAllowed={["admin", "diretoria", "recepcionista"]} debtInfo>
      <EscolinhasPage />
    </RequireAuth>
  ),
});

/** Nomes das categorias que representam as escolinhas (cadastro de Categorias). */
const SCHOOL_CATEGORY_NAMES = ["Escolinha Tenis", "Escolinha Pickleball"] as const;
type SchoolName = (typeof SCHOOL_CATEGORY_NAMES)[number];

const SCHOOL_LABEL: Record<SchoolName, string> = {
  "Escolinha Tenis": "Escolinha Tênis Kids",
  "Escolinha Pickleball": "Escolinha Pickleball",
};

/**
 * Situação do cliente no mês escolhido:
 * - paid:        pagamentos do mês cobrem a mensalidade lançada e a conta está
 *                zerada/positiva (em dia).
 * - paid_debt:   pagamentos do mês cobrem a mensalidade, mas a conta segue
 *                negativa por outro motivo (dívida anterior ou outro débito).
 * - covered:     mensalidade lançada, SEM pagamento suficiente no mês, mas a
 *                conta está zerada/positiva: só um crédito anterior cobriu.
 *                Pode ser pagamento antecipado de verdade ou um crédito solto
 *                (ex.: novembro pago sem débito de novembro) — conferir.
 * - paid_nofee:  pagou no mês, mas não há mensalidade lançada na conta
 *                (pagamento antecipado/avulso ou mensalidade não gerada).
 * - partial:     pagou parte da mensalidade e a conta está negativa.
 * - unpaid:      mensalidade lançada, nada pago e conta negativa.
 * - none:        sem mensalidade e sem pagamento no mês.
 */
type Status = "paid" | "paid_debt" | "covered" | "paid_nofee" | "partial" | "unpaid" | "none";

const STATUS_LABEL: Record<Status, string> = {
  paid: "Em dia",
  paid_debt: "Pagou o mês (conta negativa)",
  covered: "Crédito anterior (conferir)",
  paid_nofee: "Pagou (sem mensalidade lançada)",
  partial: "Pagou parte",
  unpaid: "Não pagou",
  none: "Sem movimento",
};

type Tab = "paid" | "partial" | "unpaid" | "check" | "none";

const TAB_LABEL: Record<Tab, string> = {
  paid: "Pagaram",
  partial: "Pagaram parte",
  unpaid: "Não pagaram",
  check: "Crédito anterior (conferir)",
  none: "Sem cobrança/pagamento",
};

function tabOf(s: Status): Tab {
  if (s === "paid" || s === "paid_debt" || s === "paid_nofee") return "paid";
  if (s === "covered") return "check";
  return s;
}

interface ClientRow {
  id: string;
  full_name: string;
  active: boolean;
  school: SchoolName;
  /** Mensalidade lançada no mês (débitos "Mensalidade…" na conta). */
  charged: number;
  /** Valor da mensalidade pelo cadastro (prévia do gerador de mensalidades). */
  expected: number;
  /** Situação no gerador: gerar, ja_gerada, sem_turma, sem_valor. */
  feeStatus: string | null;
  /** Pagamentos da escolinha referentes ao mês. */
  paid: number;
  methods: string[];
  lastPaidAt: string | null;
  /** Saldo da conta no fim do mês escolhido (ou hoje, no mês corrente). */
  balance: number;
  status: Status;
}

const METHOD_LABEL: Record<string, string> = {
  pix: "Pix",
  dinheiro: "Dinheiro",
  debito: "Débito",
  credito: "Crédito",
};

const MONTH_NAMES = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

function monthLabel(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return `${MONTH_NAMES[(m ?? 1) - 1]} de ${y}`;
}

function shiftMonth(ym: string, delta: number) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, (m ?? 1) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function classify(charged: number, paid: number, balance: number): Status {
  if (charged > 0) {
    // Pagou o mês = os pagamentos DO MÊS cobrem a mensalidade. Só o saldo da
    // conta engana: um crédito solto de um mês anterior (ex.: novembro pago
    // sem débito de novembro) zera o débito de dezembro sem ninguém ter
    // pago dezembro. Esses casos vão para "Crédito anterior (conferir)".
    if (paid >= charged) return balance >= 0 ? "paid" : "paid_debt";
    if (balance >= 0) return "covered";
    if (paid > 0) return "partial";
    return "unpaid";
  }
  if (paid > 0) return "paid_nofee";
  return "none";
}

function EscolinhasPage() {
  const currentMonth = monthStartISO().slice(0, 7);
  const [month, setMonth] = useUrlState<string>("mes", currentMonth);
  const [school, setSchool] = useUrlState<string>("escolinha", "all");
  const [tab, setTab] = useUrlState<Tab>("aba", "paid");
  const [search, setSearch] = useUrlState<string>("q", "");
  const [rows, setRows] = useState<ClientRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const monthStart = `${month}-01`;
        const monthEnd = monthEndISO(new Date(`${month}-15T12:00:00Z`));

        const { data: cats, error: catErr } = await supabase
          .from("client_categories")
          .select("id, name")
          .in("name", [...SCHOOL_CATEGORY_NAMES]);
        if (catErr) throw catErr;
        const catName = new Map<string, SchoolName>();
        (cats ?? []).forEach((c) => catName.set(c.id, c.name as SchoolName));
        const catIds = [...catName.keys()];
        if (catIds.length === 0) {
          if (!cancelled) setRows([]);
          return;
        }

        const clients = await fetchAll<{
          id: string;
          full_name: string;
          active: boolean;
          category_id: string | null;
        }>("clients", "id, full_name, active, category_id", {
          build: (q) => q.in("category_id", catIds),
        });
        const clientIds = clients.map((c) => c.id);
        if (clientIds.length === 0) {
          if (!cancelled) setRows([]);
          return;
        }

        // .in() com muitos ids estoura o tamanho da URL — busca em blocos.
        const chunks: string[][] = [];
        for (let i = 0; i < clientIds.length; i += 60) chunks.push(clientIds.slice(i, i + 60));

        const entries: {
          client_id: string;
          entry_type: string;
          amount: number;
          entry_date: string;
          description: string | null;
        }[] = [];
        const pays: {
          client_id: string;
          category_id: string | null;
          amount: number;
          method: string;
          paid_at: string;
          reference_month: string | null;
          is_pending_payment: boolean | null;
        }[] = [];
        for (const ids of chunks) {
          const [e, p] = await Promise.all([
            fetchAll<(typeof entries)[number]>(
              "account_entries",
              "client_id, entry_type, amount, entry_date, description",
              { build: (q) => q.in("client_id", ids).lte("entry_date", monthEnd) },
            ),
            fetchAll<(typeof pays)[number]>(
              "payments",
              "client_id, category_id, amount, method, paid_at, reference_month, is_pending_payment",
              { build: (q) => q.in("client_id", ids).in("category_id", catIds) },
            ),
          ]);
          entries.push(...e);
          pays.push(...p);
        }

        // Prévia do gerador de mensalidades: traz o valor do cadastro e o motivo
        // de a mensalidade não ter sido lançada. Se falhar, a tela segue sem ela.
        const fees = new Map<string, { amount: number; status: string }>();
        const previews = await Promise.all([
          supabase.rpc("pickleball_class_fee_preview", { _month: monthStart }),
          supabase.rpc("tennis_school_fee_preview", { _month: monthStart }),
        ]);
        for (const pv of previews) {
          if (pv.error) console.error("[escolinhas] prévia de mensalidades", pv.error);
          for (const r of pv.data ?? []) {
            fees.set(r.client_id, { amount: Number(r.amount) || 0, status: r.status });
          }
        }

        const balance = new Map<string, number>();
        const charged = new Map<string, number>();
        for (const e of entries) {
          const amt = Number(e.amount);
          balance.set(
            e.client_id,
            (balance.get(e.client_id) ?? 0) + (e.entry_type === "credito" ? amt : -amt),
          );
          if (
            e.entry_type === "debito" &&
            e.entry_date >= monthStart &&
            normalizeText(e.description).startsWith("mensalidade")
          ) {
            charged.set(e.client_id, (charged.get(e.client_id) ?? 0) + amt);
          }
        }

        // Limites do mês em Recife (UTC-3 fixo), comparados como instantes.
        const startMs = new Date(`${monthStart}T00:00:00-03:00`).getTime();
        const endMs = new Date(`${shiftMonth(month, 1)}-01T00:00:00-03:00`).getTime();
        const paid = new Map<
          string,
          { total: number; methods: Set<string>; last: string | null }
        >();
        for (const p of pays) {
          if (p.is_pending_payment) continue;
          // Pagamento vale pro mês se tem competência no mês, ou — sem
          // competência — se foi pago dentro do mês.
          const inMonth =
            p.reference_month === monthStart ||
            (p.reference_month == null &&
              new Date(p.paid_at).getTime() >= startMs &&
              new Date(p.paid_at).getTime() < endMs);
          if (!inMonth) continue;
          const cur = paid.get(p.client_id) ?? { total: 0, methods: new Set<string>(), last: null };
          cur.total += Number(p.amount);
          cur.methods.add(p.method);
          if (!cur.last || new Date(p.paid_at) > new Date(cur.last)) cur.last = p.paid_at;
          paid.set(p.client_id, cur);
        }

        const list: ClientRow[] = [];
        for (const c of clients) {
          const school = c.category_id ? catName.get(c.category_id) : undefined;
          if (!school) continue;
          const ch = round2(charged.get(c.id) ?? 0);
          const pg = paid.get(c.id);
          const paidTotal = round2(pg?.total ?? 0);
          const bal = round2(balance.get(c.id) ?? 0);
          const status = classify(ch, paidTotal, bal);
          const fee = fees.get(c.id);
          // Inativo sem nenhum movimento no mês não interessa.
          if (!c.active && status === "none") continue;
          list.push({
            id: c.id,
            full_name: c.full_name,
            active: c.active,
            school,
            charged: ch,
            expected: round2(fee?.amount ?? 0),
            feeStatus: fee?.status ?? null,
            paid: paidTotal,
            methods: [...(pg?.methods ?? [])],
            lastPaidAt: pg?.last ?? null,
            balance: bal,
            status,
          });
        }
        list.sort((a, b) => a.full_name.localeCompare(b.full_name, "pt-BR"));
        if (!cancelled) setRows(list);
      } catch (err) {
        console.error("[escolinhas]", err);
        toast.error("Não foi possível carregar as escolinhas.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [month]);

  const bySchool = useMemo(
    () => (school === "all" ? rows : rows.filter((r) => r.school === school)),
    [rows, school],
  );

  const counts = useMemo(() => {
    const c: Record<Tab, number> = { paid: 0, partial: 0, unpaid: 0, check: 0, none: 0 };
    let received = 0;
    for (const r of bySchool) {
      c[tabOf(r.status)]++;
      received += r.paid;
    }
    return { ...c, received: round2(received) };
  }, [bySchool]);

  const visible = useMemo(() => {
    const q = normalizeText(search);
    return bySchool.filter(
      (r) => tabOf(r.status) === tab && (!q || normalizeText(r.full_name).includes(q)),
    );
  }, [bySchool, tab, search]);

  // Alunos com valor no cadastro cuja mensalidade do mês não foi lançada.
  const notLaunched = useMemo(() => {
    const list = bySchool.filter((r) => r.active && r.charged === 0 && r.expected > 0);
    return {
      toGenerate: list.filter((r) => r.feeStatus === "gerar"),
      noClass: list.filter((r) => r.feeStatus === "sem_turma"),
    };
  }, [bySchool]);

  const isCurrent = month === currentMonth;
  const cutoff = isCurrent ? todayISO() : monthEndISO(new Date(`${month}-15T12:00:00Z`));

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Escolinhas — mensalidade do mês</h1>
          <p className="text-sm text-muted-foreground">
            Quem já pagou a mensalidade de {monthLabel(month)} no Tênis Kids e no Pickleball.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="Mês anterior"
            onClick={() => setMonth(shiftMonth(month, -1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-[10rem] text-center font-medium">{monthLabel(month)}</div>
          <Button
            variant="outline"
            size="icon"
            aria-label="Próximo mês"
            disabled={isCurrent}
            onClick={() => setMonth(shiftMonth(month, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard
          label="Pagaram"
          value={counts.paid}
          tone="text-emerald-600"
          onClick={() => setTab("paid")}
          active={tab === "paid"}
        />
        <SummaryCard
          label="Pagaram parte"
          value={counts.partial}
          tone="text-amber-600"
          onClick={() => setTab("partial")}
          active={tab === "partial"}
        />
        <SummaryCard
          label="Não pagaram"
          value={counts.unpaid}
          tone="text-red-600"
          onClick={() => setTab("unpaid")}
          active={tab === "unpaid"}
        />
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Recebido no mês
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{fmtBRL(counts.received)}</div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select value={school} onValueChange={setSchool}>
          <SelectTrigger className="w-[220px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">As duas escolinhas</SelectItem>
            {SCHOOL_CATEGORY_NAMES.map((n) => (
              <SelectItem key={n} value={n}>
                {SCHOOL_LABEL[n]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex flex-wrap gap-1">
          {(Object.keys(TAB_LABEL) as Tab[]).map((t) => (
            <Button
              key={t}
              size="sm"
              variant={tab === t ? "default" : "outline"}
              onClick={() => setTab(t)}
            >
              {TAB_LABEL[t]} ({counts[t]})
            </Button>
          ))}
        </div>
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nome…"
          className="w-full sm:w-64"
        />
      </div>

      {!loading && (notLaunched.toGenerate.length > 0 || notLaunched.noClass.length > 0) && (
        <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {notLaunched.toGenerate.length > 0 && (
            <p>
              <strong>{notLaunched.toGenerate.length}</strong> aluno(s) com valor no cadastro e em
              turma, mas sem a mensalidade de {monthLabel(month)} lançada (
              {fmtBRL(notLaunched.toGenerate.reduce((a, r) => a + r.expected, 0))}). Use{" "}
              <strong>Gerar mensalidades</strong> em{" "}
              <Link to="/turmas" className="underline">
                Turmas pickleball
              </Link>{" "}
              ou{" "}
              <Link to="/escolinha-kids" className="underline">
                Escolinha Kids
              </Link>
              .
            </p>
          )}
          {notLaunched.noClass.length > 0 && (
            <p>
              <strong>{notLaunched.noClass.length}</strong> aluno(s) têm valor no cadastro mas não
              estão em nenhuma turma — o sistema só cobra quem está matriculado em turma.
            </p>
          )}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center gap-2 p-10 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
            </div>
          ) : visible.length === 0 ? (
            <div className="p-10 text-center text-muted-foreground">
              Nenhum cliente nesta lista.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Cliente</TableHead>
                  <TableHead>Escolinha</TableHead>
                  <TableHead className="text-right">Mensalidade</TableHead>
                  <TableHead className="text-right">Pago no mês</TableHead>
                  <TableHead>Forma</TableHead>
                  <TableHead>Último pgto</TableHead>
                  <TableHead className="text-right">Saldo da conta</TableHead>
                  <TableHead>Situação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((r) => (
                  <TableRow key={`${r.school}-${r.id}`}>
                    <TableCell className="font-medium">
                      <Link
                        to="/clientes/$clientId"
                        params={{ clientId: r.id }}
                        className="hover:underline"
                      >
                        {r.full_name}
                      </Link>
                      {!r.active && (
                        <Badge variant="outline" className="ml-2">
                          inativo
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>{SCHOOL_LABEL[r.school]}</TableCell>
                    <TableCell className="text-right">
                      <FeeCell row={r} />
                    </TableCell>
                    <TableCell className="text-right">
                      {r.paid > 0 ? fmtBRL(r.paid) : "—"}
                    </TableCell>
                    <TableCell>
                      {r.methods.length
                        ? r.methods.map((m) => METHOD_LABEL[m] ?? m).join(" / ")
                        : "—"}
                    </TableCell>
                    <TableCell>{r.lastPaidAt ? fmtDate(r.lastPaidAt) : "—"}</TableCell>
                    <TableCell
                      className={`text-right ${r.balance < 0 ? "text-red-600" : r.balance > 0 ? "text-emerald-600" : ""}`}
                    >
                      {fmtBRL(r.balance)}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={r.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="space-y-1 text-xs text-muted-foreground">
        <p>
          <strong>Como ler:</strong> "Em dia" = os pagamentos do mês cobrem a mensalidade lançada e
          o saldo da conta está zerado ou positivo em {fmtDate(cutoff)}. "Crédito anterior
          (conferir)" = a mensalidade está lançada, ninguém pagou o mês, mas a conta ficou zerada
          por um crédito antigo — pode ser pagamento adiantado de verdade ou um crédito solto de
          outro mês; confirme com a família antes de considerar pago.
        </p>
        <p>
          "Pagou (sem mensalidade lançada)" = recebeu no mês, mas a conta não tem débito de
          mensalidade. Na coluna Mensalidade, o valor em cinza é o do cadastro do aluno, ainda não
          lançado na conta. Quem aparece em "Sem cobrança/pagamento" não foi cobrado nem pagou: não
          aparece como inadimplente porque o saldo é zero, então vale conferir com os professores.
        </p>
      </div>
    </div>
  );
}

/** Mensalidade lançada; sem lançamento, o valor do cadastro em cinza + o motivo. */
function FeeCell({ row }: { row: ClientRow }) {
  if (row.charged > 0) return <>{fmtBRL(row.charged)}</>;
  if (row.feeStatus === "sem_valor") {
    return <span className="text-xs text-muted-foreground">sem valor no cadastro</span>;
  }
  if (row.expected > 0) {
    const why = row.feeStatus === "sem_turma" ? "sem turma" : "não lançada";
    return (
      <span className="text-muted-foreground">
        {fmtBRL(row.expected)}
        <span className="block text-xs">{why}</span>
      </span>
    );
  }
  return <>—</>;
}

function SummaryCard({
  label,
  value,
  tone,
  onClick,
  active,
}: {
  label: string;
  value: number;
  tone: string;
  onClick: () => void;
  active: boolean;
}) {
  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onClick()}
      className={`cursor-pointer transition-colors hover:bg-muted/40 ${active ? "ring-2 ring-primary" : ""}`}
    >
      <CardHeader className="pb-1">
        <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className={`text-2xl font-bold ${tone}`}>{value}</div>
      </CardContent>
    </Card>
  );
}

function StatusBadge({ status }: { status: Status }) {
  const cls: Record<Status, string> = {
    paid: "bg-emerald-100 text-emerald-800 hover:bg-emerald-100",
    paid_debt: "bg-emerald-50 text-emerald-800 hover:bg-emerald-50",
    covered: "bg-violet-100 text-violet-800 hover:bg-violet-100",
    paid_nofee: "bg-sky-100 text-sky-800 hover:bg-sky-100",
    partial: "bg-amber-100 text-amber-800 hover:bg-amber-100",
    unpaid: "bg-red-100 text-red-800 hover:bg-red-100",
    none: "bg-muted text-muted-foreground hover:bg-muted",
  };
  return <Badge className={cls[status]}>{STATUS_LABEL[status]}</Badge>;
}
