-- Acompanhamento de cobrança: baixa automática também quando a recepção
-- lança um pagamento na conta do cliente depois da mensagem.
--
-- Antes só fechava com o saldo em dia. Pedido da gerência: se a recepção
-- já subiu o pagamento vinculado ao cliente, o caso está resolvido e sai
-- da lista. "Pagamento vinculado" = crédito na conta corrente do cliente
-- (account_entries 'credito') lançado depois da última mensagem. Locação
-- paga na hora no balcão NÃO conta: não abate a dívida, e o devedor que
-- continua jogando fecharia o caso sem ter pago o que deve.
CREATE OR REPLACE FUNCTION public.cobranca_followups_auto_resolve()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _row record;
  _balance numeric;
  _credit numeric;
  _note text;
  _count integer := 0;
BEGIN
  FOR _row IN
    SELECT f.id, f.client_id, f.last_sent_at
    FROM public.cobranca_followups f
    WHERE f.status = 'active'
      AND COALESCE((
        SELECT e.event_type
        FROM public.cobranca_followup_events e
        WHERE e.followup_id = f.id
        ORDER BY e.created_at DESC
        LIMIT 1
      ), '') <> 'reopened'
    FOR UPDATE OF f SKIP LOCKED
  LOOP
    _balance := public.client_account_balance(_row.client_id);
    SELECT COALESCE(sum(a.amount), 0) INTO _credit
    FROM public.account_entries a
    WHERE a.client_id = _row.client_id
      AND a.entry_type = 'credito'
      AND a.created_at > _row.last_sent_at;

    IF _balance >= 0 OR _credit > 0 THEN
      _note := CASE
        WHEN _credit > 0 THEN
          'Pagamento de R$ ' || to_char(_credit, 'FM999G990D00') || ' lançado na conta depois da mensagem'
          || CASE WHEN _balance < 0
               THEN ' — saldo ainda negativo: R$ ' || to_char(-_balance, 'FM999G990D00') || '.'
               ELSE ' — saldo em dia.' END
        ELSE 'Pago — baixa automática (saldo em dia).'
      END;

      UPDATE public.cobranca_followups
      SET status = 'resolved',
          resolved_by = NULL,
          resolved_at = now(),
          resolved_note = _note,
          updated_at = now()
      WHERE id = _row.id;

      INSERT INTO public.cobranca_followup_events
        (followup_id, event_type, actor, note, balance_at_event)
      VALUES (_row.id, 'resolved', NULL, 'Baixa automática: ' || _note, _balance);

      _count := _count + 1;
    END IF;
  END LOOP;

  RETURN _count;
END;
$function$;
