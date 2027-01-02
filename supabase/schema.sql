-- Beautiful Pets — banco de dados do sistema de agendamento
--
-- Como usar: crie um projeto no Supabase, abra o SQL Editor,
-- cole este arquivo inteiro e rode. Depois preencha a URL e a
-- anon key em assets/js/config.js e promova a conta do dono a
-- administradora com o comando comentado no fim do arquivo.
--
-- O arquivo é reexecutável: rodar de novo não quebra nem apaga
-- dado nenhum (tabelas "if not exists", policies e triggers
-- derrubados e recriados, seeds com "on conflict do nothing").
-- Serve tanto para instalação nova quanto como migração para
-- quem já rodou uma versão anterior deste schema.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------

-- Perfis: um registro por usuário do Supabase Auth.
-- role 'cliente' é o padrão; o dono da loja vira 'admin' na mão
-- (veja o fim do arquivo). Quem impede o cliente de se promover
-- sozinho pelo site é o trigger guard_profile, mais abaixo.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text,
  email text,
  phone text,
  cep text,
  street text,
  number text,
  complement text,
  neighborhood text,
  city text,
  role text not null default 'cliente' check (role in ('cliente', 'admin')),
  -- Gestão de usuários do painel: 'bloqueado' e 'excluido' impedem o
  -- acesso pelo site sem apagar nada (exclusão lógica). Os dados e os
  -- agendamentos da pessoa continuam no banco.
  status text not null default 'ativo'
    check (status in ('ativo', 'bloqueado', 'excluido')),
  -- Registro de aceite dos termos: quem grava é o trigger
  -- guard_profile no nascimento do perfil (data/hora do servidor
  -- + versão vigente dos termos). Conta antiga, criada antes
  -- deste registro existir, fica com null: aceite não se fabrica
  -- retroativamente.
  terms_accepted_at timestamptz,
  terms_version text,
  created_at timestamptz not null default now()
);

-- Tabela de preços: serviço x porte.
create table if not exists public.price_table (
  service text not null check (service in ('banho', 'tosa', 'combo')),
  size text not null check (size in ('P', 'M', 'G')),
  price numeric(10, 2) not null
    constraint price_table_price_positive check (price > 0),
  primary key (service, size)
);

-- Preços padrão de partida (editáveis no painel). "on conflict do
-- nothing": rodar o schema de novo não sobrescreve preço ajustado.
insert into public.price_table (service, size, price) values
  ('banho', 'P', 40), ('banho', 'M', 55), ('banho', 'G', 75),
  ('tosa',  'P', 45), ('tosa',  'M', 60), ('tosa',  'G', 80),
  ('combo', 'P', 70), ('combo', 'M', 95), ('combo', 'G', 130)
on conflict (service, size) do nothing;

-- Agendamentos.
-- Quantos agendamentos ativos cabem no mesmo horário é a
-- configuração "capacity" (1 a 5, padrão 1) guardada em settings.
-- Quem barra acima da capacidade — e em data bloqueada — é o
-- trigger validate_appointment, no fim deste arquivo, que conta
-- quem ocupa vaga no date+time: confirmado, chegou,
-- em_atendimento, pronto e concluído (o concluído ocupou o
-- horário historicamente). Cancelado e faltou liberam a vaga
-- para outra pessoa. O mesmo trigger valida preço, dia, horário
-- e transições de status de quem agenda pelo site (ver a seção
-- de triggers). Receita só entra em 'concluído' (grafia antiga,
-- com acento, mantida); os status operacionais novos são
-- chegou, em_atendimento, pronto e faltou. origin diz de onde
-- veio: 'online' (site) ou 'manual' (dono criou no painel).
create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  email text,
  pet_name text not null,
  breed text,
  tutor_name text not null,
  phone text not null,
  service text not null check (service in ('banho', 'tosa', 'combo')),
  size text not null check (size in ('P', 'M', 'G')),
  date date not null,
  time time not null,
  price numeric(10, 2) not null,
  status text not null default 'confirmado'
    check (status in (
      'confirmado', 'chegou', 'em_atendimento', 'pronto',
      'concluído', 'cancelado', 'faltou'
    )),
  origin text not null default 'online'
    check (origin in ('online', 'manual')),
  notes text,
  -- Cancelamento: motivo informado pelo cliente e quando foi cancelado.
  cancel_reason text,
  cancelled_at timestamptz,
  -- Reagendamento: motivo informado pelo cliente ao mudar dia/hora.
  reschedule_reason text,
  created_at timestamptz not null default now(),
  constraint appointments_price_nonnegative check (price >= 0)
);

-- A grade e a trava de capacidade consultam sempre por dia+horário
-- entre os ativos; a conta do cliente consulta pelos próprios.
create index if not exists appointments_date_time_idx
  on public.appointments (date, time)
  where status not in ('cancelado', 'faltou');
create index if not exists appointments_user_id_idx
  on public.appointments (user_id);

-- Notificações para o dono: cada agendamento novo, cancelamento
-- feito pelo cliente e reagendamento gera uma (type distingue:
-- 'novo_agendamento', 'cancelamento', 'reagendamento').
-- É a tabela que acende o sino no painel. Também serve de gatilho
-- para automatizar o aviso fora do painel depois (webhook ou Edge
-- Function chamando a API do WhatsApp ou mandando e-mail).
-- Quem cria a notificação é um trigger no banco, não o site:
-- não existe policy de insert para visitante nem cliente, então
-- ninguém forja notificação nem lê a dos outros.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  type text not null default 'novo_agendamento',
  appointment_id uuid references public.appointments (id) on delete cascade,
  tutor_name text not null,
  pet_name text not null,
  service text not null,
  date date not null,
  time time not null,
  price numeric(10, 2) not null,
  -- Motivo, quando a notificação é de cancelamento ou reagendamento.
  reason text,
  -- Reagendamento: de qual data/hora saiu e para qual foi. Nas
  -- outras notificações ficam nulos.
  old_date date,
  old_time time,
  new_date date,
  new_time time,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

-- Configurações da loja, chave/valor. O painel grava a chave
-- 'schedule' com dias de funcionamento, abertura, fechamento e
-- intervalo entre horários — e também capacity (agendamentos
-- ativos por horário, 1 a 5), reminderEnabled +
-- reminderHoursBefore (lembrete ao cliente) e blockedDates
-- (dias fechados pontuais, [{date, reason}] — ficam aqui dentro
-- de propósito: lista curta, editada junto com o resto das
-- configurações, sem tabela própria).
create table if not exists public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Padrão de partida: segunda a sábado (days no formato do
-- JavaScript: 0 = domingo ... 6 = sábado), 09:00 às 17:00, de
-- hora em hora. Tudo isso o dono muda no painel depois.
insert into public.settings (key, value)
values (
  'schedule',
  ('{"openTime":"09:00","closeTime":"17:00","intervalMin":60,"days":[1,2,3,4,5,6],'
  || '"capacity":1,"reminderEnabled":true,"reminderHoursBefore":24,"blockedDates":[]}')::jsonb
)
on conflict (key) do nothing;

-- Configurações novas entram no JSON existente sem sobrescrever o
-- que o dono já ajustou: os padrões ficam à esquerda do ||, o valor
-- atual vence.
update public.settings
set value = '{"capacity":1,"reminderEnabled":true,"reminderHoursBefore":24,"blockedDates":[]}'::jsonb
  || value
where key = 'schedule';

-- Pets cadastrados: o cliente guarda nome, raça, porte e
-- observações de cada pet para não redigitar a cada agendamento.
create table if not exists public.pets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  breed text,
  size text check (size is null or size in ('P', 'M', 'G')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists pets_user_id_idx on public.pets (user_id);

-- Lembretes ao cliente: um registro por disparo programado.
-- status 'pendente' -> 'enviado' (webhook ou envio manual pelo
-- painel) ou 'cancelado' (agendamento saiu de confirmado —
-- chegou/concluído/cancelado/faltou — ou lembrete desativado).
-- Quem cria, recalcula e cancela é o trigger
-- sync_appointment_reminder, rodando como sistema: por isso não
-- existe policy de insert para o site — cliente não cria lembrete
-- na mão nem lê os dos outros. Só o admin lê e atualiza (painel e
-- processDueReminders); a Edge Function de envio usa a service
-- role e passa por cima da RLS, como deve ser.
create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null
    references public.appointments (id) on delete cascade,
  send_at timestamptz not null,
  sent_at timestamptz,
  status text not null default 'pendente'
    check (status in ('pendente', 'enviado', 'cancelado')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- No máximo um lembrete pendente por agendamento. Os já enviados e
-- cancelados ficam como histórico.
create unique index if not exists reminders_one_pending_per_appointment
  on public.reminders (appointment_id)
  where status = 'pendente';

create index if not exists reminders_due_idx
  on public.reminders (send_at)
  where status = 'pendente';

-- Observações internas do dono sobre cada cliente (adminNotes no
-- site). Tabela separada de propósito: profiles é lido pelo
-- próprio cliente, então nota do dono nunca pode morar lá.
-- Aqui só o admin lê e escreve (RLS abaixo); cliente e visitante
-- não têm policy nenhuma nesta tabela.
create table if not exists public.admin_client_notes (
  user_id uuid primary key
    references public.profiles (id) on delete cascade,
  notes text not null default '',
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------
-- Migrações para quem já rodou uma versão anterior deste schema.
-- Em instalação nova tudo isso já existe e as linhas não fazem
-- nada; em banco antigo, adicionam o que falta sem apagar dado.
-- ---------------------------------------------------------------

-- Endereço do perfil (página "Meu perfil" do cliente), e-mail e
-- status de gestão de usuários (painel > Usuários).
alter table public.profiles add column if not exists cep text;
alter table public.profiles add column if not exists street text;
alter table public.profiles add column if not exists number text;
alter table public.profiles add column if not exists complement text;
alter table public.profiles add column if not exists neighborhood text;
alter table public.profiles add column if not exists city text;
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists status text
  not null default 'ativo'
  check (status in ('ativo', 'bloqueado', 'excluido'));
-- Registro de aceite dos termos (ver guard_profile). Sem default
-- e sem backfill de propósito: perfil que já existia fica null,
-- porque não há prova de quando ele aceitou.
alter table public.profiles add column if not exists terms_accepted_at timestamptz;
alter table public.profiles add column if not exists terms_version text;

-- Preenche o e-mail dos perfis que já existiam a partir do Auth.
update public.profiles p
set email = u.email
from auth.users u
where u.id = p.id and (p.email is null or p.email = '');

-- Atenção, sendo honesto: o status 'bloqueado'/'excluido' impede o uso
-- pelo site (o login é recusado e a sessão deixa de valer), mas a conta
-- continua existindo no Supabase Auth. Para barrar a autenticação em si,
-- bane o usuário também no painel do Supabase (Authentication > Users >
-- Ban user) ou via API com a service role. Nunca apague o usuário do
-- Auth para "excluir": isso apagaria o perfil em cascata. A exclusão
-- do painel é lógica de propósito, para os dados ficarem guardados.

-- Cancelamento com motivo, reagendamento com motivo e os campos
-- de motivo/horários na notificação.
alter table public.appointments add column if not exists cancel_reason text;
alter table public.appointments add column if not exists cancelled_at timestamptz;
alter table public.appointments add column if not exists reschedule_reason text;

-- Origem do agendamento: registro antigo nasce 'online' pelo
-- default, que é de onde ele veio mesmo (antes só existia o site).
alter table public.appointments add column if not exists origin text
  not null default 'online'
  check (origin in ('online', 'manual'));
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'appointments_origin_check'
      and conrelid = 'public.appointments'::regclass
  ) then
    alter table public.appointments
      add constraint appointments_origin_check
      check (origin in ('online', 'manual'));
  end if;
end
$$;

-- Status operacionais novos (chegou, em_atendimento, pronto,
-- faltou): a constraint antiga só aceitava confirmado/concluído/
-- cancelado. Derruba e recria com a lista completa — em
-- instalação nova ela já nasce completa e isto só a recria igual.
do $$
declare
  constraint_row record;
begin
  for constraint_row in
    select conname
    from pg_constraint
    where conrelid = 'public.appointments'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%status%'
  loop
    execute format(
      'alter table public.appointments drop constraint %I',
      constraint_row.conname
    );
  end loop;
end
$$;
alter table public.appointments
  add constraint appointments_status_check
  check (status in (
    'confirmado', 'chegou', 'em_atendimento', 'pronto',
    'concluído', 'cancelado', 'faltou'
  ));

-- Índice de ocupação com o predicado novo: faltou também libera
-- vaga, igual ao cancelado.
drop index if exists public.appointments_date_time_idx;
create index appointments_date_time_idx
  on public.appointments (date, time)
  where status not in ('cancelado', 'faltou');
alter table public.notifications add column if not exists reason text;
alter table public.notifications add column if not exists old_date date;
alter table public.notifications add column if not exists old_time time;
alter table public.notifications add column if not exists new_date date;
alter table public.notifications add column if not exists new_time time;

-- Preço nunca negativo, também em banco antigo. O do block só
-- adiciona a constraint se ela ainda não existir (em instalação
-- nova ela já nasce no create table, com esse mesmo nome).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'appointments_price_nonnegative'
      and conrelid = 'public.appointments'::regclass
  ) then
    alter table public.appointments
      add constraint appointments_price_nonnegative check (price >= 0);
  end if;
end
$$;

-- Preço de tabela sempre maior que zero: serviço de graça por
-- campo zerado é prejuízo silencioso. A constraint antiga aceitava
-- zero (price >= 0); derruba qualquer check de preço da
-- price_table e recria com price > 0 — em instalação nova ela já
-- nasce assim e isto só a recria igual, sem apagar dado. Se um
-- banco antigo tiver preço zerado gravado, a criação falha de
-- propósito: corrija o preço no painel e rode o arquivo de novo.
do $$
declare
  constraint_row record;
begin
  for constraint_row in
    select conname
    from pg_constraint
    where conrelid = 'public.price_table'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%price%'
  loop
    execute format(
      'alter table public.price_table drop constraint %I',
      constraint_row.conname
    );
  end loop;
end
$$;
alter table public.price_table
  add constraint price_table_price_positive check (price > 0);

-- Migração da capacidade: o índice único antigo (um agendamento
-- ativo por horário) sai de cena. Quem passa a barrar acima do
-- limite é o trigger validate_appointment, contando os ativos no
-- date+time contra a capacity de settings (1 a 5).
drop index if exists public.appointments_one_active_per_slot;

-- ---------------------------------------------------------------
-- Funções de apoio
-- ---------------------------------------------------------------

-- O usuário logado é o dono? Definida antes das policies e dos
-- triggers que a usam. security definer para enxergar profiles
-- sem esbarrar na RLS da própria tabela.
create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- Leitura das configurações de agendamento dentro do banco.
create or replace function public.schedule_settings()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select value from public.settings where key = 'schedule'),
    '{}'::jsonb
  );
$$;

create or replace function public.slot_capacity()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select least(5, greatest(1,
    round(coalesce((public.schedule_settings() ->> 'capacity')::numeric, 1))::integer
  ));
$$;

-- Quantos agendamentos ocupam vaga em cada horário do dia
-- (cancelado e faltou não contam), sem expor
-- dado de cliente nenhum. A grade usa para mostrar vagas restantes.
create or replace function public.get_slot_counts(p_date date)
returns table (slot_time time, active_count bigint)
language sql
security definer
set search_path = public
as $$
  select time, count(*)
  from public.appointments
  where date = p_date and status not in ('cancelado', 'faltou')
  group by time;
$$;

-- Horários que atingiram a capacidade (lotados) no dia. Com
-- capacidade 1, é todo horário ocupado, como era antes.
create or replace function public.get_busy_slots(p_date date)
returns table (slot_time time)
language sql
security definer
set search_path = public
as $$
  select time
  from public.appointments
  where date = p_date and status not in ('cancelado', 'faltou')
  group by time
  having count(*) >= public.slot_capacity();
$$;

-- ---------------------------------------------------------------
-- Segurança (RLS): cliente vê e mexe só nos próprios dados;
-- admin vê e altera tudo; preços e horários são leitura pública
-- e só o admin edita; notificação e lembrete só o admin lê.
-- Toda policy é derrubada e recriada, para o arquivo poder rodar
-- de novo por cima de si mesmo.
--
-- RLS sozinha não basta: ela diz QUAIS linhas cada um alcança,
-- mas não valida o conteúdo. Quem valida preço, dia, horário e
-- as transições permitidas são os triggers da próxima seção.
-- ---------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.price_table enable row level security;
alter table public.appointments enable row level security;
alter table public.notifications enable row level security;
alter table public.settings enable row level security;
alter table public.pets enable row level security;
alter table public.reminders enable row level security;
alter table public.admin_client_notes enable row level security;

-- profiles: o admin lê todos os perfis (tela de usuários do
-- painel) e atualiza qualquer um (editar dados, bloquear,
-- excluir logicamente, restaurar). O cliente cria e edita o
-- próprio — mas role, status e e-mail ele não muda, quem barra
-- é o trigger guard_profile.
drop policy if exists "perfil próprio ou admin" on public.profiles;
create policy "perfil próprio ou admin" on public.profiles
  for select using (id = auth.uid() or public.is_admin());
drop policy if exists "cria o próprio perfil" on public.profiles;
create policy "cria o próprio perfil" on public.profiles
  for insert with check (id = auth.uid());
drop policy if exists "edita o próprio perfil ou admin edita qualquer um" on public.profiles;
create policy "edita o próprio perfil ou admin edita qualquer um" on public.profiles
  for update using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- price_table
drop policy if exists "preços são públicos" on public.price_table;
create policy "preços são públicos" on public.price_table
  for select using (true);
drop policy if exists "só admin edita preços" on public.price_table;
create policy "só admin edita preços" on public.price_table
  for all using (public.is_admin()) with check (public.is_admin());

-- appointments: qualquer pessoa pode agendar (mesmo sem conta);
-- com conta, o agendamento fica amarrado ao usuário. O admin pode
-- criar e alterar para qualquer um (agendamento manual no painel).
-- O que o cliente pode mudar num agendamento que já existe —
-- só cancelar ou reagendar, sem tocar nos outros campos — quem
-- barra é o trigger validate_appointment.
drop policy if exists "qualquer pessoa agenda" on public.appointments;
create policy "qualquer pessoa agenda" on public.appointments
  for insert with check (
    user_id is null or user_id = auth.uid() or public.is_admin()
  );
drop policy if exists "cliente vê os próprios, admin vê tudo" on public.appointments;
create policy "cliente vê os próprios, admin vê tudo" on public.appointments
  for select using (user_id = auth.uid() or public.is_admin());
drop policy if exists "cliente cancela os próprios, admin altera tudo" on public.appointments;
create policy "cliente cancela os próprios, admin altera tudo"
  on public.appointments
  for update using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

-- notifications: só o admin lê e marca como lida. Sem policy de
-- insert nem delete de propósito: quem cria é o trigger
-- notify_appointment_change (sistema), e notificação não se
-- apaga pelo site. A policy antiga, que deixava o site inserir
-- notificação direto, é derrubada aqui e não volta.
drop policy if exists "site cria notificação" on public.notifications;
drop policy if exists "só admin lê notificações" on public.notifications;
create policy "só admin lê notificações" on public.notifications
  for select using (public.is_admin());
drop policy if exists "só admin marca como lida" on public.notifications;
create policy "só admin marca como lida" on public.notifications
  for update using (public.is_admin()) with check (public.is_admin());

-- settings: qualquer visitante lê os horários (a grade de
-- agendamento precisa deles); só o administrador altera.
drop policy if exists "settings leitura publica" on public.settings;
create policy "settings leitura publica" on public.settings
  for select using (true);
drop policy if exists "settings escrita admin" on public.settings;
create policy "settings escrita admin" on public.settings
  for all using (public.is_admin()) with check (public.is_admin());

-- pets: cliente dono dos próprios; admin vê e mexe em todos
-- (ajudar quem não consegue editar sozinho pelo painel).
drop policy if exists "cliente vê os próprios pets, admin vê todos" on public.pets;
create policy "cliente vê os próprios pets, admin vê todos" on public.pets
  for select using (user_id = auth.uid() or public.is_admin());
drop policy if exists "cliente cadastra os próprios pets, admin cadastra qualquer um" on public.pets;
create policy "cliente cadastra os próprios pets, admin cadastra qualquer um" on public.pets
  for insert with check (user_id = auth.uid() or public.is_admin());
drop policy if exists "cliente edita os próprios pets, admin edita qualquer um" on public.pets;
create policy "cliente edita os próprios pets, admin edita qualquer um" on public.pets
  for update using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
drop policy if exists "cliente exclui os próprios pets, admin exclui qualquer um" on public.pets;
create policy "cliente exclui os próprios pets, admin exclui qualquer um" on public.pets
  for delete using (user_id = auth.uid() or public.is_admin());

-- reminders: só o admin lê e atualiza. Sem policy de insert nem
-- delete de propósito: insert é do trigger (sistema) e lembrete
-- não se apaga, muda de status.
drop policy if exists "só admin lê lembretes" on public.reminders;
create policy "só admin lê lembretes" on public.reminders
  for select using (public.is_admin());
drop policy if exists "só admin atualiza lembretes" on public.reminders;
create policy "só admin atualiza lembretes" on public.reminders
  for update using (public.is_admin()) with check (public.is_admin());

-- admin_client_notes: observação interna do dono sobre o cliente.
-- Só admin lê, cria, edita e apaga; o cliente nem enxerga a
-- tabela (sem policy para ele, a RLS nega tudo).
drop policy if exists "só admin lê notas de clientes" on public.admin_client_notes;
create policy "só admin lê notas de clientes" on public.admin_client_notes
  for select using (public.is_admin());
drop policy if exists "só admin cria notas de clientes" on public.admin_client_notes;
create policy "só admin cria notas de clientes" on public.admin_client_notes
  for insert with check (public.is_admin());
drop policy if exists "só admin edita notas de clientes" on public.admin_client_notes;
create policy "só admin edita notas de clientes" on public.admin_client_notes
  for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "só admin apaga notas de clientes" on public.admin_client_notes;
create policy "só admin apaga notas de clientes" on public.admin_client_notes
  for delete using (public.is_admin());

-- ---------------------------------------------------------------
-- Triggers de validação e automação
--
-- Quem é "sistema" aqui: auth.role() nulo é o SQL Editor (sem
-- login) e 'service_role' é a chave de serviço (Edge Function).
-- Visitante sem conta também tem auth.uid() nulo, mas o
-- auth.role() dele é 'anon' — é assim que o banco separa
-- visitante de sistema. Cliente logado é 'authenticated'.
-- Admin e sistema passam sem as travas de conteúdo (é pelo SQL
-- Editor que o dono é promovido a admin, no fim do arquivo);
-- visitante e cliente comum, não.
-- ---------------------------------------------------------------

-- Perfil: cliente comum não muda role, status nem e-mail — nem
-- no cadastro, nem editando o próprio perfil. Sem isso, bastava
-- um update esperto pelo console do navegador para virar admin
-- ou se desbloquear sozinho. Nome, telefone e endereço continuam
-- editáveis normalmente. É aqui também que nasce o registro de
-- aceite dos termos: no INSERT o servidor carimba data/hora e a
-- versão vigente ('2027-01-01', a data da última atualização da
-- página de termos — ao publicar termos novos, atualize a versão
-- aqui), ignorando o que o cliente mandar; no UPDATE o registro
-- é imutável e volta ao valor que já estava, inclusive null de
-- conta antiga.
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

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard
  before insert or update on public.profiles
  for each row execute function public.guard_profile();

-- Agendamento: validação de conteúdo + trava de vaga, num trigger
-- só, rodando antes de gravar.
--
-- Para visitante e cliente comum:
--   * agendamento novo entra 'confirmado' e com origin 'online'
--     (forçado aqui: ninguém se passa por encaixe manual), sem motivo de
--     cancelamento/reagendamento, com o preço exato da tabela
--     para aquele serviço+porte (nada de agendar combo por R$ 1
--     mexendo no pedido), em dia de funcionamento, dentro do
--     horário da loja, num horário da grade (alinhado ao
--     intervalo a partir da abertura) e que ainda não passou
--     (hora da loja, America/Sao_Paulo);
--   * agendamento que já existe só muda de dois jeitos: cancelar
--     (confirmado -> cancelado, com motivo obrigatório, mexendo
--     só em status/motivo/data do cancelamento) ou reagendar
--     (confirmado -> confirmado, mexendo só em data/hora/motivo,
--     com o novo horário validado igual ao agendamento novo).
--     Preço, pet, tutor, telefone, serviço, porte, e-mail, dono,
--     origem e observações não mudam pela mão do cliente, e
--     agendamento que saiu de confirmado (chegou, em atendimento,
--     pronto, concluído, cancelado, faltou) não é mais alterável
--     por ele — status operacional é só do admin.
--
-- Para o admin: status inicial livre (encaixe pode nascer
-- chegou/em_atendimento, lançamento retroativo concluído/faltou)
-- e transições operacionais com as mesmas regras do db.js
-- (ADMIN_TRANSITIONS): avançar pode pular etapa, voltar pela
-- cadeia é correção, cancelar pode de qualquer ativo/concluído;
-- pet que já chegou não vira faltou e cancelado/faltou não pulam
-- direto para a operação nem para concluído (reativar passa por
-- confirmado). Sistema (SQL Editor/service role) fica fora da
-- trava de transição para o dono conseguir corrigir dado na mão.
--
-- Para todo mundo, inclusive admin e sistema: data bloqueada não
-- agenda e horário não passa da capacidade — mas só quando o
-- agendamento está entrando ocupando vaga ou mudando de horário
-- (ou voltando de cancelado/faltou). Avançar status operacional,
-- concluir ou editar um agendamento que já estava num dia depois
-- bloqueado continua permitido. O advisory lock
-- por horário serializa duas pessoas agendando o último lugar ao
-- mesmo tempo — sem ele, as duas contagens enxergariam a vaga
-- livre.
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

-- O trigger antigo, só de vaga, sai de cena: a trava de vaga
-- mora agora dentro do validate_appointment.
drop trigger if exists appointments_check_slot on public.appointments;
drop function if exists public.check_appointment_slot();
drop trigger if exists appointments_validate on public.appointments;
create trigger appointments_validate
  before insert or update on public.appointments
  for each row execute function public.validate_appointment();

-- Notificação ao dono, gerada pelo banco depois que o
-- agendamento grava: agendamento novo confirmado pelo site
-- (origin online, não-admin) avisa; cancelamento e
-- reagendamento feitos pelo cliente avisam, com motivo e horário
-- antigo -> novo. O dono criando encaixe manual, mudando status
-- operacional (chegou/em_atendimento/pronto/concluído/faltou),
-- cancelando ou reagendando pelo painel não gera aviso para si
-- mesmo, e o sistema (SQL Editor/service role) também não.
-- Como o trigger
-- roda como sistema, o site não precisa — nem consegue — inserir
-- notificação direto.
create or replace function public.notify_appointment_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  privileged boolean := auth.role() is null
    or auth.role() = 'service_role'
    or public.is_admin();
begin
  if tg_op = 'INSERT' then
    if new.status = 'confirmado' and new.origin = 'online' and not privileged then
      insert into public.notifications (
        type, appointment_id, tutor_name, pet_name, service,
        date, time, price
      ) values (
        'novo_agendamento', new.id, new.tutor_name, new.pet_name,
        new.service, new.date, new.time, new.price
      );
    end if;
    return new;
  end if;

  if privileged then
    return new;
  end if;

  if old.status = 'confirmado' and new.status = 'cancelado' then
    insert into public.notifications (
      type, appointment_id, tutor_name, pet_name, service,
      date, time, price, reason
    ) values (
      'cancelamento', new.id, new.tutor_name, new.pet_name,
      new.service, new.date, new.time, new.price, new.cancel_reason
    );
  elsif old.status = 'confirmado' and new.status = 'confirmado'
     and (new.date <> old.date or new.time <> old.time) then
    insert into public.notifications (
      type, appointment_id, tutor_name, pet_name, service,
      date, time, price, reason, old_date, old_time, new_date, new_time
    ) values (
      'reagendamento', new.id, new.tutor_name, new.pet_name,
      new.service, new.date, new.time, new.price, new.reschedule_reason,
      old.date, old.time, new.date, new.time
    );
  end if;

  return new;
end;
$$;

drop trigger if exists appointments_notify_owner on public.appointments;
create trigger appointments_notify_owner
  after insert or update on public.appointments
  for each row execute function public.notify_appointment_change();

-- Lembrete sempre coerente com o agendamento, sem o site precisar
-- lembrar: criou confirmado com lembrete ligado, nasce pendente
-- para (horário - reminderHoursBefore) exatamente, mesmo se esse
-- momento já passou (agendou em cima da hora: fica vencido e o
-- disparo pega no próximo ciclo, sem fingir que era "agora");
-- reagendou, recalcula (e cria novo se o
-- anterior já tinha sido enviado); saiu de confirmado (chegou,
-- em atendimento, pronto, concluído, cancelado, faltou) ou o
-- dono desligou o lembrete, cancela o pendente. O horário do
-- agendamento é hora local da loja (America/Sao_Paulo).
create or replace function public.sync_appointment_reminder()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  settings jsonb := public.schedule_settings();
  reminder_enabled boolean :=
    coalesce((settings ->> 'reminderEnabled')::boolean, true);
  hours_before numeric :=
    coalesce((settings ->> 'reminderHoursBefore')::numeric, 24);
  send_at timestamptz;
  schedule_changed boolean;
begin
  if new.status <> 'confirmado' or not reminder_enabled then
    update public.reminders
    set status = 'cancelado', updated_at = now()
    where appointment_id = new.id and status = 'pendente';
    return new;
  end if;

  send_at :=
    ((new.date + new.time) at time zone 'America/Sao_Paulo')
      - make_interval(secs => (hours_before * 3600)::double precision);

  schedule_changed := tg_op = 'INSERT'
    or old.date <> new.date
    or old.time <> new.time
    or old.status <> new.status;

  if exists (
    select 1 from public.reminders
    where appointment_id = new.id and status = 'pendente'
  ) then
    update public.reminders
    set send_at = sync_appointment_reminder.send_at, updated_at = now()
    where appointment_id = new.id and status = 'pendente';
  elsif schedule_changed or not exists (
    select 1 from public.reminders
    where appointment_id = new.id and status = 'enviado'
  ) then
    insert into public.reminders (appointment_id, send_at, status)
    values (new.id, send_at, 'pendente')
    on conflict (appointment_id) where status = 'pendente'
    do update set send_at = excluded.send_at, updated_at = now();
  end if;

  return new;
end;
$$;

drop trigger if exists appointments_sync_reminder on public.appointments;
create trigger appointments_sync_reminder
  after insert or update of date, time, status on public.appointments
  for each row execute function public.sync_appointment_reminder();

-- ---------------------------------------------------------------
-- Promover o dono a administrador
--
-- Depois que o dono criar a conta pelo próprio site (ela nasce
-- como 'cliente', e pelo site ninguém se promove — o trigger
-- guard_profile barra), rode este comando aqui no SQL Editor,
-- trocando o e-mail pelo dele. Funciona porque o SQL Editor roda
-- sem login (auth.role() nulo) e passa sem as travas:
--
-- update public.profiles set role = 'admin'
-- where id = (select id from auth.users where email = 'dono@email.com');
--
-- Para conferir: select name, email, role from public.profiles;
-- ---------------------------------------------------------------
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
