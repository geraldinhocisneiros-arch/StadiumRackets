-- Venda de produto da Lojinha (terno de bola, munhequeira, meia, grip...)
-- debitada da conta corrente do cliente.
--
-- Cliente mensalista pega o produto e pede para abater da conta corrente
-- dele. Antes, "Debitar da C/C" só valia para as categorias da lista de
-- payment_to_account_entry; produto era ignorado em silêncio. Agora, venda
-- NOVA de produto (is_pending_payment = false) com account_direction =
-- 'debito' gera um débito na conta corrente do cliente. Só débito: produto
-- nunca gera crédito. A baixa de estoque continua sendo feita por
-- payment_sync_stock (independe da conta corrente).
CREATE OR REPLACE FUNCTION public.is_stock_product_category(_category_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.client_categories c
    WHERE c.id = _category_id
      AND (c.stock_item_id IS NOT NULL OR lower(btrim(c.name)) IN ('grip', 'terno de bola'))
  );
$function$;

CREATE OR REPLACE FUNCTION public.payment_to_account_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _desc TEXT;
  _cat_name TEXT;
  _cat_norm TEXT;
  _entry_amount NUMERIC;
  _bucket TEXT;
  _is_pending BOOLEAN;
  _is_product_debit BOOLEAN;
BEGIN
  SELECT name INTO _cat_name FROM public.client_categories WHERE id = NEW.category_id;
  IF _cat_name IS NULL AND NEW.client_id IS NOT NULL THEN
    SELECT cc.name INTO _cat_name
    FROM public.clients cl
    LEFT JOIN public.client_categories cc ON cc.id = cl.category_id
    WHERE cl.id = NEW.client_id;
  END IF;

  _cat_norm := lower(btrim(COALESCE(_cat_name, '')));
  _cat_norm := translate(
    _cat_norm,
    'áàâãäåāăąéèêëēĕėęěíìîïīĭįóòôõöøōŏőúùûüūŭůűųçćčĉċñńňņṅÿýŷ',
    'aaaaaaaaaeeeeeeeeeiiiiiiiooooooooouuuuuuuuucccccnnnnnyyy'
  );

  _is_pending := (
    NEW.client_id IS NOT NULL
    AND NEW.received = false
    AND NEW.amount > 0
    AND public.is_avulso_category_norm(_cat_norm)
    AND COALESCE(NEW.to_account, false) = false
    AND NEW.created_at >= '2026-11-24 13:05:00+00'::timestamptz
  );

  IF _is_pending THEN
    _desc := COALESCE(NEW.notes, 'Pendente' || CASE WHEN _cat_name IS NOT NULL THEN ' - ' || _cat_name ELSE '' END);
    _bucket := 'geral';
    INSERT INTO public.account_entries(client_id, entry_type, amount, description, entry_date, payment_id, recorded_by, bucket)
    VALUES (
      NEW.client_id,
      'debito'::public.account_entry_type,
      NEW.amount,
      _desc,
      (NEW.paid_at AT TIME ZONE 'America/Sao_Paulo')::date,
      NEW.id,
      NEW.recorded_by,
      _bucket
    );
    RETURN NEW;
  END IF;

  IF NEW.client_id IS NULL OR NEW.to_account = false OR NEW.account_direction IS NULL THEN
    RETURN NEW;
  END IF;

  _is_product_debit := (
    NEW.account_direction = 'debito'
    AND NOT COALESCE(NEW.is_pending_payment, false)
    AND public.is_stock_product_category(NEW.category_id)
  );

  IF NOT _is_product_debit AND _cat_norm NOT IN ('mensalista', 'debito avulso', 'saldo anterior', 'credito gympass', 'pendencia avulsa', 'estorno', 'energia (luz)', 'ranking masculino', 'ranking feminino', 'ranking dupla', 'escolinha tenis', 'escolinha pickleball') THEN
    RETURN NEW;
  END IF;

  IF _is_product_debit THEN
    _desc := COALESCE(_cat_name, 'Produto')
      || CASE WHEN COALESCE(NEW.quantity, 1) > 1 THEN ' x' || NEW.quantity ELSE '' END
      || CASE WHEN NEW.notes IS NOT NULL AND btrim(NEW.notes) <> '' THEN ' — ' || NEW.notes ELSE '' END;
  ELSE
    _desc := COALESCE(NEW.notes, 'Lançamento do caixa');
  END IF;

  IF _cat_norm = 'credito gympass' THEN
    _entry_amount := NEW.amount - COALESCE(NEW.passthrough_amount, 0);
  ELSE
    _entry_amount := NEW.amount;
  END IF;

  IF _entry_amount <= 0 THEN
    RETURN NEW;
  END IF;

  _bucket := 'geral';

  INSERT INTO public.account_entries(client_id, entry_type, amount, description, entry_date, payment_id, recorded_by, bucket)
  VALUES (
    NEW.client_id,
    NEW.account_direction::public.account_entry_type,
    _entry_amount,
    _desc,
    (NEW.paid_at AT TIME ZONE 'America/Sao_Paulo')::date,
    NEW.id,
    NEW.recorded_by,
    _bucket
  );

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.payment_update_account_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _desc TEXT;
  _cat_name TEXT;
  _cat_norm TEXT;
  _eligible BOOLEAN;
  _existing_id UUID;
  _entry_amount NUMERIC;
  _bucket TEXT;
  _direction public.account_entry_type;
  _is_pending BOOLEAN;
  _is_product_debit BOOLEAN;
BEGIN
  SELECT name INTO _cat_name FROM public.client_categories WHERE id = NEW.category_id;
  IF _cat_name IS NULL AND NEW.client_id IS NOT NULL THEN
    SELECT cc.name INTO _cat_name
    FROM public.clients cl
    LEFT JOIN public.client_categories cc ON cc.id = cl.category_id
    WHERE cl.id = NEW.client_id;
  END IF;

  _cat_norm := lower(btrim(COALESCE(_cat_name, '')));
  _cat_norm := translate(
    _cat_norm,
    'áàâãäåāăąéèêëēĕėęěíìîïīĭįóòôõöøōŏőúùûüūŭůűųçćčĉċñńňņṅÿýŷ',
    'aaaaaaaaaeeeeeeeeeiiiiiiiooooooooouuuuuuuuucccccnnnnnyyy'
  );

  _is_pending := (
    NEW.client_id IS NOT NULL
    AND NEW.received = false
    AND NEW.amount > 0
    AND public.is_avulso_category_norm(_cat_norm)
    AND COALESCE(NEW.to_account, false) = false
    AND NEW.created_at >= '2026-11-24 13:05:00+00'::timestamptz
  );

  _is_product_debit := (
    NEW.client_id IS NOT NULL
    AND NEW.to_account = true
    AND NEW.account_direction = 'debito'
    AND NOT COALESCE(NEW.is_pending_payment, false)
    AND public.is_stock_product_category(NEW.category_id)
  );

  IF _is_pending THEN
    _eligible := true;
    _entry_amount := NEW.amount;
    _direction := 'debito'::public.account_entry_type;
    _bucket := 'geral';
    _desc := COALESCE(NEW.notes, 'Pendente' || CASE WHEN _cat_name IS NOT NULL THEN ' - ' || _cat_name ELSE '' END);
  ELSE
    _eligible := (
      NEW.client_id IS NOT NULL
      AND NEW.to_account = true
      AND NEW.account_direction IS NOT NULL
      AND (
        _is_product_debit
        OR _cat_norm IN ('mensalista', 'debito avulso', 'saldo anterior', 'credito gympass', 'pendencia avulsa', 'estorno', 'energia (luz)', 'ranking masculino', 'ranking feminino', 'ranking dupla', 'escolinha tenis', 'escolinha pickleball')
      )
    );

    IF _cat_norm = 'credito gympass' THEN
      _entry_amount := NEW.amount - COALESCE(NEW.passthrough_amount, 0);
    ELSE
      _entry_amount := NEW.amount;
    END IF;

    _bucket := 'geral';

    IF NEW.account_direction IS NOT NULL THEN
      _direction := NEW.account_direction::public.account_entry_type;
    END IF;

    IF _is_product_debit THEN
      _desc := COALESCE(_cat_name, 'Produto')
        || CASE WHEN COALESCE(NEW.quantity, 1) > 1 THEN ' x' || NEW.quantity ELSE '' END
        || CASE WHEN NEW.notes IS NOT NULL AND btrim(NEW.notes) <> '' THEN ' — ' || NEW.notes ELSE '' END;
    ELSE
      _desc := COALESCE(NEW.notes, 'Lançamento do caixa');
    END IF;
  END IF;

  SELECT id INTO _existing_id FROM public.account_entries WHERE payment_id = NEW.id LIMIT 1;

  IF NOT _eligible OR _entry_amount <= 0 THEN
    IF _existing_id IS NOT NULL THEN
      DELETE FROM public.account_entries WHERE id = _existing_id;
    END IF;
    RETURN NEW;
  END IF;

  IF _existing_id IS NULL THEN
    INSERT INTO public.account_entries(
      client_id, entry_type, amount, description, entry_date, payment_id, recorded_by, bucket
    ) VALUES (
      NEW.client_id,
      _direction,
      _entry_amount,
      _desc,
      (NEW.paid_at AT TIME ZONE 'America/Sao_Paulo')::date,
      NEW.id,
      COALESCE(NEW.updated_by, NEW.recorded_by),
      _bucket
    );
  ELSE
    UPDATE public.account_entries
    SET
      client_id = NEW.client_id,
      entry_type = _direction,
      amount = _entry_amount,
      description = _desc,
      entry_date = (NEW.paid_at AT TIME ZONE 'America/Sao_Paulo')::date,
      bucket = _bucket,
      updated_at = now()
    WHERE id = _existing_id;
  END IF;

  RETURN NEW;
END;
$function$;
