// Aviso de agendamento novo: e-mail para o dono e confirmação
// para o cliente, com a cara da Beautiful Pets, via Brevo.
//
// Quem chama: trigger no banco (Database Webhook) a cada INSERT
// em public.appointments. Segredos necessários (Edge Functions
// > Secrets, nunca no código):
//   BREVO_API_KEY  - chave de API do Brevo (xkeysib-...)
//   OWNER_EMAIL    - e-mail que recebe o aviso de agendamento
//   SENDER_EMAIL   - remetente verificado no Brevo
//   SENDER_NAME    - opcional, padrão "Beautiful Pets"

const BREVO_API_KEY = Deno.env.get('BREVO_API_KEY') ?? '';
const OWNER_EMAIL = Deno.env.get('OWNER_EMAIL') ?? '';
const SENDER_EMAIL = Deno.env.get('SENDER_EMAIL') ?? '';
const SENDER_NAME = Deno.env.get('SENDER_NAME') ?? 'Beautiful Pets';

const SERVICE_LABEL: Record<string, string> = {
  banho: 'Banho',
  tosa: 'Tosa',
  combo: 'Banho + Tosa',
};
const SIZE_LABEL: Record<string, string> = { P: 'Pequeno', M: 'Médio', G: 'Grande' };

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const weekday = date.toLocaleDateString('pt-BR', { weekday: 'long', timeZone: 'UTC' });
  return `${weekday}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

function formatPrice(value: number): string {
  return Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// Molde visual único dos e-mails da loja: fundo creme, cartão
// branco arredondado, faixa azul-marinho com patinha e nome,
// detalhes em tabela e rodapé com endereço e Instagram.
// Tabelas e estilo inline porque é o que os leitores de e-mail
// (Gmail, Outlook, Apple Mail) renderizam sem quebrar.
function emailShell(title: string, intro: string, rows: [string, string][], footer: string) {
  const rowsHtml = rows
    .map(
      ([label, value]) => `
        <tr>
          <td style="padding:10px 16px;font:800 14px 'Manrope',Arial,sans-serif;color:#17617A;white-space:nowrap;">${esc(label)}</td>
          <td style="padding:10px 16px;font:600 15px 'Manrope',Arial,sans-serif;color:#0A3454;">${esc(value)}</td>
        </tr>`,
    )
    .join('');
  return `<!doctype html>
<html lang="pt-BR">
<head><style>@import url('https://fonts.googleapis.com/css2?family=Chewy&family=Manrope:wght@600;800&display=swap');</style></head>
<body style="margin:0;padding:0;background:#FFFAF2;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFFAF2;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:28px;overflow:hidden;">
        <tr>
          <td align="center" style="background:#0A3454;padding:28px 24px;">
            <img src="https://img.mailinblue.com/13343216/images/content_library/original/6b3527d183b4d9bf85f8a948.png" width="46" height="46" alt="">
            <div style="font:400 34px 'Chewy','Comic Sans MS',cursive;color:#FFFAF2;margin-top:6px;">Beautiful Pets</div>
            <div style="font:800 13px 'Manrope',Arial,sans-serif;color:#FFD166;letter-spacing:2px;text-transform:uppercase;margin-top:4px;">Banho &amp; Tosa</div>
          </td>
        </tr>
        <tr>
          <td style="padding:32px 32px 8px;">
            <h1 style="margin:0;font:400 30px 'Chewy','Comic Sans MS',cursive;color:#0A3454;">${esc(title)}</h1>
            <p style="margin:14px 0 0;font:600 16px/1.55 'Manrope',Arial,sans-serif;color:#33566e;">${intro}</p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 32px 8px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#CDE8F5;border-radius:18px;">
              ${rowsHtml}
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 32px 32px;">
            <p style="margin:0;font:600 15px/1.55 'Manrope',Arial,sans-serif;color:#33566e;">${footer}</p>
          </td>
        </tr>
        <tr>
          <td align="center" style="background:#FFD166;padding:20px 24px;">
            <div style="font:800 14px 'Manrope',Arial,sans-serif;color:#0A3454;">Av. Prof. Xavier de Lima, 643A</div>
            <div style="font:600 13px 'Manrope',Arial,sans-serif;color:#33566e;margin-top:4px;">
              WhatsApp (11) 98276-1679 &middot; Instagram @beau.tifulpetsss
            </div>
          </td>
        </tr>
      </table>
      <p style="font:600 12px 'Manrope',Arial,sans-serif;color:#8aa3b5;margin:18px 0 0;">
        Beautiful Pets &mdash; banho e tosa com amor e qualidade.
      </p>
    </td></tr>
  </table>
</body>
</html>`;
}

async function sendEmail(to: string, subject: string, html: string) {
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: SENDER_NAME, email: SENDER_EMAIL },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    }),
  });
  if (!response.ok) {
    console.error('Brevo recusou o envio para', to, response.status, await response.text());
  }
  return response.ok;
}

Deno.serve(async (req) => {
  try {
    const payload = await req.json();
    const a = payload.record ?? payload;
    if (!a || !a.pet_name) {
      return new Response('sem agendamento', { status: 400 });
    }
    // Agendamento lançado à mão pelo dono não gera aviso para ele mesmo.
    if (a.origin === 'manual') {
      return new Response('manual, sem aviso', { status: 200 });
    }

    const service = SERVICE_LABEL[a.service] ?? a.service;
    const size = SIZE_LABEL[a.size] ?? a.size;
    const when = `${formatDate(a.date)} às ${String(a.time).slice(0, 5)}`;
    const price = formatPrice(a.price);
    const petLine = a.breed ? `${a.pet_name} (${a.breed})` : a.pet_name;

    const sent: string[] = [];

    if (OWNER_EMAIL) {
      const html = emailShell(
        'Novo agendamento!',
        `Caiu um agendamento pelo site, de <strong>${esc(a.tutor_name)}</strong>. Confira os detalhes e, se precisar, chame o cliente no WhatsApp ${esc(a.phone)}.`,
        [
          ['Pet', `${petLine} · porte ${size}`],
          ['Serviço', service],
          ['Quando', when],
          ['Valor', price],
          ['Tutor', a.tutor_name],
          ['WhatsApp', a.phone],
          ...(a.notes ? [['Observação', a.notes] as [string, string]] : []),
        ],
        'O agendamento já está no painel, no sininho de avisos e na agenda do dia.',
      );
      if (await sendEmail(OWNER_EMAIL, `Novo agendamento: ${a.pet_name}, ${when}`, html)) {
        sent.push('dono');
      }
    }

    if (a.email) {
      const firstName = String(a.tutor_name).trim().split(' ')[0];
      const html = emailShell(
        `Agendamento confirmado, ${firstName}!`,
        `O horário do <strong>${esc(a.pet_name)}</strong> está reservado. É só trazer seu pet no horário combinado que a gente cuida do resto.`,
        [
          ['Pet', `${petLine} · porte ${size}`],
          ['Serviço', service],
          ['Quando', when],
          ['Valor', price],
        ],
        'Precisa remarcar ou cancelar? Entre na sua conta no site ou chame a loja no WhatsApp (11) 98276-1679. Se puder, chegue uns minutinhos antes.',
      );
      if (await sendEmail(a.email, `Agendamento confirmado: ${a.pet_name}, ${when}`, html)) {
        sent.push('cliente');
      }
    }

    return new Response(JSON.stringify({ sent }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('notify-booking falhou', error);
    return new Response('erro', { status: 500 });
  }
});
