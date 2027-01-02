-- Beautiful Pets — migração: registro de aceite dos termos
--
-- Para o banco que já está no ar: abra o SQL Editor do Supabase,
-- cole este arquivo inteiro e rode uma vez. É idempotente (rodar
-- de novo não quebra nem apaga nada) e não mexe em dado nenhum:
-- perfil que já existe fica com terms_accepted_at/terms_version
-- null, porque não há prova de quando ele aceitou os termos —
-- aceite não se fabrica retroativamente.
--
-- A partir daqui, todo perfil novo criado pelo site nasce com o
-- aceite carimbado pelo servidor (data/hora + versão vigente dos
-- termos, '2027-01-01'), e o cliente não consegue alterar esse
-- registro editando o próprio perfil. Admin e service_role
-- continuam livres, como antes.
--
-- O mesmo conteúdo já está incorporado ao schema.sql completo;
-- este arquivo é só o atalho para não precisar rodar o schema
-- inteiro de novo.

alter table public.profiles add column if not exists terms_accepted_at timestamptz;
alter table public.profiles add column if not exists terms_version text;

-- Função completa e atualizada do guard_profile (substitui a
-- anterior; o trigger profiles_guard continua apontando para ela,
-- não precisa recriar).
create or replace function public.guard_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() is null or auth.role() = 'service_role' or public.is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Cadastro novo sempre nasce cliente e ativo, e com o e-mail
    -- do login (não o que vier no pedido).
    new.role := 'cliente';
    new.status := 'ativo';
    -- Aceite dos termos carimbado pelo servidor, nunca pelo
    -- cliente: vale o relógio e a versão daqui.
    new.terms_accepted_at := now();
    new.terms_version := '2027-01-01';
    if nullif(auth.jwt() ->> 'email', '') is not null then
      new.email := auth.jwt() ->> 'email';
    end if;
    return new;
  end if;

  -- UPDATE de cliente comum: os campos sensíveis ficam como estão.
  -- O registro de aceite é imutável: restaura o que já estava em
  -- vez de aceitar o valor do pedido (e conta antiga com null
  -- continua null, sem aceite retroativo fabricado).
  new.terms_accepted_at := old.terms_accepted_at;
  new.terms_version := old.terms_version;
  if new.id is distinct from old.id then
    raise exception 'O perfil não pode mudar de dono.';
  end if;
  if new.role is distinct from old.role then
    raise exception 'Você não pode alterar o tipo da sua conta.';
  end if;
  if new.status is distinct from old.status then
    raise exception 'Você não pode alterar o status da sua conta.';
  end if;
  if new.email is distinct from old.email then
    if old.email is not null and new.email is not null
       and lower(new.email) = lower(old.email) then
      -- Só mudou maiúscula/minúscula: mantém o que já estava.
      new.email := old.email;
    elsif old.email is null and new.email is not null
       and lower(new.email) = lower(coalesce(auth.jwt() ->> 'email', '')) then
      -- Perfil antigo sem e-mail sendo preenchido com o do login.
      null;
    else
      raise exception 'O e-mail da conta não pode ser alterado por aqui. Fale com a loja, por favor.';
    end if;
  end if;

  return new;
end;
$$;
