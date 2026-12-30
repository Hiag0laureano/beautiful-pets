-- ============================================================
-- Resgate de agendamento de visitante (2026-12-30)
-- Quem agenda sem conta e depois cria conta com o mesmo e-mail
-- passa a ver o agendamento; quem não informou e-mail resgata
-- com o código exibido na tela de sucesso + telefone.
-- Rodar uma vez no SQL Editor do Supabase. Idempotente.
-- ============================================================

create or replace function public.validate_appointment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  settings jsonb := public.schedule_settings();
  privileged boolean := auth.role() is null
    or auth.role() = 'service_role'
    or public.is_admin();
  is_system boolean := auth.role() is null or auth.role() = 'service_role';
  check_new_schedule boolean := false;
  expected_price numeric(10, 2);
  open_time time;
  close_time time;
  interval_min numeric;
  capacity integer;
  blocked_reason text;
  active_count integer;
  entering boolean;
begin
  -- Agendamento online feito com a sessão do administrador aberta
  -- (no site ele navega como visitante) nasce sem vínculo: não é
  -- agendamento do dono nem entra na ficha dele. Encaixe manual
  -- do painel (origin = 'manual') não passa por aqui.
  if tg_op = 'INSERT' and new.origin = 'online' and public.is_admin() then
    new.user_id := null;
    new.email := null;
  end if;

  -- Resgate de agendamento de visitante (migration-resgate): as
  -- funções claim_* ligam esta marca na transação; só vale vincular
  -- agendamento sem dono à própria conta, sem tocar em mais nada.
  if tg_op = 'UPDATE'
     and coalesce(current_setting('bp.claiming', true), '') = '1'
     and old.user_id is null
     and new.user_id = auth.uid()
     and new.id is not distinct from old.id
     and new.email is not distinct from old.email
     and new.pet_name is not distinct from old.pet_name
     and new.phone is not distinct from old.phone
     and new.service is not distinct from old.service
     and new.size is not distinct from old.size
     and new.date is not distinct from old.date
     and new.time is not distinct from old.time
     and new.price is not distinct from old.price
     and new.status is not distinct from old.status
     and new.origin is not distinct from old.origin then
    return new;
  end if;

  if not privileged then
    if tg_op = 'INSERT' then
      if new.user_id is not null and new.user_id is distinct from auth.uid() then
        raise exception 'Agendamento só pode ser criado para a própria conta.';
      end if;
      -- Conta bloqueada ou excluída pelo painel não agenda nem
      -- direto pela API com o token antigo (pelo site a sessão já
      -- é recusada; aqui fecha a porta de trás).
      if auth.uid() is not null and exists (
        select 1 from public.profiles
        where id = auth.uid() and status <> 'ativo'
      ) then
        raise exception 'Sua conta está sem acesso no momento. Fale com a loja, por favor.';
      end if;
      if new.status <> 'confirmado' then
        raise exception 'Agendamento novo entra como confirmado.';
      end if;
      -- Origem manual é só do painel: pelo site, sempre online.
      new.origin := 'online';
      if new.cancel_reason is not null
         or new.cancelled_at is not null
         or new.reschedule_reason is not null then
        raise exception 'Agendamento novo não tem cancelamento nem reagendamento.';
      end if;
      select price into expected_price
      from public.price_table
      where service = new.service and size = new.size;
      if not found then
        raise exception 'Preço não configurado para esse serviço e porte. Fale com a loja, por favor.';
      end if;
      if new.price <> expected_price then
        raise exception 'O valor do agendamento não confere com a tabela de preços.';
      end if;
      new.created_at := now();
      check_new_schedule := true;
    else
      -- UPDATE de cliente comum: só cancelar ou reagendar.
      if old.status <> 'confirmado' then
        raise exception 'Esse agendamento não pode mais ser alterado por aqui. Fale com a loja, por favor.';
      end if;
      if new.id is distinct from old.id
         or new.user_id is distinct from old.user_id
         or new.email is distinct from old.email
         or new.pet_name is distinct from old.pet_name
         or new.breed is distinct from old.breed
         or new.tutor_name is distinct from old.tutor_name
         or new.phone is distinct from old.phone
         or new.service is distinct from old.service
         or new.size is distinct from old.size
         or new.price is distinct from old.price
         or new.origin is distinct from old.origin
         or new.notes is distinct from old.notes
         or new.created_at is distinct from old.created_at then
        raise exception 'Pelo site, só dá para cancelar ou reagendar o agendamento.';
      end if;

      if new.status = 'cancelado' then
        if new.date is distinct from old.date
           or new.time is distinct from old.time
           or new.reschedule_reason is distinct from old.reschedule_reason then
          raise exception 'Ao cancelar, o dia e o horário do agendamento não mudam.';
        end if;
        if new.cancel_reason is null or btrim(new.cancel_reason) = '' then
          raise exception 'Informe o motivo do cancelamento, por favor.';
        end if;
        -- Quem registra quando cancelou é o banco, não o navegador.
        new.cancelled_at := now();
      elsif new.status = 'confirmado' then
        if new.cancel_reason is distinct from old.cancel_reason
           or new.cancelled_at is distinct from old.cancelled_at then
          raise exception 'Pelo site, só dá para cancelar ou reagendar o agendamento.';
        end if;
        check_new_schedule := new.date is distinct from old.date
          or new.time is distinct from old.time;
      else
        raise exception 'Pelo site, só dá para cancelar ou reagendar o agendamento.';
      end if;
    end if;

    -- Dia e horário novos (agendamento ou reagendamento) têm que
    -- caber no funcionamento configurado no painel.
    if check_new_schedule then
      open_time := coalesce(
        (nullif(settings ->> 'openTime', ''))::time, time '09:00'
      );
      close_time := coalesce(
        (nullif(settings ->> 'closeTime', ''))::time, time '17:00'
      );
      interval_min := coalesce((settings ->> 'intervalMin')::numeric, 60);
      if interval_min < 1 then
        interval_min := 60;
      end if;

      if (new.date + new.time) < (now() at time zone 'America/Sao_Paulo') then
        raise exception 'Esse horário já passou. Escolha outro, por favor.';
      end if;

      -- days no formato do JavaScript: 0 = domingo ... 6 = sábado,
      -- igual ao extract(dow ...) do Postgres.
      if not exists (
        select 1
        from jsonb_array_elements_text(
          coalesce(settings -> 'days', '[1,2,3,4,5,6]'::jsonb)
        ) as d(day)
        where d.day = extract(dow from new.date)::integer::text
      ) then
        raise exception 'A loja não atende nesse dia da semana. Escolha outra data, por favor.';
      end if;

      if new.time < open_time or new.time > close_time then
        raise exception 'Horário fora do funcionamento da loja. Escolha outro, por favor.';
      end if;

      if mod(extract(epoch from (new.time - open_time)), interval_min * 60) <> 0 then
        raise exception 'Esse horário não está na grade da loja. Escolha outro, por favor.';
      end if;
    end if;
  end if;

  -- Transição de status do admin (cliente já foi barrado acima;
  -- sistema corrige dado na mão sem a trava). Mesma tabela do
  -- ADMIN_TRANSITIONS no db.js.
  if tg_op = 'UPDATE' and privileged and not is_system
     and new.status is distinct from old.status then
    if not (
      (old.status = 'confirmado' and new.status in
        ('chegou', 'em_atendimento', 'pronto', 'concluído', 'cancelado', 'faltou'))
      or (old.status = 'chegou' and new.status in
        ('confirmado', 'em_atendimento', 'pronto', 'concluído', 'cancelado'))
      or (old.status = 'em_atendimento' and new.status in
        ('confirmado', 'chegou', 'pronto', 'concluído', 'cancelado'))
      or (old.status = 'pronto' and new.status in
        ('confirmado', 'chegou', 'em_atendimento', 'concluído', 'cancelado'))
      or (old.status = 'concluído' and new.status in
        ('confirmado', 'chegou', 'em_atendimento', 'pronto', 'cancelado', 'faltou'))
      or (old.status = 'cancelado' and new.status in ('confirmado', 'faltou'))
      or (old.status = 'faltou' and new.status in ('confirmado', 'cancelado'))
    ) then
      raise exception 'Não é possível mudar esse agendamento de "%" para "%".',
        old.status, new.status;
    end if;
  end if;

  -- Trava de vaga, para todo mundo: data bloqueada e capacidade.
  -- Cancelado e faltou não ocupam vaga.
  if new.status in ('cancelado', 'faltou') then
    return new;
  end if;

  entering := tg_op = 'INSERT'
    or old.date <> new.date
    or old.time <> new.time
    or old.status in ('cancelado', 'faltou');
  if not entering then
    return new;
  end if;

  select nullif(entry ->> 'reason', '')
  into blocked_reason
  from jsonb_array_elements(
    coalesce(settings -> 'blockedDates', '[]'::jsonb)
  ) as entry
  where entry ->> 'date' = new.date::text
  limit 1;

  if found then
    raise exception 'Esse dia está fechado para agendamentos%. Escolha outra data, por favor.',
      case when blocked_reason is null then '' else ' (' || blocked_reason || ')' end;
  end if;

  capacity := public.slot_capacity();

  perform pg_advisory_xact_lock(
    hashtext('beautiful-pets-slot:' || new.date::text || ' ' || new.time::text)
  );

  select count(*)
  into active_count
  from public.appointments
  where date = new.date
    and time = new.time
    and status not in ('cancelado', 'faltou')
    and id <> new.id;

  if active_count >= capacity then
    if capacity > 1 then
      raise exception 'Esse horário já atingiu o limite de % agendamentos. Escolha outro, por favor.',
        capacity;
    else
      raise exception 'Esse horário acabou de ser ocupado. Escolha outro, por favor.';
    end if;
  end if;

  return new;
end;
$$;

-- Vínculo automático por e-mail confirmado da conta logada.
-- Retorna quantos agendamentos foram vinculados.
create or replace function public.claim_guest_appointments()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  mail text;
  total integer;
begin
  if uid is null then
    return 0;
  end if;
  select lower(email) into mail from auth.users where id = uid;
  if mail is null or mail = '' then
    return 0;
  end if;
  perform set_config('bp.claiming', '1', true);
  update public.appointments
     set user_id = uid
   where user_id is null
     and email is not null
     and lower(btrim(email)) = mail;
  get diagnostics total = row_count;
  perform set_config('bp.claiming', '', true);
  return total;
end;
$$;

-- Resgate manual: código (UUID completo ou os 8 primeiros
-- caracteres, como exibido na tela de sucesso) + telefone do
-- agendamento. Só vincula agendamento ainda sem dono.
create or replace function public.claim_appointment_by_code(codigo text, telefone text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  code text := lower(regexp_replace(coalesce(codigo, ''), '[^0-9a-fA-F]', '', 'g'));
  digits text := regexp_replace(coalesce(telefone, ''), '\D', '', 'g');
  total integer;
begin
  if uid is null or length(code) < 8 or length(digits) < 10 then
    return false;
  end if;
  perform set_config('bp.claiming', '1', true);
  update public.appointments
     set user_id = uid
   where user_id is null
     and replace(id::text, '-', '') like code || '%'
     and regexp_replace(phone, '\D', '', 'g') = digits;
  get diagnostics total = row_count;
  perform set_config('bp.claiming', '', true);
  return total > 0;
end;
$$;

revoke all on function public.claim_guest_appointments() from public;
revoke all on function public.claim_appointment_by_code(text, text) from public;
grant execute on function public.claim_guest_appointments() to authenticated;
grant execute on function public.claim_appointment_by_code(text, text) to authenticated;
