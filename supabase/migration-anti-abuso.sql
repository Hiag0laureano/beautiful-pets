-- Anti-abuso do agendamento online (2026-12-30)
alter table public.appointments drop constraint if exists appointments_field_lengths;
alter table public.appointments add constraint appointments_field_lengths check (
  char_length(pet_name) between 1 and 60 and char_length(tutor_name) between 1 and 80
  and char_length(phone) between 10 and 20
  and (breed is null or char_length(breed) <= 60)
  and (notes is null or char_length(notes) <= 500)
  and (email is null or email = '' or (char_length(email) <= 120 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'))
);
create or replace function public.guard_online_booking() returns trigger
language plpgsql security definer set search_path = public as $$
declare futuros int;
begin
  if new.origin = 'online' then
    if new.date > current_date + 60 then raise exception 'Agendamento só até 60 dias à frente.'; end if;
    if new.date < current_date then raise exception 'Data no passado.'; end if;
    select count(*) into futuros from public.appointments
      where regexp_replace(phone,'\D','','g') = regexp_replace(new.phone,'\D','','g')
        and date >= current_date and status not in ('cancelado','faltou','concluído');
    if futuros >= 5 then raise exception 'Limite de 5 agendamentos futuros por telefone.'; end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_online_booking on public.appointments;
create trigger guard_online_booking before insert on public.appointments
  for each row execute function public.guard_online_booking();
