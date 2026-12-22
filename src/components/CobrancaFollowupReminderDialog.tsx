import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { CheckCircle2, Clock, MessageCircle, PhoneCall } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { fmtBRL, fmtDateTime, todayISO } from "@/lib/format";
import { sendOverdueBalanceReminder } from "@/lib/whatsapp";
import {
  fetchCobrancaCases,
  isCheckDue,
  keepCase,
  resolveCase,
  type CobrancaCase,
} from "@/lib/cobranca-followups";

const CHECK_INTERVAL_MS = 5 * 60_000;
const SNOOZE_MS = 60 * 60_000;
const SNOOZE_STORAGE_KEY = "sr_cobranca_followup_snooze_until";
// Data (Recife) em que pediram "Não lembrar mais hoje" neste aparelho — o
// pop-up só volta no dia seguinte.
const DISMISS_STORAGE_KEY = "sr_cobranca_followup_dismissed_date";

function snoozedUntil(): number {
  try {
    return Number(window.localStorage.getItem(SNOOZE_STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

function dismissedToday(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_STORAGE_KEY) === todayISO();
  } catch {
    return false;
  }
}

/** Ações de um caso de cobrança — usadas no pop-up e na página. */
export function CobrancaCaseActions({
  c,
  onDone,
  size = "sm",
}: {
  c: CobrancaCase;
  onDone: () => void;
  size?: "sm" | "default";
}) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string | null>, ok: string) => {
    setBusy(true);
    const err = await fn();
    setBusy(false);
    if (err) return toast.error(err);
    toast.success(ok);
    onDone();
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size={size}
        className="bg-emerald-600 text-white hover:bg-emerald-700"
        disabled={busy}
        onClick={() => void run(() => resolveCase(c.id), `${c.client_name}: caso resolvido`)}
      >
        <CheckCircle2 className="mr-1 h-4 w-4" />
        Resolvido
      </Button>
      <Button
        size={size}
        variant="outline"
        disabled={busy}
        onClick={async () => {
          await sendOverdueBalanceReminder(c.client_id);
          // O registro do envio (nova data da mensagem) é gravado em segundo plano.
          window.setTimeout(onDone, 1500);
        }}
      >
        <MessageCircle className="mr-1 h-4 w-4" />
        Cobrar de novo
      </Button>
      <Button
        size={size}
        variant="ghost"
        disabled={busy}
        onClick={() =>
          void run(() => keepCase(c.id), `${c.client_name}: verificar de novo em 3 dias`)
        }
      >
        <Clock className="mr-1 h-4 w-4" />
        Não resolvido — ver em 3 dias
      </Button>
    </div>
  );
}

/**
 * Pop-up da recepção: casos de cobrança que completaram 3 dias desde a
 * mensagem (ou desde o último "ver em 3 dias") e continuam em aberto.
 * Cada caso só sai com uma resposta: Resolvido, Cobrar de novo (nova
 * mensagem, novo prazo) ou Não resolvido (novo prazo). Pagamento lançado na
 * conta do cliente tira o caso sozinho. "Lembrar em 1 hora" só adia; "Não lembrar mais hoje" cala o pop-up neste
 * aparelho até o dia seguinte.
 */
export function CobrancaFollowupReminderDialog({ enabled }: { enabled: boolean }) {
  const [rows, setRows] = useState<CobrancaCase[]>([]);
  const [snoozeTick, setSnoozeTick] = useState(0);

  const refresh = useCallback(async () => {
    if (Date.now() < snoozedUntil() || dismissedToday()) {
      setRows([]);
      return;
    }
    const all = await fetchCobrancaCases("active");
    if (all) setRows(all.filter((c) => isCheckDue(c)));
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

  const snooze = () => {
    try {
      window.localStorage.setItem(SNOOZE_STORAGE_KEY, String(Date.now() + SNOOZE_MS));
    } catch {
      // sem localStorage o adiamento vale até a próxima checagem.
    }
    setRows([]);
    setSnoozeTick((t) => t + 1);
  };

  const dismissForToday = () => {
    try {
      window.localStorage.setItem(DISMISS_STORAGE_KEY, todayISO());
    } catch {
      // sem localStorage, vale o adiamento de 1 hora.
    }
    snooze();
  };

  return (
    <Dialog open={enabled && rows.length > 0}>
      <DialogContent
        className="sm:max-w-2xl max-h-[90vh] overflow-y-auto [&>button.absolute]:hidden"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PhoneCall className="h-5 w-5 text-rose-600" />
            Cobranças para verificar ({rows.length})
          </DialogTitle>
          <DialogDescription>
            A mensagem de cobrança foi enviada há 3 dias ou mais e nenhum pagamento entrou na conta
            do cliente. O caso foi resolvido?
          </DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-md border">
          {rows.map((c) => (
            <li key={c.id} className="space-y-2 p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-medium">{c.client_name}</span>
                <span className="font-semibold text-rose-600">
                  {c.current_balance < 0 ? `deve ${fmtBRL(-c.current_balance)}` : "saldo em dia"}
                </span>
              </div>
              <div className="text-xs text-muted-foreground">
                Mensagem em {fmtDateTime(c.last_sent_at)}
                {c.send_count > 1 && <> · {c.send_count}ª cobrança</>}
                {c.kept_at && <> · última verificação {fmtDateTime(c.kept_at)}</>}
              </div>
              <CobrancaCaseActions c={c} onDone={() => void refresh()} />
            </li>
          ))}
        </ul>
        <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
          <Button asChild variant="link" className="px-0">
            <Link to="/cobrancas" onClick={snooze}>
              Abrir acompanhamento de cobrança
            </Link>
          </Button>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={dismissForToday}>
              Não lembrar mais hoje
            </Button>
            <Button variant="outline" onClick={snooze}>
              Lembrar em 1 hora
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
