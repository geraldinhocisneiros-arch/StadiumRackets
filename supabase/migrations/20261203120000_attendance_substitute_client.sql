-- Substituto num horário fixo dividido: quando um dos fixos não vem e outra
-- pessoa joga no lugar dele naquele dia, a presença é marcada como "Veio" no
-- client_schedule do fixo (a divisão da quadra continua a mesma), mas a
-- cobrança vai para quem veio no lugar — guardado aqui.
ALTER TABLE public.client_schedule_attendance
  ADD COLUMN IF NOT EXISTS substitute_client_id uuid
  REFERENCES public.clients(id) ON DELETE SET NULL;
