-- Apagar um lançamento do Caixa tem que tirar a cobrança dele da conta
-- corrente. A FK account_entries.payment_id é ON DELETE SET NULL, então ao
-- refazer/apagar uma presença no mapa a cobrança ficava solta e a nova
-- entrava por cima (cliente cobrado em dobro).
-- Não mexe nas cobranças que já ficaram soltas: essas são revisadas à mão.
CREATE OR REPLACE FUNCTION public.payment_delete_account_entry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM public.account_entries WHERE payment_id = OLD.id;
  RETURN OLD;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.payment_delete_account_entry() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_payment_delete_account_entry ON public.payments;
CREATE TRIGGER trg_payment_delete_account_entry
  BEFORE DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payment_delete_account_entry();
