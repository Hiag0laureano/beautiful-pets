# Beautiful Pets — site e sistema de agendamento

![Beautiful Pets](docs/capa.jpg)

Site de um banho e tosa de bairro, feito sob medida para a loja: o cliente
conhece o trabalho, vê preço por porte e agenda direto pelo site, sem precisar
chamar no WhatsApp para perguntar horário livre. Do outro lado, o dono
acompanha o dia num painel próprio, com agenda, faturamento e aviso de
agendamento novo.

**No ar:** https://beautifulpets.netlify.app

Não tem carrinho nem pagamento online — paga na loja. A ideia desde o começo
foi resolver o problema real de uma loja pequena (agenda no caderno e no
WhatsApp) gastando zero por mês com infraestrutura.

## Um pouco do site

A identidade veio do logo da loja: azul profundo, azul bebê, lilás e o rosa
dos laços, com fonte divertida nos títulos (Chewy) e uma limpa no texto
(Manrope). A home tem uma animação de scroll com um golden que acompanha a
página descendo — foi o pedido que deu o tom do projeto: nada de site
genérico de pet shop.

As fotos da galeria são de clientes reais da loja, tiradas do Instagram dela:

<p>
  <img src="docs/cliente-chanel.webp" width="24%" alt="Chanel depois do banho">
  <img src="docs/cliente-1.webp" width="24%" alt="Cliente da Beautiful Pets">
  <img src="docs/cliente-2.webp" width="24%" alt="Cliente da Beautiful Pets">
  <img src="docs/cliente-3.webp" width="24%" alt="Cliente da Beautiful Pets">
</p>

Na galeria tem comparador de antes/depois arrastável. Sendo honesto: as fotos
de "depois" são as reais; as de "antes" foram geradas a partir da foto real do
mesmo pet, porque a loja não tinha foto de antes guardada. Está avisado na
própria página para ninguém achar que é montagem escondida.

## O que dá para fazer

### Cliente

- Ver serviços e preços (banho, tosa e combo, por porte P/M/G) — os valores
  vêm do banco, então quando o dono muda o preço no painel o site inteiro
  acompanha.
- Agendar em 4 passos: serviço, porte, dia/horário livre e dados do pet.
  O preço final aparece antes de confirmar.
- Agendar **sem criar conta**. Muita gente só quer marcar um banho e pronto;
  obrigar cadastro espanta cliente. Quem agenda como visitante recebe um
  código do agendamento.
- Criar conta depois e recuperar o agendamento feito como visitante (mais
  sobre isso nas decisões abaixo).
- Entrar com e-mail e senha ou com Google, cadastrar vários pets, ver os
  próximos agendamentos, reagendar e cancelar (até 3 horas antes; depois
  disso, só falando com a loja).
- Receber e-mail de confirmação quando informa o e-mail no agendamento.

### Dono da loja (painel admin)

- Painel do dia: quem vem hoje, em que etapa está (confirmado, chegou, em
  atendimento, pronto para buscar, concluído, faltou, cancelado).
- Faturamento do dia/mês/ano contando só atendimento concluído, com relatório
  e exportação em CSV.
- Agendamento manual (encaixe de quem ligou ou apareceu na loja), sem travar
  nas regras do agendamento online.
- Tabela de preços editável, horários de funcionamento, capacidade por
  horário, datas bloqueadas (feriado, folga).
- Lista de clientes com ficha, pets, histórico e anotação interna do dono.
- Sino de notificações no painel e e-mail automático a cada agendamento novo.
- Lembrete para o cliente com um clique: abre o WhatsApp já com a mensagem
  pronta, é só enviar.

## Stack — e por que essas escolhas

| Parte | Escolha | Motivo |
|---|---|---|
| Front-end | HTML, CSS e JavaScript puros | Site pequeno, sem necessidade de framework. Carrega rápido no celular do cliente e qualquer pessoa consegue dar manutenção depois. |
| Estilo | Tailwind CSS (compilado e commitado) | Velocidade para montar as telas sem escrever CSS do zero toda vez. O CSS final vai no repositório, então publicar não depende de build. |
| Animação | GSAP + sequência de frames na home | A animação do golden é uma sequência de imagens trocada conforme o scroll, com versão menor para celular. |
| Banco e login | Supabase (Postgres + Auth) | Banco de verdade, login com e-mail/Google e regras de segurança no próprio banco (RLS), no plano gratuito. |
| E-mails | Brevo + Edge Function no Supabase | Confirmação para o cliente e aviso para o dono, também no plano gratuito. |
| Hospedagem | Netlify (plano gratuito) | Site estático, deploy simples, custo zero. |

O requisito que mandou em tudo: **custo zero**. É um projeto para um negócio
pequeno que está começando a se organizar, então cada serviço foi escolhido
pensando no plano gratuito — e no que acontece se um dia passar do limite.

## Como o projeto está organizado

```
.
├── index.html                  # home (animação de scroll)
├── 404.html
├── pages/
│   ├── servicos.html           # serviços e preços
│   ├── ritual.html             # etapas do atendimento
│   ├── galeria.html            # antes/depois e fotos reais
│   ├── visite.html             # endereço, contato e dúvidas
│   ├── agendar.html            # fluxo de agendamento
│   ├── login.html              # entrar / criar conta
│   ├── conta.html              # perfil do cliente
│   ├── privacidade.html        # página de privacidade (LGPD)
│   ├── admin.html              # painel: visão geral e relatórios
│   ├── admin-agendamentos.html
│   ├── admin-precos.html
│   ├── admin-usuarios.html
│   └── admin-configuracoes.html
├── assets/
│   ├── css/                    # Tailwind compilado + estilos próprios
│   ├── js/
│   │   ├── db.js               # camada de dados (Supabase ou modo demo)
│   │   ├── booking.js          # regras do agendamento
│   │   ├── account.js          # perfil do cliente
│   │   ├── admin.js            # painel do dono
│   │   └── config.js           # URL e chave pública do Supabase
│   └── img/                    # frames da animação e fotos
├── supabase/
│   ├── schema.sql              # tabelas, RLS, triggers e funções
│   ├── migration-anti-abuso.sql
│   ├── migration-resgate-agendamento.sql
│   ├── functions/notify-booking/   # Edge Function dos e-mails
│   └── email-templates/        # modelos dos e-mails de login
├── docs/                       # imagens deste README
└── scripts/smoke-test.mjs      # teste rápido das telas
```

Um detalhe que vale explicar: o `db.js` conversa com o Supabase quando ele
está configurado no `config.js`. O modo de demonstração com `localStorage`
só existe em localhost e sem as chaves reais, para desenvolvimento e para o
smoke test. Com as chaves reais presentes, se a biblioteca do Supabase não
carregar, o sistema se declara indisponível e orienta chamar a loja no
WhatsApp — nunca salva no navegador fingindo que agendou de verdade. Foi
assim que o projeto nasceu — primeiro a experiência inteira funcionando
local, depois o banco real.

## Rodando local

Não precisa de build para testar, o CSS já vai compilado:

```bash
npx serve .
# ou a extensão Live Server do VS Code
```

Com o `config.js` atual (chaves reais), rodar local usa o banco de verdade.
Para o modo demonstração, esvazie as chaves do Supabase no `config.js` e
abra via localhost. Para mexer no CSS:

```bash
npm install
npm run build:css   # recompila o Tailwind
npm run check:js    # confere a sintaxe dos JS
npm run test:smoke  # teste rápido das páginas
```

Um cuidado que aprendi na prática: classe nova do Tailwind só existe depois de
recompilar o CSS. Já perdi um tempo achando que um ajuste de layout "não
pegou", quando na verdade a classe nem existia no CSS publicado.

## Ligando o Supabase (banco real)

Resumo do que foi feito em produção:

1. Criar o projeto no Supabase e rodar o `supabase/schema.sql` no SQL Editor.
   Ele cria as tabelas (`profiles`, `pets`, `appointments`, `price_table`,
   `settings`, `notifications`, `reminders`, `admin_client_notes`), ativa RLS
   em tudo e cria as funções/triggers das regras de agendamento.
2. Rodar as migrations de anti-abuso e de resgate de agendamento (ou usar o
   schema já completo, que inclui as duas).
3. Colocar a URL do projeto e a chave **pública** (publishable) no
   `assets/js/config.js`. A chave secreta nunca vai para o front-end nem para
   este repositório.
4. No Auth do Supabase: ativar confirmação de e-mail, cadastrar a URL do site
   e, se quiser, o login com Google.
5. Para os e-mails de agendamento: publicar a Edge Function
   `supabase/functions/notify-booking`, cadastrar os segredos dela no Supabase
   (chave do Brevo, e-mails de remetente e do dono) e criar um Database Webhook
   de `INSERT` na tabela `appointments` apontando para a função.
6. Promover o dono a admin: criar a conta dele pelo site e trocar o `role`
   para `admin` na tabela `profiles`.

## Decisões que deram trabalho

**Agendar sem conta, sem perder o cliente.** Permitir agendamento de visitante
era importante para não espantar ninguém, mas criava um problema: se a pessoa
criasse conta depois, o agendamento ficava órfão e ela não via no perfil. A
primeira ideia foi vincular pelo telefone, mas telefone não é verificado —
qualquer um poderia criar conta com o telefone de outra pessoa e ver, remarcar
ou cancelar o agendamento dela. A solução final foi em duas vias: se o
visitante informou o e-mail e depois cria conta com esse mesmo e-mail
confirmado, o agendamento aparece no perfil sozinho; se não informou e-mail,
ele resgata com o código do agendamento + telefone. O campo de e-mail ficou
opcional, mas com aviso claro de que sem ele não chega confirmação — campo
obrigatório só faz a pessoa inventar um e-mail qualquer, que é pior.

**Abuso no agendamento aberto.** Como visitante pode agendar, a API pública
precisava de trava no banco, não só na tela: limite de tamanho dos campos,
validação de formato, nada de agendar no passado ou com mais de 60 dias, e no
máximo 5 agendamentos futuros por telefone. Tudo em trigger/constraint no
Postgres, porque validação só no JavaScript é enfeite.

**Regra de negócio no banco, não na tela.** Capacidade por horário, conflito
de agenda, cancelamento até 3 horas antes, preço travado no valor do momento
da reserva — quem garante é o Postgres (RLS + triggers). O front-end só mostra
o que o banco permite. Deu mais trabalho no começo, mas é o que impede dois
clientes pegarem o mesmo horário ou alguém mexer no agendamento dos outros.

**E-mail sem domínio próprio.** Sem comprar domínio, o remetente sai com o
domínio do serviço de e-mail e a chance de cair em spam é maior. Foi uma troca
consciente para manter custo zero no início; com domínio próprio, autentica o
remetente (DKIM) e resolve.

## Limitações conhecidas

Prefiro deixar registrado do que fingir que está tudo pronto:

- **A agenda não modela duração.** Cada agendamento ocupa um horário da grade,
  independente do serviço. Um combo num cachorro grande pode passar de uma
  hora e o sistema não bloqueia o horário seguinte. Para corrigir direito,
  preciso da duração real por serviço e porte, que ainda vou levantar com a
  loja.
- **WhatsApp é manual.** Aviso automático pelo WhatsApp exige a API oficial,
  que é paga por conversa. O aplicativo WhatsApp Business gratuito não dispara
  mensagem a partir do site. Por enquanto: e-mail automático + sino no painel
  + lembrete com um clique no painel.
- **Sem e-mail de cancelamento/remarcação** ainda — só o de confirmação.
- **Preços, horários e endereço** ainda estão sendo confirmados com a loja;
  os valores no sistema são editáveis pelo painel justamente por isso.
- O modo demonstração e o modo Supabase convivem no mesmo código. Funciona,
  mas deixa o `db.js` e o `admin.js` maiores do que eu gostaria. É o primeiro
  candidato a refatoração.

## Próximos passos

- Confirmar com a loja: horários, preços, serviços, busca em casa (leva e
  traz) e duração de cada atendimento — e aí modelar a agenda por duração.
- E-mails de cancelamento e remarcação.
- Testes de integração contra o Supabase de verdade (hoje o smoke test cobre
  as telas em modo demo).
- Domínio próprio quando a loja quiser investir: melhora o e-mail e a cara do
  site.
- Se o volume crescer, avaliar a API oficial do WhatsApp para lembrete
  automático.

---

Projeto feito por Hiago Laureano. Se quiser ver funcionando, é só entrar:
https://beautifulpets.netlify.app
