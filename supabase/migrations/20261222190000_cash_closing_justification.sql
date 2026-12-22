-- Divergência aparece para quem fechou o caixa logo DEPOIS de gravar a
-- contagem (antes continua às cegas), para a pessoa justificar na hora.
-- A justificativa é gravada uma única vez e não altera os valores.
ALTER TABLE public.cash_closings
  ADD COLUMN IF NOT EXISTS divergence_justification text,
  ADD COLUMN IF NOT EXISTS divergence_justified_at timestamptz;

-- Fechamentos do próprio usuário, com divergência e sem justificativa.
-- Vale a partir da implantação; os antigos não são cobrados.
CREATE OR REPLACE FUNCTION public.my_cash_closings_to_justify()
RETURNS TABLE (id uuid, closing_date date, closed_at timestamptz, counted jsonb, system_totals jsonb, differences jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.id, c.closing_date, c.closed_at, c.totals_counted, c.server_totals_system, c.server_differences
  FROM public.cash_closings c
  WHERE c.closed_by = auth.uid()
    AND c.closing_date >= DATE '2026-12-22'
    AND c.divergence_justification IS NULL
    AND EXISTS (
      SELECT 1 FROM jsonb_each_text(coalesce(c.server_differences, '{}'::jsonb)) d
      WHERE abs(d.value::numeric) >= 0.005
    )
  ORDER BY c.closed_at DESC;
$$;

CREATE OR REPLACE FUNCTION public.justify_cash_closing(_closing_id uuid, _text text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(length(btrim(_text)), 0) < 10 THEN
    RAISE EXCEPTION 'Explique o que aconteceu (mínimo de 10 caracteres).';
  END IF;

  UPDATE public.cash_closings
     SET divergence_justification = btrim(_text),
         divergence_justified_at = now()
   WHERE id = _closing_id
     AND closed_by = auth.uid()
     AND divergence_justification IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Este fechamento já foi justificado ou não é seu.';
  END IF;

  PERFORM public.log_audit_event(
    'cash_closing_justification', _closing_id, 'create',
    jsonb_build_object('justification', btrim(_text))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.my_cash_closings_to_justify() FROM public, anon;
REVOKE ALL ON FUNCTION public.justify_cash_closing(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_cash_closings_to_justify() TO authenticated;
GRANT EXECUTE ON FUNCTION public.justify_cash_closing(uuid, text) TO authenticated;
