-- Conferência do fechamento de caixa pela gerência.
--
-- A recepcionista fecha às cegas (contagem registrada antes de ver o sistema).
-- Depois a gerência reconta dinheiro e canhotos, digita o que encontrou por
-- forma (também às cegas) e marca o fechamento como OK ou Divergente,
-- apontando onde ficou a diferença.
--
-- Os valores do fechamento em si continuam imutáveis: a conferência só é
-- gravada pela função review_cash_closing, que mexe apenas nas colunas review_*.

ALTER TABLE public.cash_closings
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'pendente',
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_counted jsonb,
  ADD COLUMN IF NOT EXISTS review_notes text;

-- Fechamentos anteriores a esta mudança não entram na fila de conferência.
UPDATE public.cash_closings SET review_status = 'legado' WHERE review_status = 'pendente';

ALTER TABLE public.cash_closings DROP CONSTRAINT IF EXISTS cash_closings_review_status_check;
ALTER TABLE public.cash_closings
  ADD CONSTRAINT cash_closings_review_status_check
  CHECK (review_status IN ('pendente', 'ok', 'divergente', 'legado'));

CREATE INDEX IF NOT EXISTS idx_cash_closings_review_status
  ON public.cash_closings (review_status, closing_date DESC);

CREATE OR REPLACE FUNCTION public.review_cash_closing(
  _closing_id uuid,
  _status text,
  _counted jsonb,
  _notes text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _old public.cash_closings%ROWTYPE;
BEGIN
  IF _uid IS NULL OR NOT (
    public.has_role(_uid, 'admin'::public.app_role)
    OR public.has_role(_uid, 'diretoria'::public.app_role)
  ) THEN
    RAISE EXCEPTION 'Apenas a gerência (admin/diretoria) pode conferir fechamentos.';
  END IF;

  IF _status NOT IN ('ok', 'divergente') THEN
    RAISE EXCEPTION 'Status de conferência inválido: %', _status;
  END IF;

  IF _status = 'divergente' AND coalesce(length(trim(_notes)), 0) < 10 THEN
    RAISE EXCEPTION 'Aponte onde ficou a divergência (mínimo de 10 caracteres).';
  END IF;

  SELECT * INTO _old FROM public.cash_closings WHERE id = _closing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fechamento não encontrado.';
  END IF;

  UPDATE public.cash_closings
     SET review_status  = _status,
         reviewed_by    = _uid,
         reviewed_at    = now(),
         review_counted = _counted,
         review_notes   = nullif(trim(_notes), '')
   WHERE id = _closing_id;

  PERFORM public.log_audit_event(
    'cash_closing_review',
    _closing_id,
    CASE WHEN _old.review_status IN ('pendente', 'legado') THEN 'create' ELSE 'update' END,
    jsonb_build_object(
      'previous_status', _old.review_status,
      'previous_counted', _old.review_counted,
      'previous_notes', _old.review_notes,
      'status', _status,
      'counted', _counted,
      'notes', _notes
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.review_cash_closing(uuid, text, jsonb, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_cash_closing(uuid, text, jsonb, text) TO authenticated;
