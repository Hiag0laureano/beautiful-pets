# Lembrete automático com o site fechado — esqueleto para ativar no Supabase

> **Estado: esqueleto, nada disto está ativo.** Este arquivo é o roteiro
> para quando o sistema sair do modo demonstração e conectar no Supabase
> de verdade. Enquanto isso, o lembrete só sai quando alguma página do
> sistema está aberta e chama `BPDB.processDueReminders()` (o painel),
> ou por envio manual do dono. Site fechado = ninguém dispara — é uma
> limitação real de site estático, não um detalhe escondido.

## Por que precisa disto

O lembrete é criado junto com o agendamento (tabela `reminders`,
`status = 'pendente'`, `send_at` = horário menos a antecedência
configurada). Alguém precisa acordar na hora certa, olhar os vencidos,
mandar a mensagem pelo webhook e marcar `enviado`. No navegador isso só
acontece com a página aberta. O backend agendado resolve: uma Edge
Function do Supabase faz o envio e o `pg_cron` chama ela de tempos em
tempos, independente de qualquer navegador.

## Peças

1. **Tabela `reminders`** — já criada pelo `schema.sql`, com trigger que
   cria/recalcula/cancela o lembrete conforme o agendamento muda.
2. **Edge Function `send-reminders`** — busca lembretes vencidos
   pendentes de agendamentos confirmados, envia pelo mesmo webhook de
   `assets/js/config.js` (mensagem ao cliente, `type: 'lembrete'`) e
   marca `status = 'enviado'`, `sent_at = now()`. Sem webhook
   configurado ou com falha de envio, **não marca** — fica pendente.
3. **`pg_cron` + `pg_net`** — agenda a chamada da função a cada 5 ou 15
   minutos.

## Segredos (nunca no site)

Configurar nos secrets da Edge Function (Supabase > Edge Functions >
Secrets), **nunca** em `config.js` nem no repositório:

- `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` — a service role passa
  por cima da RLS para ler/atualizar `reminders`; é exatamente por isso
  que ela só pode viver no servidor.
- `OWNER_WEBHOOK_URL` — o mesmo webhook do serviço de mensagens da loja.

## Esqueleto da Edge Function

Criar com `supabase functions new send-reminders` e adaptar. O código
abaixo é ponto de partida comentado, não foi deployado nem testado
contra um projeto real:

```ts
// supabase/functions/send-reminders/index.ts
import { createClient } from 'jsr:@supabase/supabase-js@2';

const SERVICES: Record<string, string> = {
  banho: 'Banho',
  tosa: 'Tosa',
  combo: 'Banho + Tosa',
};

function webhookPhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length === 10 || digits.length === 11 ? '55' + digits : digits;
}

Deno.serve(async () => {
  const webhookUrl = Deno.env.get('OWNER_WEBHOOK_URL');
  if (!webhookUrl) {
    // Sem webhook, não marca nada como enviado.
    return Response.json({ sent: 0, reason: 'webhook_nao_configurado' });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  // Respeita o liga/desliga das configurações da loja.
  const { data: settingsRow } = await supabase
    .from('settings')
    .select('value')
    .eq('key', 'schedule')
    .maybeSingle();
  if (settingsRow?.value?.reminderEnabled === false) {
    return Response.json({ sent: 0, reason: 'lembretes_desativados' });
  }

  const { data: due, error } = await supabase
    .from('reminders')
    .select('*, appointments(*)')
    .eq('status', 'pendente')
    .lte('send_at', new Date().toISOString())
    .order('send_at', { ascending: true })
    .limit(50);
  if (error) return Response.json({ error: error.message }, { status: 500 });

  let sent = 0;
  let failed = 0;
  for (const reminder of due ?? []) {
    const appointment = reminder.appointments;
    if (!appointment || appointment.status !== 'confirmado') continue;

    const dateBr = appointment.date.split('-').reverse().join('/');
    const time = String(appointment.time).slice(0, 5);
    const message =
      `Olá, ${appointment.tutor_name}! Lembrete da Beautiful Pets: ` +
      `${appointment.pet_name} tem ${SERVICES[appointment.service] ?? appointment.service} ` +
      `agendado para ${dateBr} às ${time}. Te esperamos!`;

    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: webhookPhone(appointment.phone),
          message,
          type: 'lembrete',
          reminder: { id: reminder.id, sendAt: reminder.send_at },
          appointment: {
            id: appointment.id,
            tutorName: appointment.tutor_name,
            petName: appointment.pet_name,
            phone: appointment.phone,
            service: appointment.service,
            size: appointment.size,
            date: appointment.date,
            time,
          },
        }),
      });
      if (!response.ok) throw new Error(`webhook ${response.status}`);

      // Só marca depois do envio confirmado. O eq('status','pendente')
      // evita marcar por cima de um cancelamento que chegou no meio.
      const { error: updateError } = await supabase
        .from('reminders')
        .update({ status: 'enviado', sent_at: new Date().toISOString() })
        .eq('id', reminder.id)
        .eq('status', 'pendente');
      if (updateError) throw updateError;
      sent += 1;
    } catch {
      failed += 1; // continua pendente; a próxima rodada tenta de novo
    }
  }

  return Response.json({ sent, failed, total: due?.length ?? 0 });
});
```

Detalhe honesto de concorrência: se duas execuções rodarem ao mesmo
tempo (cron + chamada manual, por exemplo), o mesmo lembrete pode sair
duas vezes, porque a marcação acontece depois do envio. Com o cron a
cada 5–15 minutos e envio rápido, o risco é pequeno; se um dia importar,
o passo seguinte é "reservar" o lembrete antes de enviar (um status
intermediário ou `update ... where status = 'pendente' returning` como
trava) aceitando o risco inverso de marcar sem enviar.

## Agendamento com pg_cron

Depois do deploy da função (`supabase functions deploy send-reminders`),
no SQL Editor do Supabase (trocando `<PROJECT_REF>` e usando a anon key
ou um segredo próprio no header, conforme a configuração de JWT da
função):

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'send-reminders',
  '*/10 * * * *', -- a cada 10 minutos
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <ANON_OU_SEGREDO_DA_FUNCAO>'
    ),
    body := '{}'::jsonb
  );
  $$
);
```

Para pausar: `select cron.unschedule('send-reminders');`

## Checklist de ativação (quando conectar o Supabase)

1. Rodar o `schema.sql` atualizado (cria `reminders`, `pets`, triggers).
2. Criar a conta do dono, promover a `admin` e conferir no painel que
   os lembretes pendentes aparecem.
3. Configurar o webhook do serviço de mensagens em `config.js` e testar
   um lembrete vencido pelo painel (`processDueReminders`).
4. Deploy da Edge Function com os secrets acima.
5. Agendar o `pg_cron` e confirmar nos logs da função que ela roda com
   o site fechado e marca `enviado` uma única vez.
