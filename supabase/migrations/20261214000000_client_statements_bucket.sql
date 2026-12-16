-- Extratos em PDF enviados ao cliente pelo WhatsApp.
-- O link wa.me só aceita texto, então o PDF é salvo aqui e a mensagem
-- leva um link assinado (temporário) para o cliente abrir o extrato.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('client-statements', 'client-statements', false, 10485760, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "statements_storage_insert" ON storage.objects;
CREATE POLICY "statements_storage_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'client-statements' AND (public.has_role(auth.uid(), 'admin'::public.app_role) OR public.has_role(auth.uid(), 'recepcionista'::public.app_role) OR public.has_role(auth.uid(), 'diretoria'::public.app_role)));

DROP POLICY IF EXISTS "statements_storage_select" ON storage.objects;
CREATE POLICY "statements_storage_select" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'client-statements' AND (public.has_role(auth.uid(), 'admin'::public.app_role) OR public.has_role(auth.uid(), 'recepcionista'::public.app_role) OR public.has_role(auth.uid(), 'diretoria'::public.app_role)));

DROP POLICY IF EXISTS "statements_storage_delete" ON storage.objects;
CREATE POLICY "statements_storage_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'client-statements' AND (public.has_role(auth.uid(), 'admin'::public.app_role) OR public.has_role(auth.uid(), 'recepcionista'::public.app_role) OR public.has_role(auth.uid(), 'diretoria'::public.app_role)));
