// Acompanhamento de cobrança: cada WhatsApp de cobrança enviado pela aba
// Inadimplentes abre (ou renova) um caso do cliente — ver logWhatsAppSent e
// cobranca_followup_register_send. 3 dias depois da mensagem a recepção é
// lembrada de verificar se o caso foi resolvido. O caso sai sozinho da
// lista quando entra pagamento na conta do cliente depois da mensagem ou o
// saldo fica em dia (cobranca_followups_auto_resolve, a cada 10 min e a
// cada consulta da lista).
import { supabase } from "@/integrations/supabase/client";

export const FOLLOWUP_CHECK_DAYS = 3;
const DAY_MS = 24 * 3600 * 1000;

export interface CobrancaCase {
  id: string;
  client_id: string;
  client_name: string;
  client_phone: string | null;
  client_active: boolean;
  status: string;
  last_sent_at: string;
  send_count: number;
  balance_at_last_send: number;
  current_balance: number;
  resolved_at: string | null;
  resolved_note: string | null;
  kept_at: string | null;
  kept_by_name: string | null;
  last_note: string | null;
}

/**
 * Quando a recepção deve verificar o caso: 3 dias depois da última
 * mensagem, ou 3 dias depois do último "ainda não resolvido".
 */
export function checkDueAt(c: Pick<CobrancaCase, "last_sent_at" | "kept_at">): number {
  const base = Math.max(
    new Date(c.last_sent_at).getTime(),
    c.kept_at ? new Date(c.kept_at).getTime() : 0,
  );
  return base + FOLLOWUP_CHECK_DAYS * DAY_MS;
}

export const isCheckDue = (c: CobrancaCase, now = Date.now()) => checkDueAt(c) <= now;

export async function fetchCobrancaCases(
  status: "active" | "resolved",
): Promise<CobrancaCase[] | null> {
  const { data, error } = await supabase.rpc("cobranca_followups_list", { _status: status });
  if (error) return null;
  return (
    ((data ?? []) as unknown as CobrancaCase[])
      // Cadastro inativo não é cobrado (mesma regra da aba Inadimplentes): o
      // caso some da lista e do lembrete de 3 dias, mas o saldo fica como está.
      .filter((c) => status !== "active" || c.client_active !== false)
      .map((c) => ({
        ...c,
        balance_at_last_send: Number(c.balance_at_last_send ?? 0),
        current_balance: Number(c.current_balance ?? 0),
      }))
  );
}

async function callRpc(
  fn: "cobranca_followup_resolve" | "cobranca_followup_keep",
  id: string,
  note: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc(fn, { _followup_id: id, _note: note });
  if (error) return error.message;
  const res = data as { ok?: boolean; error?: string } | null;
  return res?.ok ? null : (res?.error ?? "Não foi possível registrar.");
}

/** Recepção confirma que o caso foi resolvido. Devolve a mensagem de erro, ou null. */
export const resolveCase = (id: string, note = "Resolvido — confirmado pela recepção.") =>
  callRpc("cobranca_followup_resolve", id, note);

/** Ainda não resolvido: verificar de novo daqui a 3 dias. */
export const keepCase = (id: string) =>
  callRpc("cobranca_followup_keep", id, "Ainda não resolvido — verificar de novo em 3 dias.");
