import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { fmtBRL } from "@/lib/format";
import { CLOSING_METHODS, PAYMENT_METHOD_LABELS as METHOD_LABELS } from "@/lib/payment-methods";
import { toast } from "sonner";

interface PendingClosing {
  id: string;
  closing_date: string;
  closed_at: string;
  counted: Record<string, number> | null;
  system_totals: Record<string, number> | null;
  differences: Record<string, number>;
}

const MIN_TEXT = 10;

const order = (m: string) => {
  const i = CLOSING_METHODS.indexOf(m);
  return i === -1 ? 999 : i;
};

/**
 * Mostra a quem fechou o caixa onde deu divergência e pede a justificativa.
 * Só aparece depois que a contagem já está gravada (o fechamento é às cegas).
 * Quem deixa para depois é lembrado ao abrir o Caixa de novo.
 * `refreshKey` muda a cada fechamento confirmado.
 */
export function CashDivergenceDialog({ refreshKey }: { refreshKey: number }) {
  const [queue, setQueue] = useState<PendingClosing[]>([]);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any).rpc("my_cash_closings_to_justify");
    if (error) {
      console.error("[fechamento] divergências a justificar", error);
      if (refreshKey > 0) {
        toast.error("O caixa foi fechado, mas não consegui verificar se houve divergência. Atualize a página.");
      }
      return;
    }
    const list = (data ?? []) as PendingClosing[];
    setQueue(list);
    if (refreshKey > 0 && list.length === 0) toast.success("Caixa conferido: sem divergência.");
  }, [refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const current = queue[0];
  if (!current) return null;

  const lines = Object.entries(current.differences)
    .map(([m, v]) => ({ m, diff: Number(v) }))
    .filter((l) => Math.abs(l.diff) >= 0.005)
    .sort((a, b) => order(a.m) - order(b.m));

  const save = async () => {
    setSaving(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).rpc("justify_cash_closing", {
      _closing_id: current.id,
      _text: text.trim(),
    });
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Justificativa registrada.");
    setText("");
    setQueue((q) => q.slice(1));
  };

  const [y, mo, d] = current.closing_date.split("-");
  const hour = new Date(current.closed_at).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <Dialog open>
      <DialogContent
        className="max-w-xl [&>button:last-child]:hidden"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-red-600" />
            Divergência no fechamento de {d}/{mo}/{y}, {hour}
          </DialogTitle>
          <DialogDescription>
            O caixa já foi fechado com os valores que você contou. Veja onde não bateu e explique o
            que aconteceu.
          </DialogDescription>
        </DialogHeader>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Forma</TableHead>
                <TableHead className="text-right">Sistema</TableHead>
                <TableHead className="text-right">Você contou</TableHead>
                <TableHead className="text-right">Diferença</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.m}>
                  <TableCell className="font-medium">{METHOD_LABELS[l.m] ?? l.m}</TableCell>
                  <TableCell className="text-right">
                    {fmtBRL(Number(current.system_totals?.[l.m] ?? 0))}
                  </TableCell>
                  <TableCell className="text-right">
                    {fmtBRL(Number(current.counted?.[l.m] ?? 0))}
                  </TableCell>
                  <TableCell
                    className={`text-right font-medium ${l.diff < 0 ? "text-red-600" : "text-amber-600"}`}
                  >
                    {l.diff < 0 ? "Faltou" : "Sobrou"} {fmtBRL(Math.abs(l.diff))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <div className="space-y-2">
          <Label htmlFor="cash-justification">
            Justificativa <span className="text-destructive">*</span>
          </Label>
          <Textarea
            id="cash-justification"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ex.: Pix do bar recebido junto e não lançado no Caixa."
            rows={3}
          />
          <p className="text-xs text-muted-foreground">
            A gerência recebe junto com o fechamento. Depois de enviada, não pode ser alterada.
          </p>
        </div>
        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              setText("");
              setQueue([]);
              toast.warning("A justificativa ficou pendente e vai aparecer de novo ao abrir o Caixa.");
            }}
          >
            Justificar depois
          </Button>
          <Button onClick={save} disabled={saving || text.trim().length < MIN_TEXT}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Enviar justificativa
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
