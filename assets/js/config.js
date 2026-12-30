// Configuração do banco de dados.
//
// Para ligar o sistema no Supabase de verdade, preencha os dois campos
// abaixo com os dados do projeto (Supabase > Settings > API) e rode o
// arquivo supabase/schema.sql no SQL Editor. A anon key é pública por
// natureza: quem protege os dados são as policies de RLS do schema.
//
// Com os campos vazios, o site roda em modo demonstração: tudo fica
// salvo no localStorage do navegador, com dados fictícios de exemplo
// para o painel do administrador já abrir com números.
window.BP_CONFIG = {
  SUPABASE_URL: 'https://xhtpbgechmrcbkcnjmqh.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_cKrBLMcmTmiIwafaWmausA_-kNVtV-y',

  // Webhook do serviço de mensagens conectado ao número da loja
  // (Z-API, Evolution API, n8n, Make...). É por ele que saem:
  // - o aviso automático ao dono a cada agendamento novo, cancelamento
  //   e reagendamento (phone = OWNER_WHATSAPP abaixo);
  // - o lembrete ao cliente antes do horário (phone = telefone do
  //   cliente, só dígitos com o 55 na frente).
  // O sistema faz um POST com { phone, message, type, appointment },
  // onde type é 'novo_agendamento', 'cancelamento', 'reagendamento'
  // ou 'lembrete' — o serviço só precisa entregar a message para o
  // phone indicado. Vazio = aviso ao dono fica só no sino do painel
  // e lembrete fica pendente para envio manual pelo painel.
  OWNER_WEBHOOK_URL: '',
  OWNER_WHATSAPP: '5511982761679',
};
