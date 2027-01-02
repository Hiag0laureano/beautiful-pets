// Camada de dados do sistema de agendamento.
//
// Todas as páginas falam com window.BPDB e não sabem onde os dados
// moram. Com as chaves reais no config.js e a biblioteca do
// Supabase carregada, usa o banco real. Se as chaves reais estão
// presentes mas a biblioteca não carregou (CDN fora do ar, rede do
// visitante bloqueando), o sistema fica INDISPONÍVEL: nada é salvo
// no navegador como se fosse de verdade. O modo demonstração
// (localStorage) só existe em localhost e sem chaves reais, para
// desenvolvimento e para o smoke test.

(function () {
  const config = window.BP_CONFIG || {};
  const hasRealKeys = Boolean(config.SUPABASE_URL && config.SUPABASE_ANON_KEY);
  const isLocalhost = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
  const useSupabase = Boolean(hasRealKeys && window.supabase);
  const demoMode = Boolean(!hasRealKeys && isLocalhost);
  const unavailable = !useSupabase && !demoMode;
  const whatsappDigits = String(config.OWNER_WHATSAPP || '5511982761679').replace(/\D/g, '');
  const unavailableMessage =
    'O sistema de agendamento está indisponível no momento. ' +
    'Chame a loja no WhatsApp (11) 98276-1679 para agendar ou tirar dúvidas.';

  let client = null;
  if (useSupabase) {
    // detectSessionInUrl explícito: é ele que captura a sessão
    // quando o cliente volta do "Entrar com o Google" (OAuth)
    // para pages/conta.html com os tokens na URL.
    client = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY, {
      auth: { detectSessionInUrl: true },
    });
  }

  // Tabela de preços padrão. No modo local ela pode ser editada pelo
  // painel do administrador; no Supabase vive na tabela price_table.
  const DEFAULT_PRICES = {
    banho: { P: 40, M: 55, G: 75 },
    tosa: { P: 45, M: 60, G: 80 },
    combo: { P: 70, M: 95, G: 130 },
  };

  const SERVICES = { banho: 'Banho', tosa: 'Tosa', combo: 'Banho + Tosa' };

  // Versão vigente dos termos de uso (data da última atualização
  // da página de termos). No banco real quem carimba o aceite é
  // o trigger guard_profile, com esta mesma versão; aqui ela só
  // serve para o modo demonstração nascer com o mesmo registro.
  // Ao publicar termos novos, atualize nos dois lugares.
  const TERMS_VERSION = '2027-01-01';

  // Status do agendamento. Os antigos mantêm a grafia de sempre
  // ('concluído' com acento); os operacionais novos são chegou,
  // em_atendimento, pronto e faltou. Fluxo normal:
  // confirmado -> chegou -> em_atendimento -> pronto -> concluído,
  // com cancelado/faltou como saídas. Receita só entra em
  // 'concluído' (quem soma é o painel, usando essa mesma regra).
  const APPOINTMENT_STATUSES = [
    'confirmado',
    'chegou',
    'em_atendimento',
    'pronto',
    'concluído',
    'cancelado',
    'faltou',
  ];
  const STATUS_LABELS = {
    confirmado: 'Confirmado',
    chegou: 'Chegou',
    em_atendimento: 'Em atendimento',
    pronto: 'Pronto para buscar',
    concluído: 'Concluído',
    cancelado: 'Cancelado',
    faltou: 'Faltou',
  };
  // Ativos do dia: pet esperado, na loja ou pronto aguardando busca.
  const ACTIVE_STATUSES = ['confirmado', 'chegou', 'em_atendimento', 'pronto'];
  // Quem ocupa vaga no horário (capacidade): os ativos e também o
  // concluído, que historicamente ocupou aquele horário e não
  // libera a vaga retroativamente. Cancelado e faltou liberam.
  const OCCUPYING_STATUSES = [...ACTIVE_STATUSES, 'concluído'];
  const occupiesSlot = (status) => OCCUPYING_STATUSES.includes(status);

  // Transições que o admin pode fazer (pelo painel). Avançar pode
  // pular etapa (encaixe que já entra em atendimento, concluir
  // direto de confirmado como sempre foi), voltar pela cadeia é
  // correção de clique errado e cancelar é possível de qualquer
  // status ativo/concluído. O que não existe: pet que já chegou
  // (ou está em atendimento/pronto) virar faltou, e cancelado/
  // faltou pularem direto para a operação ou concluído — reativar
  // passa por confirmado (cancelado <-> faltou é só reclassificar
  // o motivo da ausência). O cliente não usa
  // esta tabela: para ele, só confirmado -> cancelado (cancelar) e
  // confirmado -> confirmado em outro horário (reagendar). No
  // Supabase o trigger validate_appointment repete estas regras.
  const ADMIN_TRANSITIONS = {
    confirmado: ['chegou', 'em_atendimento', 'pronto', 'concluído', 'cancelado', 'faltou'],
    chegou: ['confirmado', 'em_atendimento', 'pronto', 'concluído', 'cancelado'],
    em_atendimento: ['confirmado', 'chegou', 'pronto', 'concluído', 'cancelado'],
    pronto: ['confirmado', 'chegou', 'em_atendimento', 'concluído', 'cancelado'],
    concluído: ['confirmado', 'chegou', 'em_atendimento', 'pronto', 'cancelado', 'faltou'],
    cancelado: ['confirmado', 'faltou'],
    faltou: ['confirmado', 'cancelado'],
  };

  function assertStatusTransition(before, after) {
    if (before === after) return;
    if (!APPOINTMENT_STATUSES.includes(after)) {
      throw new Error('Status de agendamento inválido.');
    }
    const allowed = ADMIN_TRANSITIONS[before] || [];
    if (!allowed.includes(after)) {
      throw new Error(
        `Não é possível mudar um agendamento de "${STATUS_LABELS[before] || before}" ` +
          `para "${STATUS_LABELS[after] || after}".`,
      );
    }
  }

  // Origem do agendamento: 'online' (site, padrão) ou 'manual'
  // (criado pelo dono no painel, encaixe/telefone/WhatsApp).
  // Registro antigo sem o campo é tratado como online.
  function normalizeOrigin(origin) {
    return origin === 'manual' ? 'manual' : 'online';
  }
  function normalizeAppointment(appointment) {
    if (!appointment) return appointment;
    return { ...appointment, origin: normalizeOrigin(appointment.origin) };
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function uid() {
    return 'bp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  // UUID v4 gerado no cliente. O agendamento de visitante no
  // Supabase nasce com o id daqui: sem ele, seria preciso um
  // insert().select() para saber o id criado, e a policy de select
  // nega a leitura de volta para quem não está logado (user_id
  // nulo) — o agendamento entraria no banco, mas a tela mostraria
  // erro. Com o id em mãos, o insert vai sem select e o retorno é
  // montado localmente.
  function uuidV4() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // versão 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC 4122
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    return (
      hex.slice(0, 8) +
      '-' +
      hex.slice(8, 12) +
      '-' +
      hex.slice(12, 16) +
      '-' +
      hex.slice(16, 20) +
      '-' +
      hex.slice(20)
    );
  }

  // Hash simples só para a demonstração local não guardar a senha em
  // texto puro no navegador. Não é segurança de verdade: no Supabase,
  // quem cuida de senha é o Auth, do jeito certo.
  function hashPassword(password) {
    let hash = 5381;
    const salted = 'beautiful-pets::' + password;
    for (let i = 0; i < salted.length; i++) {
      hash = ((hash << 5) + hash + salted.charCodeAt(i)) >>> 0;
    }
    return 'h' + hash.toString(16);
  }

  // ---------- modo local (localStorage) ----------

  const KEYS = {
    prices: 'bp_prices',
    appointments: 'bp_appointments',
    users: 'bp_users',
    session: 'bp_session',
    notifications: 'bp_notifications',
    settings: 'bp_settings',
    reminders: 'bp_reminders',
    pets: 'bp_pets',
    seeded: 'bp_seeded',
  };

  function read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function write(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  // Resumo leve da sessão para o cabeçalho das páginas públicas, que
  // não carregam supabase-js nem esta camada só para mostrar
  // "Olá, <nome>": guarda só primeiro nome e role. Quem lê é o
  // main.js; quem mantém atualizado é toda operação de sessão daqui.
  const HEADER_USER_KEY = 'bp_header_user';

  function rememberHeaderUser(user) {
    try {
      if (!user) {
        localStorage.removeItem(HEADER_USER_KEY);
      } else {
        localStorage.setItem(
          HEADER_USER_KEY,
          JSON.stringify({
            firstName: String(user.name || '')
              .trim()
              .split(' ')[0],
            role: user.role || 'cliente',
          }),
        );
      }
    } catch (error) {
      // storage cheio/indisponível não pode derrubar o login
    }
    return user;
  }

  function isoDate(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function daysFromToday(offset) {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return isoDate(date);
  }

  // Dados fictícios para a demonstração: agendamentos espalhados por
  // hoje, pelo mês e pelo ano, para o dashboard já mostrar números.
  // Todos levam demo: true para nunca se confundirem com dados reais.
  function seedDemo() {
    if (!demoMode || localStorage.getItem(KEYS.seeded)) return;

    const demo = [
      // hoje
      ['Mel', 'Shih Tzu', 'Ana Paula', 'combo', 'P', 0, '09:00', 'confirmado'],
      ['Thor', 'Golden Retriever', 'Carlos Mendes', 'banho', 'G', 0, '10:00', 'confirmado'],
      ['Luna', 'Poodle', 'Beatriz Lima', 'tosa', 'M', 0, '11:00', 'confirmado'],
      ['Bob', 'Vira-lata', 'João Pedro', 'banho', 'M', 0, '14:00', 'cancelado'],
      // próximos dias: confirmados no futuro, com lembrete pendente,
      // para a lista de lembretes do painel não abrir vazia
      ['Mel', 'Shih Tzu', 'Ana Paula', 'banho', 'P', 1, '10:00', 'confirmado'],
      ['Thor', 'Golden Retriever', 'Carlos Mendes', 'combo', 'G', 3, '09:00', 'confirmado'],
      // últimos dias
      ['Nina', 'Yorkshire', 'Mariana Costa', 'combo', 'P', -1, '09:00', 'concluído'],
      ['Rex', 'Pastor Alemão', 'Felipe Rocha', 'banho', 'G', -2, '10:00', 'concluído'],
      ['Amora', 'Lhasa Apso', 'Camila Duarte', 'combo', 'P', -3, '13:00', 'concluído'],
      ['Simba', 'SRD', 'Rafael Alves', 'tosa', 'M', -5, '15:00', 'concluído'],
      // este mês
      ['Pipoca', 'Pinscher', 'Juliana Freitas', 'banho', 'P', -9, '09:00', 'concluído'],
      ['Bolt', 'Border Collie', 'Thiago Nunes', 'combo', 'M', -14, '11:00', 'concluído'],
      ['Frida', 'Bulldog Francês', 'Larissa Prado', 'banho', 'M', -18, '14:00', 'concluído'],
      // meses anteriores do ano
      ['Zeca', 'Dachshund', 'Paulo Henrique', 'tosa', 'P', -45, '10:00', 'concluído'],
      ['Maya', 'Labrador', 'Fernanda Sousa', 'combo', 'G', -80, '09:00', 'concluído'],
      ['Toby', 'Beagle', 'Gustavo Vieira', 'banho', 'M', -140, '13:00', 'concluído'],
    ];

    // Clientes fictícios cadastrados, para a tela de usuários do painel
    // já abrir com conteúdo. Os agendamentos de hoje são deles.
    const demoClients = [
      {
        id: uid(),
        name: 'Ana Paula',
        email: 'ana.paula@exemplo.com',
        phone: '(11) 98276-1001',
        cep: '01310-100',
        street: 'Av. Paulista',
        number: '1000',
        complement: 'Apto 42',
        neighborhood: 'Bela Vista',
        city: 'São Paulo',
        role: 'cliente',
        status: 'ativo',
        demo: true,
        createdAt: new Date(Date.now() - 40 * 86400000).toISOString(),
        passwordHash: hashPassword('cliente123'),
      },
      {
        id: uid(),
        name: 'Carlos Mendes',
        email: 'carlos.mendes@exemplo.com',
        phone: '(11) 97654-2002',
        cep: '04038-001',
        street: 'Rua Vergueiro',
        number: '2500',
        complement: '',
        neighborhood: 'Vila Mariana',
        city: 'São Paulo',
        role: 'cliente',
        status: 'ativo',
        demo: true,
        createdAt: new Date(Date.now() - 18 * 86400000).toISOString(),
        passwordHash: hashPassword('cliente123'),
      },
      {
        id: uid(),
        name: 'Beatriz Lima',
        email: 'beatriz.lima@exemplo.com',
        phone: '(11) 96543-3003',
        cep: '05422-000',
        street: 'Rua dos Pinheiros',
        number: '800',
        complement: 'Casa 2',
        neighborhood: 'Pinheiros',
        city: 'São Paulo',
        role: 'cliente',
        status: 'ativo',
        demo: true,
        createdAt: new Date(Date.now() - 6 * 86400000).toISOString(),
        passwordHash: hashPassword('cliente123'),
      },
    ];
    const clientByName = Object.fromEntries(demoClients.map((c) => [c.name, c]));

    // A loja não abre domingo (dias padrão seg–sáb): agendamento de
    // exemplo nunca cai domingo, senão o dashboard mostra
    // faturamento num dia fechado. Passado volta para sábado,
    // futuro anda para segunda; hoje fica hoje.
    const demoDate = (offset) => {
      const date = new Date();
      date.setDate(date.getDate() + offset);
      if (offset !== 0 && date.getDay() === 0) date.setDate(date.getDate() + (offset > 0 ? 1 : -1));
      return isoDate(date);
    };
    // Telefone fictício diferente por tutor, já formatado.
    const demoPhone = (index) =>
      `(11) 9${String(6000 + index * 137).slice(0, 4)}-${String(1000 + index * 211).slice(0, 4)}`;

    const appointments = demo.map(
      ([petName, breed, tutorName, service, size, offset, time, status], index) => ({
        id: uid(),
        userId: clientByName[tutorName] ? clientByName[tutorName].id : null,
        email: clientByName[tutorName] ? clientByName[tutorName].email : '',
        petName,
        breed,
        tutorName,
        phone: clientByName[tutorName] ? clientByName[tutorName].phone : demoPhone(index),
        service,
        size,
        date: demoDate(offset),
        time,
        price: DEFAULT_PRICES[service][size],
        status,
        origin: 'online',
        notes: '',
        cancelReason: status === 'cancelado' ? 'Imprevisto' : '',
        cancelledAt: status === 'cancelado' ? new Date().toISOString() : null,
        rescheduleReason: '',
        demo: true,
        createdAt: new Date().toISOString(),
      }),
    );

    // Lembretes pendentes dos agendamentos futuros de exemplo:
    // disparam 24h antes do horário (antecedência padrão), com o
    // sendAt exato dessa conta.
    const now = new Date().toISOString();
    const reminders = appointments
      .filter((a) => a.status === 'confirmado' && a.date > daysFromToday(0))
      .map((a) => ({
        id: uid(),
        appointmentId: a.id,
        sendAt: reminderSendAt(a, { reminderHoursBefore: 24 }),
        sentAt: null,
        status: 'pendente',
        createdAt: now,
        updatedAt: now,
      }));

    write(KEYS.appointments, appointments);
    write(KEYS.reminders, reminders);
    write(KEYS.prices, clone(DEFAULT_PRICES));
    write(KEYS.users, [
      {
        id: uid(),
        name: '',
        email: 'admin@beautifulpets.com.br',
        phone: '',
        role: 'admin',
        status: 'ativo',
        createdAt: new Date().toISOString(),
        passwordHash: hashPassword('admin123'),
      },
      ...demoClients,
    ]);
    localStorage.setItem(KEYS.seeded, '1');
    // Seed novo já nasce com lembretes: a migração dos seeds antigos
    // (ensureDemoReminders, adiante) não precisa rodar aqui.
    localStorage.setItem('bp_demo_reminders_v1', '1');
  }

  seedDemo();

  // Quem já usava a demonstração antes da gestão de usuários: garante
  // status 'ativo' nos cadastros antigos e cria os clientes fictícios
  // uma única vez, para a tela de usuários não abrir vazia.
  (function ensureDemoUsers() {
    if (!demoMode || localStorage.getItem('bp_demo_users_v1')) return;
    const users = read(KEYS.users, []);
    let changed = false;
    users.forEach((u) => {
      if (!u.status) {
        u.status = 'ativo';
        changed = true;
      }
      if (!u.createdAt) {
        u.createdAt = new Date().toISOString();
        changed = true;
      }
    });
    const samples = [
      [
        'Ana Paula',
        'ana.paula@exemplo.com',
        '(11) 98276-1001',
        '01310-100',
        'Av. Paulista',
        '1000',
        'Apto 42',
        'Bela Vista',
      ],
      [
        'Carlos Mendes',
        'carlos.mendes@exemplo.com',
        '(11) 97654-2002',
        '04038-001',
        'Rua Vergueiro',
        '2500',
        '',
        'Vila Mariana',
      ],
      [
        'Beatriz Lima',
        'beatriz.lima@exemplo.com',
        '(11) 96543-3003',
        '05422-000',
        'Rua dos Pinheiros',
        '800',
        'Casa 2',
        'Pinheiros',
      ],
    ];
    samples.forEach(([name, email, phone, cep, street, number, complement, neighborhood], i) => {
      if (users.some((u) => u.email === email)) return;
      users.push({
        id: uid(),
        name,
        email,
        phone,
        cep,
        street,
        number,
        complement,
        neighborhood,
        city: 'São Paulo',
        role: 'cliente',
        status: 'ativo',
        demo: true,
        createdAt: new Date(Date.now() - (40 - i * 15) * 86400000).toISOString(),
        passwordHash: hashPassword('cliente123'),
      });
      changed = true;
    });
    if (changed) write(KEYS.users, users);
    localStorage.setItem('bp_demo_users_v1', '1');
  })();

  // Campos do perfil que o cliente pode editar na página de perfil.
  const PROFILE_FIELDS = [
    'name',
    'phone',
    'cep',
    'street',
    'number',
    'complement',
    'neighborhood',
    'city',
  ];

  // adminNotes é observação interna do dono sobre o cliente: só a
  // gestão de usuários do painel (listUsers/updateUserByAdmin) pode
  // enxergar, passando includeAdminNotes. currentUser, login,
  // cadastro e perfil do cliente nunca recebem o campo.
  function publicUser(user, { includeAdminNotes = false } = {}) {
    if (!user) return null;
    const { passwordHash, adminNotes, ...rest } = user;
    if (includeAdminNotes) rest.adminNotes = adminNotes || '';
    PROFILE_FIELDS.forEach((field) => {
      if (rest[field] === undefined) rest[field] = '';
    });
    if (!rest.status) rest.status = 'ativo';
    if (!rest.createdAt) rest.createdAt = null;
    // Conta antiga sem registro de aceite continua sem: null,
    // nunca uma data inventada.
    if (rest.termsAcceptedAt === undefined) rest.termsAcceptedAt = null;
    if (rest.termsVersion === undefined) rest.termsVersion = null;
    return rest;
  }

  // ---------- conversão Supabase <-> formato do site ----------

  function fromRow(row) {
    return {
      id: row.id,
      userId: row.user_id,
      email: row.email || '',
      petName: row.pet_name,
      breed: row.breed || '',
      tutorName: row.tutor_name,
      phone: row.phone,
      service: row.service,
      size: row.size,
      date: row.date,
      time: String(row.time).slice(0, 5),
      price: Number(row.price),
      status: row.status,
      origin: normalizeOrigin(row.origin),
      notes: row.notes || '',
      cancelReason: row.cancel_reason || '',
      cancelledAt: row.cancelled_at || null,
      rescheduleReason: row.reschedule_reason || '',
      createdAt: row.created_at,
    };
  }

  function toRow(a) {
    return {
      user_id: a.userId || null,
      email: a.email || null,
      pet_name: a.petName,
      breed: a.breed || null,
      tutor_name: a.tutorName,
      phone: a.phone,
      service: a.service,
      size: a.size,
      date: a.date,
      time: a.time,
      price: a.price,
      status: a.status,
      origin: normalizeOrigin(a.origin),
      notes: a.notes || null,
      cancel_reason: a.cancelReason || null,
      cancelled_at: a.cancelledAt || null,
      reschedule_reason: a.rescheduleReason || null,
    };
  }

  // authUser (opcional) é o usuário do Auth da própria sessão.
  // No primeiro login social (Google) não existe linha em
  // profiles ainda: ela nasce aqui, com nome e e-mail vindos dos
  // metadados do Auth, sem role/status no insert — quem define é
  // o padrão do banco (cliente/ativo) e o trigger guard_profile
  // barra qualquer tentativa de nascer admin ou reativado.
  // Perfil que já existe nunca é sobrescrito por este caminho.
  async function supabaseProfile(userId, fallbackEmail, authUser) {
    let { data } = await client.from('profiles').select('*').eq('id', userId).single();
    if (!data && authUser && authUser.id === userId) {
      const metadata = authUser.user_metadata || {};
      const inserted = await client
        .from('profiles')
        .insert({
          id: userId,
          email: authUser.email || fallbackEmail,
          name: metadata.full_name || metadata.name || '',
        })
        .select('*')
        .single();
      data = inserted.data;
      if (!data) {
        // Corrida (outra aba criou primeiro) ou insert barrado:
        // relê antes de desistir, para não devolver perfil vazio
        // de quem na verdade já tem linha no banco.
        const reread = await client.from('profiles').select('*').eq('id', userId).single();
        data = reread.data;
      }
    }
    if (!data) {
      return {
        id: userId,
        name: '',
        email: fallbackEmail,
        phone: '',
        cep: '',
        street: '',
        number: '',
        complement: '',
        neighborhood: '',
        city: '',
        role: 'cliente',
        status: 'ativo',
        termsAcceptedAt: null,
        termsVersion: null,
        createdAt: null,
      };
    }
    return {
      id: data.id,
      name: data.name || '',
      email: data.email || fallbackEmail,
      phone: data.phone || '',
      cep: data.cep || '',
      street: data.street || '',
      number: data.number || '',
      complement: data.complement || '',
      neighborhood: data.neighborhood || '',
      city: data.city || '',
      role: data.role || 'cliente',
      status: data.status || 'ativo',
      termsAcceptedAt: data.terms_accepted_at || null,
      termsVersion: data.terms_version || null,
      createdAt: data.created_at || null,
    };
  }

  // Mensagem única e educada para conta bloqueada/excluída: não revela
  // detalhes internos, só orienta a falar com a loja.
  const BLOCKED_MESSAGE =
    'Não foi possível entrar com esta conta no momento. Fale com a loja para resolver.';

  // Erro do banco ao criar/atualizar agendamento, traduzido para a
  // tela. As validações do schema (preço conferido com a tabela,
  // data/horário válidos e dentro do funcionamento, status e
  // transições permitidas, capacidade, dia fechado) levantam
  // exceção com mensagem em português já pensada para o cliente:
  // essa passa direto, sem esconder o motivo real. O que é técnico
  // (constraint, sintaxe, RLS...) vira mensagem amigável pelo código
  // e pelo assunto, e o resto cai no texto genérico da operação.
  function friendlyAppointmentError(error, fallback, occupiedMessage) {
    const message = String((error && error.message) || '').trim();
    const code = String((error && error.code) || '');

    if (code === '23505') return occupiedMessage; // horário lotou na corrida

    const technical =
      /violates|constraint|duplicate key|invalid input|syntax|value too long|row-level security|permission denied|does not exist|relation|column|function/i.test(
        message,
      );
    const alreadyFriendly =
      /fechado|limite|ocupado|lotad|horário|preço|valor|status|inválid|no passado|escolha|não é possível|não pode|já foi|antecedência|funcionamento/i.test(
        message,
      );
    if (message && !technical && (code === 'P0001' || alreadyFriendly)) return message;

    const subject = (message + ' ' + String((error && error.details) || '')).toLowerCase();
    if (/price|preço|valor/.test(subject)) {
      return 'O valor do agendamento não confere com a tabela de preços. Atualize a página e tente de novo.';
    }
    if (code === '22007' || code === '22008' || /date|time|data|horário/.test(subject)) {
      return 'A data ou o horário escolhido não é válido. Escolha outra data e outro horário, por favor.';
    }
    if (/status/.test(subject)) {
      return 'Esse agendamento não pode mudar para esse status agora.';
    }
    if (code === '23502') return 'Faltou preencher alguma informação do agendamento.';
    if (code === '42501') {
      return 'Você não tem permissão para fazer isso. Entre na sua conta e tente de novo.';
    }
    if (code === '23514' || code === '22P02') {
      return 'Alguma informação do agendamento não é válida. Confira os dados e tente de novo.';
    }
    return fallback;
  }

  // Horários de atendimento padrão. O dono ajusta no painel
  // (dias da semana, abertura, fechamento e intervalo entre horários)
  // e o site passa a oferecer só o que estiver configurado aqui.
  //
  // Além do horário de funcionamento, as configurações guardam:
  // - capacity: quantos agendamentos ativos cabem no mesmo horário
  //   (1 a 5; 1 é o comportamento original, um por horário);
  // - reminderEnabled / reminderHoursBefore: lembrete ao cliente,
  //   criado junto com o agendamento para disparar X horas antes;
  // - blockedDates: dias fechados pontuais (feriado, férias, obra),
  //   cada um { date: 'YYYY-MM-DD', reason: '' }. Ficam dentro do
  //   JSON de settings de propósito: é uma lista curta, editada junto
  //   com o resto das configurações, sem precisar de tabela própria.
  const DEFAULT_SETTINGS = {
    openTime: '09:00',
    closeTime: '17:00',
    intervalMin: 60,
    days: [1, 2, 3, 4, 5, 6], // 0 = domingo ... 6 = sábado
    capacity: 1,
    reminderEnabled: true,
    reminderHoursBefore: 24,
    blockedDates: [],
  };

  // Garante o formato das configurações venha de onde vier (painel,
  // localStorage antigo sem os campos novos, JSON do Supabase):
  // capacidade sempre entre 1 e 5, antecedência do lembrete nunca
  // negativa e datas bloqueadas válidas, sem duplicar o mesmo dia.
  function normalizeSettings(raw) {
    const merged = { ...clone(DEFAULT_SETTINGS), ...(raw || {}) };

    let capacity = Math.round(Number(merged.capacity));
    if (!Number.isFinite(capacity)) capacity = DEFAULT_SETTINGS.capacity;
    capacity = Math.min(5, Math.max(1, capacity));

    let reminderHoursBefore = Number(merged.reminderHoursBefore);
    if (!Number.isFinite(reminderHoursBefore) || reminderHoursBefore < 0) {
      reminderHoursBefore = DEFAULT_SETTINGS.reminderHoursBefore;
    }

    const seen = new Set();
    const blockedDates = [];
    (Array.isArray(merged.blockedDates) ? merged.blockedDates : []).forEach((entry) => {
      const date = typeof entry === 'string' ? entry : entry && entry.date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || seen.has(date)) return;
      seen.add(date);
      blockedDates.push({
        date,
        reason: entry && typeof entry === 'object' ? String(entry.reason || '').trim() : '',
      });
    });
    blockedDates.sort((a, b) => a.date.localeCompare(b.date));

    return {
      ...merged,
      days: Array.isArray(merged.days) ? merged.days : clone(DEFAULT_SETTINGS.days),
      capacity,
      reminderEnabled:
        merged.reminderEnabled === undefined ? true : Boolean(merged.reminderEnabled),
      reminderHoursBefore,
      blockedDates,
    };
  }

  async function fetchSettings() {
    if (useSupabase) {
      const { data, error } = await client
        .from('settings')
        .select('value')
        .eq('key', 'schedule')
        .maybeSingle();
      if (error || !data) return normalizeSettings();
      return normalizeSettings(data.value);
    }
    return normalizeSettings(read(KEYS.settings, {}));
  }

  // Salvar mescla com o que já existe: telas que só editam parte das
  // configurações (ex.: só dias e horários) não apagam capacidade,
  // lembrete nem datas bloqueadas sem querer.
  async function persistSettings(settings) {
    const current = await fetchSettings();
    const normalized = normalizeSettings({ ...current, ...(settings || {}) });
    if (useSupabase) {
      const { error } = await client
        .from('settings')
        .upsert({ key: 'schedule', value: normalized }, { onConflict: 'key' });
      if (error) throw new Error('Não foi possível salvar as configurações.');
      return normalized;
    }
    write(KEYS.settings, normalized);
    return normalized;
  }

  function blockedDateEntry(settings, date) {
    return (settings.blockedDates || []).find((entry) => entry.date === date) || null;
  }

  function assertDateNotBlocked(settings, date) {
    const blocked = blockedDateEntry(settings, date);
    if (blocked) {
      throw new Error(
        'Esse dia está fechado para agendamentos' +
          (blocked.reason ? ' (' + blocked.reason + ')' : '') +
          '. Escolha outra data, por favor.',
      );
    }
  }

  function assertSlotHasRoom(activeCount, capacity) {
    if (activeCount >= capacity) {
      throw new Error(
        capacity > 1
          ? 'Esse horário já atingiu o limite de ' +
              capacity +
              ' agendamentos. Escolha outro, por favor.'
          : 'Esse horário acabou de ser ocupado. Escolha outro, por favor.',
      );
    }
  }

  // Quantos agendamentos que ocupam vaga (ativos e concluídos;
  // cancelado e faltou liberam) tem cada horário de
  // um dia: { '09:00': 2, '10:00': 1 }. Só contagem, sem dado de
  // cliente nenhum — a grade do agendamento usa isso para saber
  // quantas vagas restam e quando o horário lotou.
  async function fetchSlotCounts(date) {
    if (useSupabase) {
      const { data, error } = await client.rpc('get_slot_counts', { p_date: date });
      if (!error && Array.isArray(data)) {
        const counts = {};
        data.forEach((row) => {
          counts[String(row.slot_time).slice(0, 5)] = Number(row.active_count) || 0;
        });
        return counts;
      }
      // Schema ainda sem get_slot_counts: a função antiga devolve uma
      // linha por agendamento ativo, então contar as linhas dá o mesmo.
      const fallback = await client.rpc('get_busy_slots', { p_date: date });
      if (fallback.error || !Array.isArray(fallback.data)) return {};
      const counts = {};
      fallback.data.forEach((row) => {
        const time = String(row.slot_time).slice(0, 5);
        counts[time] = (counts[time] || 0) + 1;
      });
      return counts;
    }
    const counts = {};
    read(KEYS.appointments, [])
      .filter((a) => a.date === date && occupiesSlot(a.status))
      .forEach((a) => {
        counts[a.time] = (counts[a.time] || 0) + 1;
      });
    return counts;
  }

  async function fetchAppointment(id) {
    if (useSupabase) {
      const { data, error } = await client
        .from('appointments')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (error || !data) return null;
      return fromRow(data);
    }
    const found = read(KEYS.appointments, []).find((a) => a.id === id);
    return found ? normalizeAppointment(clone(found)) : null;
  }

  function dateBr(date) {
    return String(date || '')
      .split('-')
      .reverse()
      .join('/');
  }

  function serviceLabel(service) {
    return SERVICES[service] || service;
  }

  // Telefone do cliente no formato que os serviços de WhatsApp
  // esperam: só dígitos, com o 55 do Brasil quando vem sem.
  function webhookPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 11) return '55' + digits;
    return digits;
  }

  // ---------- lembretes ao cliente ----------

  // Quando o lembrete deve sair: horário do agendamento menos a
  // antecedência configurada, exatamente. Nada de "vence agora" se
  // esse momento já passou (agendou em cima da hora): o sendAt
  // continua sendo a conta certa, o painel mostra como vencido e o
  // disparo automático pega no próximo ciclo. Empurrar para "agora"
  // fazia o lembrete parecer calculado errado (ex.: atendimento
  // amanhã às 15h com 24h de antecedência "vencendo" hoje às 13:57,
  // que era só a hora em que a pessoa agendou).
  function reminderSendAt(appointment, settings) {
    const when = new Date(`${appointment.date}T${String(appointment.time).slice(0, 5)}:00`);
    if (Number.isNaN(when.getTime())) return new Date().toISOString();
    return new Date(when.getTime() - settings.reminderHoursBefore * 3600000).toISOString();
  }

  // Mantém o lembrete coerente com o agendamento, no modo local:
  // - qualquer status que não seja confirmado (chegou, em
  //   atendimento, pronto, concluído, cancelado, faltou) ou
  //   lembrete desativado: cancela o pendente;
  // - confirmado com lembrete ligado: recalcula o pendente, ou cria
  //   um novo se não houver (inclusive depois de um já enviado, quando
  //   o horário mudou — reagendou, o cliente merece lembrete novo).
  // No Supabase quem faz isso é um trigger no banco (schema.sql),
  // porque o cliente que cancela não tem permissão de atualizar a
  // tabela de lembretes — e assim vale mesmo se o site não chamar.
  async function syncReminder(appointment, scheduleChanged = false, settings = null) {
    if (useSupabase) return;
    const config = settings || (await fetchSettings());
    const all = read(KEYS.reminders, []);
    const now = new Date().toISOString();
    let changed = false;

    const pending = all.find((r) => r.appointmentId === appointment.id && r.status === 'pendente');

    if (appointment.status !== 'confirmado' || !config.reminderEnabled) {
      all.forEach((r) => {
        if (r.appointmentId === appointment.id && r.status === 'pendente') {
          r.status = 'cancelado';
          r.updatedAt = now;
          changed = true;
        }
      });
    } else if (pending) {
      pending.sendAt = reminderSendAt(appointment, config);
      pending.updatedAt = now;
      changed = true;
    } else {
      const alreadySent = all.some(
        (r) => r.appointmentId === appointment.id && r.status === 'enviado',
      );
      if (scheduleChanged || !alreadySent) {
        all.push({
          id: uid(),
          appointmentId: appointment.id,
          sendAt: reminderSendAt(appointment, config),
          sentAt: null,
          status: 'pendente',
          createdAt: now,
          updatedAt: now,
        });
        changed = true;
      }
    }

    if (changed) write(KEYS.reminders, all);
  }

  // Quem já tinha a demonstração semeada antes dos lembretes de
  // exemplo: se ainda não existe lembrete nenhum, cria os pendentes
  // dos agendamentos demo confirmados de hoje em diante, para a
  // lista de lembretes não abrir vazia. sendAt é o horário menos a
  // antecedência configurada. Roda uma única
  // vez (flag própria): quem apagar os lembretes depois não os vê
  // renascer, e nada duplica nas execuções seguintes.
  (function ensureDemoReminders() {
    if (!demoMode || localStorage.getItem('bp_demo_reminders_v1')) return;
    if (read(KEYS.reminders, []).length === 0) {
      const settings = normalizeSettings(read(KEYS.settings, {}));
      const today = daysFromToday(0);
      const now = new Date().toISOString();
      const reminders = read(KEYS.appointments, [])
        .filter((a) => a.demo && a.status === 'confirmado' && a.date >= today)
        .map((a) => ({
          id: uid(),
          appointmentId: a.id,
          sendAt: reminderSendAt(a, settings),
          sentAt: null,
          status: 'pendente',
          createdAt: now,
          updatedAt: now,
        }));
      if (reminders.length) write(KEYS.reminders, reminders);
    }
    localStorage.setItem('bp_demo_reminders_v1', '1');
  })();

  // Correção única dos dados de demonstração semeados por versões
  // antigas, sem tocar em dado real (só registros demo: true):
  // - agendamento demo dos clientes de exemplo ganha userId/e-mail/
  //   telefone do cadastro (antes a tela de usuários mostrava
  //   "0 agendamentos" para quem tinha agendamento com o mesmo nome);
  // - telefone demo malformado (só dígitos) é normalizado;
  // - agendamento demo em domingo sai do dia fechado (passado volta
  //   para sábado, futuro anda para segunda);
  // - lembrete pendente demo recalcula o sendAt exato (horário menos
  //   antecedência configurada), desfazendo o antigo "vence agora".
  (function fixDemoData() {
    if (!demoMode || localStorage.getItem('bp_demo_fix_v2')) return;
    const formatBr = (phone) => {
      const digits = String(phone || '').replace(/\D/g, '');
      if (digits.length === 11)
        return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
      if (digits.length === 10)
        return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
      return phone || '';
    };
    const users = read(KEYS.users, []);
    const demoClientsByName = {};
    users.forEach((u) => {
      if (u.demo && u.role === 'cliente') {
        u.phone = formatBr(u.phone);
        demoClientsByName[u.name] = u;
      }
    });
    write(KEYS.users, users);

    const today = daysFromToday(0);
    const appointments = read(KEYS.appointments, []);
    appointments.forEach((a) => {
      if (!a.demo) return;
      const client = demoClientsByName[a.tutorName];
      if (client) {
        a.userId = client.id;
        a.email = client.email;
        a.phone = client.phone;
      } else {
        a.phone = formatBr(a.phone);
      }
      const date = new Date(a.date + 'T12:00:00');
      if (a.date !== today && date.getDay() === 0) {
        date.setDate(date.getDate() + (a.date > today ? 1 : -1));
        a.date = isoDate(date);
      }
    });
    write(KEYS.appointments, appointments);

    const settings = normalizeSettings(read(KEYS.settings, {}));
    const byId = Object.fromEntries(appointments.map((a) => [a.id, a]));
    const reminders = read(KEYS.reminders, []);
    reminders.forEach((r) => {
      const appointment = byId[r.appointmentId];
      if (appointment && appointment.demo && r.status === 'pendente') {
        r.sendAt = reminderSendAt(appointment, settings);
      }
    });
    write(KEYS.reminders, reminders);
    localStorage.setItem('bp_demo_fix_v2', '1');
  })();

  // Lembrete já com os dados do agendamento junto, do jeito que o
  // painel consome: quem é, qual pet, telefone, serviço, data, hora.
  function joinReminder(reminder, appointment) {
    return {
      id: reminder.id,
      appointmentId: reminder.appointmentId,
      tutorName: appointment ? appointment.tutorName : '',
      tutor: appointment ? appointment.tutorName : '',
      petName: appointment ? appointment.petName : '',
      pet: appointment ? appointment.petName : '',
      phone: appointment ? appointment.phone : '',
      email: appointment ? appointment.email || '' : '',
      service: appointment ? appointment.service : '',
      size: appointment ? appointment.size : '',
      date: appointment ? appointment.date : '',
      time: appointment ? appointment.time : '',
      appointmentStatus: appointment ? appointment.status : '',
      sendAt: reminder.sendAt,
      sentAt: reminder.sentAt || null,
      status: reminder.status,
      createdAt: reminder.createdAt || null,
    };
  }

  async function fetchReminders() {
    if (useSupabase) {
      const { data, error } = await client
        .from('reminders')
        .select('*, appointments(*)')
        .order('send_at', { ascending: true });
      if (error || !Array.isArray(data)) return [];
      return data
        .filter((row) => row.appointments)
        .map((row) =>
          joinReminder(
            {
              id: row.id,
              appointmentId: row.appointment_id,
              sendAt: row.send_at,
              sentAt: row.sent_at,
              status: row.status,
              createdAt: row.created_at,
            },
            fromRow(row.appointments),
          ),
        );
    }
    const appointments = read(KEYS.appointments, []);
    const byId = Object.fromEntries(appointments.map((a) => [a.id, a]));
    return read(KEYS.reminders, [])
      .filter((r) => byId[r.appointmentId])
      .map((r) => joinReminder(r, byId[r.appointmentId]))
      .sort((a, b) => String(a.sendAt).localeCompare(String(b.sendAt)));
  }

  async function markReminderSentInternal(id) {
    const found = (await fetchReminders()).find((r) => r.id === id);
    if (!found) throw new Error('Lembrete não encontrado.');
    if (found.status === 'cancelado') {
      throw new Error('Esse lembrete foi cancelado e não pode ser marcado como enviado.');
    }
    if (found.status === 'enviado') return found;

    const sentAt = new Date().toISOString();
    if (useSupabase) {
      const { error } = await client
        .from('reminders')
        .update({ status: 'enviado', sent_at: sentAt })
        .eq('id', id)
        .eq('status', 'pendente');
      if (error) throw new Error('Não foi possível marcar o lembrete como enviado.');
    } else {
      const all = read(KEYS.reminders, []);
      const reminder = all.find((r) => r.id === id);
      if (!reminder) throw new Error('Lembrete não encontrado.');
      reminder.status = 'enviado';
      reminder.sentAt = sentAt;
      reminder.updatedAt = sentAt;
      write(KEYS.reminders, all);
    }
    return { ...found, status: 'enviado', sentAt };
  }

  // ---------- pets cadastrados do cliente ----------

  function fromPetRow(row) {
    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      breed: row.breed || '',
      size: row.size || '',
      notes: row.notes || '',
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null,
    };
  }

  function cleanPet(pet) {
    const name = String((pet && pet.name) || '').trim();
    if (!name) throw new Error('Informe o nome do pet.');
    const size = String((pet && pet.size) || '')
      .trim()
      .toUpperCase();
    if (size && !['P', 'M', 'G'].includes(size)) {
      throw new Error('Porte do pet inválido. Use P, M ou G.');
    }
    return {
      name,
      breed: String((pet && pet.breed) || '').trim(),
      size,
      notes: String((pet && pet.notes) || '').trim(),
    };
  }

  // ---------- API pública ----------

  window.BPDB = {
    mode: useSupabase ? 'supabase' : demoMode ? 'local' : 'indisponivel',
    unavailable,
    unavailableMessage,
    SERVICES,
    APPOINTMENT_STATUSES,
    STATUS_LABELS,
    ACTIVE_STATUSES,
    OCCUPYING_STATUSES,
    DEFAULT_PRICES,
    DEFAULT_SETTINGS,

    async getPrices() {
      if (useSupabase) {
        const { data, error } = await client.from('price_table').select('*');
        if (error || !data?.length) return clone(DEFAULT_PRICES);
        const prices = clone(DEFAULT_PRICES);
        data.forEach((row) => {
          if (prices[row.service]) prices[row.service][row.size] = Number(row.price);
        });
        return prices;
      }
      return read(KEYS.prices, clone(DEFAULT_PRICES));
    },

    async savePrices(prices) {
      // Preço zerado, negativo ou inválido não salva em nenhum
      // modo: a tela já valida, mas a camada de dados é a última
      // trava contra publicar serviço de graça sem perceber.
      const normalized = {};
      const entries = prices && typeof prices === 'object' ? Object.entries(prices) : [];
      if (!entries.length) throw new Error('Preços inválidos: nada para salvar.');
      entries.forEach(([service, sizes]) => {
        if (!sizes || typeof sizes !== 'object') {
          throw new Error('Preços inválidos: confira os valores e tente de novo.');
        }
        normalized[service] = {};
        Object.entries(sizes).forEach(([size, price]) => {
          const value = Number(price);
          if (!Number.isFinite(value) || value <= 0) {
            throw new Error('Preços inválidos: todo preço precisa ser maior que zero.');
          }
          normalized[service][size] = value;
        });
        if (!Object.keys(normalized[service]).length) {
          throw new Error('Preços inválidos: confira os valores e tente de novo.');
        }
      });
      if (useSupabase) {
        const rows = [];
        Object.entries(normalized).forEach(([service, sizes]) => {
          Object.entries(sizes).forEach(([size, price]) => {
            rows.push({ service, size, price });
          });
        });
        const { error } = await client
          .from('price_table')
          .upsert(rows, { onConflict: 'service,size' });
        if (error) throw new Error('Não foi possível salvar os preços.');
        return normalized;
      }
      write(KEYS.prices, normalized);
      return normalized;
    },

    // Configurações completas, já normalizadas: horários, dias,
    // capacity (1-5), reminderEnabled, reminderHoursBefore e
    // blockedDates [{ date, reason }].
    async getSettings() {
      return fetchSettings();
    },

    // Aceita objeto parcial: o que não vier é mantido como está.
    // Devolve as configurações completas já salvas e normalizadas.
    async saveSettings(settings) {
      return persistSettings(settings);
    },

    async listAppointments() {
      if (useSupabase) {
        const { data, error } = await client
          .from('appointments')
          .select('*')
          .order('date', { ascending: true })
          .order('time', { ascending: true });
        if (error) throw new Error('Não foi possível carregar os agendamentos.');
        return data.map(fromRow);
      }
      return read(KEYS.appointments, [])
        .map((a) => normalizeAppointment(clone(a)))
        .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    },

    // Quantos agendamentos ativos tem cada horário da data:
    // { '09:00': 2 }. Com a capacidade, a grade sabe quantas vagas
    // restam em cada horário. Só contagem, sem dado de cliente.
    async listSlotCounts(date) {
      return fetchSlotCounts(date);
    },

    // Horários que já lotaram numa data (atingiram a capacidade),
    // para a grade do agendamento riscar só o que não cabe mais.
    // Com capacidade 1, é o comportamento de sempre: ocupou, riscou.
    async listBusyTimes(date) {
      const [counts, settings] = await Promise.all([fetchSlotCounts(date), fetchSettings()]);
      return Object.entries(counts)
        .filter(([, count]) => count >= settings.capacity)
        .map(([time]) => time)
        .sort();
    },

    // Cria o agendamento respeitando as regras da loja: data
    // bloqueada não agenda e horário que atingiu a capacidade não
    // aceita mais ninguém (cancelado/faltou não ocupam vaga, então
    // nascer nesses status não passa pela trava). Nasce também o
    // lembrete ao cliente, se estiver ligado e o status for
    // confirmado. No Supabase, um trigger no banco repete essas
    // travas (corrida entre dois clientes no mesmo horário) e cria
    // o lembrete; aqui a conferência prévia serve para a mensagem
    // amigável chegar antes.
    //
    // Quem chama importa, e é explícito no segundo argumento:
    // - site (padrão, sem opts): origin forçado 'online', status só
    //   'confirmado' e preço recalculado da tabela serviço+porte —
    //   o valor que vier no objeto é ignorado, então visitante não
    //   adultera preço nem se passa por encaixe manual. A trava
    //   forte continua sendo o trigger do Supabase; no modo local
    //   isto é só a mesma regra aplicada nesta camada (quem tem o
    //   navegador tem o localStorage, demonstração não é cofre).
    // - painel ({ admin: true }): origin padrão 'manual' (aceita
    //   'online' explícito), preço editável (desconto, valor
    //   combinado no telefone) e status inicial livre entre os
    //   válidos — encaixe pode nascer 'chegou'/'em_atendimento' e
    //   lançamento retroativo pode nascer 'concluído'/'faltou'.
    //   Cliente sem conta é userId nulo com telefone, como o
    //   visitante do site. Criação pelo admin não notifica o
    //   próprio admin (sino nem webhook).
    async createAppointment(appointment, opts = {}) {
      const byAdmin = Boolean(opts && opts.admin);
      const settings = await fetchSettings();
      const status = appointment.status || 'confirmado';
      if (!APPOINTMENT_STATUSES.includes(status)) {
        throw new Error('Status de agendamento inválido.');
      }
      if (!byAdmin && status !== 'confirmado') {
        throw new Error('Agendamento novo pelo site entra como confirmado.');
      }
      const origin = byAdmin ? normalizeOrigin(appointment.origin || 'manual') : 'online';

      let price;
      if (byAdmin && appointment.price !== undefined && appointment.price !== null) {
        price = Number(appointment.price);
        if (!Number.isFinite(price) || price < 0) {
          throw new Error('Valor do agendamento inválido.');
        }
      } else {
        const prices = await this.getPrices();
        price = prices[appointment.service] && prices[appointment.service][appointment.size];
        if (price === undefined || price === null) {
          throw new Error(
            'Preço não configurado para esse serviço e porte. Fale com a loja, por favor.',
          );
        }
        price = Number(price);
      }

      if (occupiesSlot(status)) {
        assertDateNotBlocked(settings, appointment.date);
        const counts = await fetchSlotCounts(appointment.date);
        assertSlotHasRoom(counts[appointment.time] || 0, settings.capacity);
      }

      // Defesa em profundidade no modo local: agendamento pelo site
      // nunca nasce vinculado à conta do administrador, mesmo se a
      // página tiver sido aberta com a sessão dele (no site ele
      // navega como visitante). Visitante fica sem conta.
      let linkedUserId = appointment.userId || null;
      let linkedEmail = appointment.email || '';
      if (!byAdmin && linkedUserId && !useSupabase) {
        const owner = read(KEYS.users, []).find((u) => u.id === linkedUserId);
        if (!owner || owner.role === 'admin') {
          linkedUserId = null;
          linkedEmail = '';
        }
      }
      const clean = {
        ...appointment,
        userId: linkedUserId,
        email: linkedEmail,
        breed: appointment.breed || '',
        phone: appointment.phone || '',
        notes: appointment.notes || '',
        cancelReason: appointment.cancelReason || '',
        cancelledAt: appointment.cancelledAt || null,
        rescheduleReason: appointment.rescheduleReason || '',
        status,
        origin,
        price,
      };

      if (useSupabase) {
        // Id gerado aqui e insert SEM .select(): visitante
        // (user_id nulo) pode inserir, mas a policy de select não
        // devolve a linha para ele — com select, o agendamento
        // entraria e a tela mostraria erro mesmo assim. O retorno
        // é montado localmente, no mesmo formato de fromRow.
        const id = uuidV4();
        const { error } = await client.from('appointments').insert({ id, ...toRow(clean) });
        if (error) {
          throw new Error(
            friendlyAppointmentError(
              error,
              'Não foi possível concluir o agendamento.',
              'Esse horário acabou de ser ocupado. Escolha outro, por favor.',
            ),
          );
        }
        const created = {
          id,
          userId: clean.userId,
          email: clean.email,
          petName: clean.petName,
          breed: clean.breed,
          tutorName: clean.tutorName,
          phone: clean.phone,
          service: clean.service,
          size: clean.size,
          date: clean.date,
          time: String(clean.time).slice(0, 5),
          price,
          status,
          origin,
          notes: clean.notes,
          cancelReason: clean.cancelReason,
          cancelledAt: clean.cancelledAt,
          rescheduleReason: clean.rescheduleReason,
          createdAt: new Date().toISOString(),
        };
        if (!byAdmin) {
          await this.createNotification(created);
          await this.notifyOwner(created);
        }
        return created;
      }
      const all = read(KEYS.appointments, []);
      const created = {
        ...clean,
        id: uid(),
        createdAt: new Date().toISOString(),
      };
      all.push(created);
      write(KEYS.appointments, all);
      await syncReminder(created, true, settings);
      if (!byAdmin) {
        await this.createNotification(created);
        await this.notifyOwner(created);
      }
      return clone(created);
    },

    // Atualiza um agendamento (botões do painel e modal de edição).
    // Aceita todos os campos editáveis, inclusive origin. Mover de
    // horário ou voltar a ocupar vaga (reativar cancelado/faltou)
    // respeita data bloqueada e a capacidade do horário de
    // destino, sem contar o próprio agendamento; editar o resto
    // (observação, preço...) não é barrado por lotação que surgiu
    // depois, e avançar o status operacional (chegou, em
    // atendimento, pronto, concluído, faltou) nunca é barrado por
    // vaga — quem já estava no horário continua nele. Mudou data,
    // horário ou status, o lembrete acompanha: recalcula, recria
    // ou cancela (só confirmado mantém lembrete pendente). Edição
    // não gera notificação para o dono — quem avisa é a criação
    // online, o cancelamento pelo cliente e o reagendamento.
    //
    // opts.byClient marca a chamada vinda do cliente (cancelar e
    // reagendar usam por dentro): cliente só cancela a partir de
    // confirmado e não mexe em preço, origem nem status
    // operacional. Sem opts, a chamada é do painel (admin), com as
    // transições de ADMIN_TRANSITIONS. No Supabase quem impõe isso
    // de verdade é o trigger, pela sessão de quem chama.
    async updateAppointment(id, patch, opts = {}) {
      const byClient = Boolean(opts && opts.byClient);
      const before = await fetchAppointment(id);
      if (!before) throw new Error('Agendamento não encontrado.');

      if (patch.origin !== undefined) {
        if (byClient) {
          throw new Error('Pelo site, só dá para cancelar ou reagendar o agendamento.');
        }
        patch = { ...patch, origin: normalizeOrigin(patch.origin) };
      }
      if (byClient && patch.price !== undefined) {
        throw new Error('Pelo site, só dá para cancelar ou reagendar o agendamento.');
      }
      if (patch.status !== undefined && patch.status !== before.status) {
        if (byClient) {
          if (!(before.status === 'confirmado' && patch.status === 'cancelado')) {
            throw new Error(
              'Esse agendamento não pode mais ser alterado por aqui. Fale com a loja, por favor.',
            );
          }
        } else {
          assertStatusTransition(before.status, patch.status);
        }
      }

      // Sair de cancelado limpa motivo e data do cancelamento.
      if (patch.status && patch.status !== 'cancelado') {
        if (patch.cancelReason === undefined) patch = { ...patch, cancelReason: '' };
        if (patch.cancelledAt === undefined) patch = { ...patch, cancelledAt: null };
      }
      const merged = { ...before, ...patch };
      const slotChanged = before.date !== merged.date || before.time !== merged.time;
      const reactivated = !occupiesSlot(before.status) && occupiesSlot(merged.status);
      const statusChanged = before.status !== merged.status;

      if (occupiesSlot(merged.status) && (slotChanged || reactivated)) {
        const settings = await fetchSettings();
        assertDateNotBlocked(settings, merged.date);
        const counts = await fetchSlotCounts(merged.date);
        let others = counts[merged.time] || 0;
        // O próprio agendamento já ocupava esse horário: não conta
        // contra ele mesmo.
        if (
          occupiesSlot(before.status) &&
          before.date === merged.date &&
          before.time === merged.time
        ) {
          others = Math.max(0, others - 1);
        }
        assertSlotHasRoom(others, settings.capacity);
      }

      let updated;
      if (useSupabase) {
        const columns = {
          petName: 'pet_name',
          breed: 'breed',
          tutorName: 'tutor_name',
          phone: 'phone',
          service: 'service',
          size: 'size',
          date: 'date',
          time: 'time',
          price: 'price',
          notes: 'notes',
          status: 'status',
          origin: 'origin',
          cancelReason: 'cancel_reason',
          cancelledAt: 'cancelled_at',
          // O trigger de notificação lê daqui o motivo do
          // reagendamento feito pelo cliente.
          rescheduleReason: 'reschedule_reason',
        };
        const row = {};
        Object.entries(columns).forEach(([field, column]) => {
          if (patch[field] !== undefined) row[column] = patch[field] === '' ? null : patch[field];
        });
        // Aqui o .select() pode ficar: quem atualiza é o dono do
        // agendamento ou o admin, e os dois têm select da linha
        // (visitante nem chega aqui — fetchAppointment não acha o
        // registro para ele). Diferente da criação, onde o retorno
        // é montado localmente.
        const { data, error } = await client
          .from('appointments')
          .update(row)
          .eq('id', id)
          .select()
          .single();
        if (error) {
          throw new Error(
            friendlyAppointmentError(
              error,
              'Não foi possível atualizar o agendamento.',
              'Esse horário já está ocupado por outro agendamento. Escolha outro horário.',
            ),
          );
        }
        updated = fromRow(data);
      } else {
        const all = read(KEYS.appointments, []);
        const found = all.find((a) => a.id === id);
        if (!found) throw new Error('Agendamento não encontrado.');
        found.origin = normalizeOrigin(found.origin);
        Object.assign(found, patch);
        write(KEYS.appointments, all);
        updated = normalizeAppointment(clone(found));
      }

      await syncReminder(updated, slotChanged || statusChanged);
      return updated;
    },

    // Cancelamento de agendamento. Pelo cliente (byClient), o motivo é
    // obrigatório e o dono é avisado na hora (sino do painel + webhook).
    // Pelo painel do admin, não faz sentido notificar ele mesmo.
    // Cancelar libera a vaga no horário para outra pessoa agendar e
    // cancela junto o lembrete pendente (via updateAppointment).
    // Pelo cliente, só a partir de confirmado.
    async cancelAppointment(id, reason, byClient = true) {
      const cleanReason = String(reason || '').trim();
      if (byClient && !cleanReason) {
        throw new Error('Conta pra gente o motivo do cancelamento.');
      }
      if (byClient) {
        // Cliente só cancela confirmado: pet que já chegou (ou está
        // em atendimento/pronto/concluído/faltou) é conversa com a
        // loja, não botão no site. A camada barra aqui, não só a
        // tela escondendo o botão.
        const before = await fetchAppointment(id);
        if (!before) throw new Error('Agendamento não encontrado.');
        if (before.status !== 'confirmado') {
          throw new Error(
            'Esse agendamento não pode mais ser cancelado por aqui. Fale com a loja, por favor.',
          );
        }
      }
      const cancelled = await this.updateAppointment(
        id,
        {
          status: 'cancelado',
          cancelReason: cleanReason,
          cancelledAt: new Date().toISOString(),
        },
        { byClient },
      );
      if (byClient) {
        await this.createNotification(cancelled, 'cancelamento', cleanReason);
        await this.notifyOwner(cancelled, 'cancelamento', cleanReason);
      }
      return cancelled;
    },

    // Reagendamento (só de confirmado — chegou em diante não
    // reagenda pelo site): muda data/hora do MESMO agendamento (não cancela
    // e cria outro, então histórico e código se mantêm). Valida data
    // bloqueada e capacidade do novo horário sem contar ele mesmo,
    // recalcula o lembrete pendente, gera notificação do tipo
    // 'reagendamento' com horário antigo e novo e avisa o dono com
    // mensagem própria. Dia da semana fora do funcionamento quem
    // barra é a tela, que monta a grade; aqui é vaga e bloqueio.
    // Reagendar para o mesmo horário não faz nada e devolve o
    // agendamento como está, sem notificação repetida.
    async rescheduleAppointment(id, { date, time, reason = '' } = {}) {
      const newDate = String(date || '').trim();
      const newTime = String(time || '')
        .trim()
        .slice(0, 5);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate) || !/^\d{2}:\d{2}$/.test(newTime)) {
        throw new Error('Escolha a nova data e o novo horário do reagendamento.');
      }
      const before = await fetchAppointment(id);
      if (!before) throw new Error('Agendamento não encontrado.');
      if (before.status !== 'confirmado') {
        throw new Error('Só é possível reagendar um agendamento confirmado.');
      }
      if (before.date === newDate && before.time === newTime) return before;

      const settings = await fetchSettings();
      assertDateNotBlocked(settings, newDate);
      const counts = await fetchSlotCounts(newDate);
      assertSlotHasRoom(counts[newTime] || 0, settings.capacity);

      // updateAppointment repete as travas, move o registro e
      // recalcula/recria o lembrete para o novo horário. O motivo
      // vai junto no patch (reschedule_reason no banco): é dele que
      // o trigger monta a notificação de reagendamento no Supabase.
      const cleanReason = String(reason || '').trim();
      const updated = await this.updateAppointment(
        id,
        {
          date: newDate,
          time: newTime,
          rescheduleReason: cleanReason,
        },
        { byClient: true },
      );
      const extra = {
        oldDate: before.date,
        oldTime: before.time,
        newDate,
        newTime,
      };
      await this.createNotification(updated, 'reagendamento', cleanReason, extra);
      await this.notifyOwner(updated, 'reagendamento', cleanReason, extra);
      return updated;
    },

    // ---------- notificações para o dono ----------

    // Aviso automático ao dono, sem o cliente fazer nada: monta a
    // mensagem com nome, data e horário e dispara para o webhook
    // configurado em config.js (serviço de WhatsApp da loja). Vale
    // para agendamento novo, cancelamento e reagendamento, cada um
    // com sua mensagem. Sem webhook, o aviso fica registrado no sino
    // do painel. Falha no envio nunca derruba o agendamento, que já
    // está salvo.
    async notifyOwner(appointment, type = 'novo_agendamento', reason = '', extra = {}) {
      const url = (window.BP_CONFIG || {}).OWNER_WEBHOOK_URL;
      if (!url) return;
      const titles = {
        novo_agendamento: 'Novo agendamento na Beautiful Pets!',
        cancelamento: 'Cancelamento na Beautiful Pets!',
        reagendamento: 'Reagendamento na Beautiful Pets!',
      };
      let when;
      if (type === 'reagendamento') {
        when =
          'De: ' +
          dateBr(extra.oldDate || appointment.date) +
          ' às ' +
          (extra.oldTime || appointment.time) +
          '\n' +
          'Para: ' +
          dateBr(extra.newDate || appointment.date) +
          ' às ' +
          (extra.newTime || appointment.time) +
          '\n';
      } else {
        when = 'Data: ' + dateBr(appointment.date) + ' às ' + appointment.time + '\n';
      }
      const message =
        (titles[type] || titles.novo_agendamento) +
        '\n' +
        'Cliente: ' +
        appointment.tutorName +
        '\n' +
        'Pet: ' +
        appointment.petName +
        '\n' +
        'Serviço: ' +
        serviceLabel(appointment.service) +
        ' (porte ' +
        appointment.size +
        ')\n' +
        when +
        'Valor: R$ ' +
        Number(appointment.price).toFixed(2).replace('.', ',') +
        (reason ? '\nMotivo: ' + reason : type === 'cancelamento' ? '\nMotivo: não informado' : '');
      try {
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: (window.BP_CONFIG || {}).OWNER_WHATSAPP || '',
            message,
            type,
            ...extra,
            appointment,
          }),
        });
      } catch (error) {
        // O agendamento já está salvo e o aviso está no painel.
      }
    },

    // Toda vez que um agendamento é criado, nasce uma notificação.
    // É ela que acende o sino no painel do administrador. No
    // reagendamento, extra traz oldDate/oldTime/newDate/newTime para
    // o painel mostrar de onde para onde o horário foi.
    //
    // No Supabase isto é no-op de propósito: quem cria a
    // notificação é um trigger no banco, que infere o tipo do
    // próprio agendamento (insert confirmado = novo_agendamento;
    // update para cancelado por não-admin = cancelamento, com o
    // cancel_reason; update de data/hora por não-admin =
    // reagendamento, com horário antigo/novo e o
    // reschedule_reason). O insert público em notifications foi
    // removido do schema, então tentar inserir daqui só daria erro
    // de RLS. O objeto local continua sendo devolvido, como antes.
    // No modo local, nada muda: a notificação nasce aqui.
    async createNotification(appointment, type = 'novo_agendamento', reason = '', extra = {}) {
      const notification = {
        id: uid(),
        type,
        appointmentId: appointment.id,
        tutorName: appointment.tutorName,
        petName: appointment.petName,
        service: appointment.service,
        date: appointment.date,
        time: appointment.time,
        price: appointment.price,
        reason: reason || '',
        oldDate: extra.oldDate || '',
        oldTime: extra.oldTime || '',
        newDate: extra.newDate || '',
        newTime: extra.newTime || '',
        read: false,
        createdAt: new Date().toISOString(),
      };
      if (useSupabase) return notification; // trigger no banco cria a de verdade
      const all = read(KEYS.notifications, []);
      all.unshift(notification);
      write(KEYS.notifications, all);
      return notification;
    },

    async listNotifications() {
      if (useSupabase) {
        const { data, error } = await client
          .from('notifications')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(50);
        if (error) return [];
        return data.map((row) => ({
          id: row.id,
          type: row.type,
          appointmentId: row.appointment_id,
          tutorName: row.tutor_name,
          petName: row.pet_name,
          service: row.service,
          date: row.date,
          time: String(row.time).slice(0, 5),
          price: Number(row.price),
          reason: row.reason || '',
          oldDate: row.old_date || '',
          oldTime: row.old_time ? String(row.old_time).slice(0, 5) : '',
          newDate: row.new_date || '',
          newTime: row.new_time ? String(row.new_time).slice(0, 5) : '',
          read: row.read,
          createdAt: row.created_at,
        }));
      }
      // Registros antigos não têm os campos de reagendamento.
      return read(KEYS.notifications, []).map((n) => ({
        oldDate: '',
        oldTime: '',
        newDate: '',
        newTime: '',
        ...n,
      }));
    },

    async markNotificationRead(id) {
      if (useSupabase) {
        if (id === 'all') {
          await client.from('notifications').update({ read: true }).eq('read', false);
        } else {
          await client.from('notifications').update({ read: true }).eq('id', id);
        }
        return;
      }
      const all = read(KEYS.notifications, []);
      if (id === 'all') {
        all.forEach((n) => (n.read = true));
      } else {
        const found = all.find((n) => n.id === id);
        if (found) found.read = true;
      }
      write(KEYS.notifications, all);
    },

    // ---------- lembretes ao cliente ----------

    // Todos os lembretes, do mais antigo para o mais novo, já com
    // tutor, pet, telefone, serviço, data e horário do agendamento.
    // status: 'pendente', 'enviado' ou 'cancelado'. No Supabase só o
    // admin lê (RLS); para cliente, volta lista vazia.
    async listReminders() {
      return fetchReminders();
    },

    // Marca um lembrete pendente como enviado agora. Serve para o
    // envio manual pelo painel (dono mandou pelo WhatsApp dele) e é
    // o que processDueReminders chama depois de enviar pelo webhook.
    async markReminderSent(id) {
      return markReminderSentInternal(id);
    },

    // Envia os lembretes vencidos e ainda pendentes pelo webhook de
    // config.js, com mensagem AO CLIENTE (telefone dele, nome, pet,
    // serviço, data e horário) e marca cada um como enviado.
    //
    // Sendo honesto sobre o limite: isto só roda com alguma página
    // do sistema aberta chamando esta função (o painel, por
    // exemplo). Site fechado, ninguém dispara — para o lembrete sair
    // sozinho no horário certo é preciso o backend agendado
    // (Edge Function + pg_cron, esqueleto em
    // supabase/reminders-edge-function.md). Sem webhook configurado,
    // nada é marcado como enviado: fica pendente para envio manual
    // pelo painel. Falha de envio também mantém pendente.
    //
    // Devolve { sent, failed, pending, total }: quantos saíram,
    // quantos falharam, quantos vencidos continuam pendentes e
    // quantos estavam vencidos no total.
    async processDueReminders() {
      const settings = await fetchSettings();
      const now = Date.now();
      const due = (await fetchReminders()).filter(
        (r) => r.status === 'pendente' && new Date(r.sendAt).getTime() <= now,
      );
      const result = { sent: 0, failed: 0, pending: due.length, total: due.length };
      if (!due.length) return result;

      if (!settings.reminderEnabled) {
        return { ...result, reason: 'lembretes_desativados' };
      }
      const url = (window.BP_CONFIG || {}).OWNER_WEBHOOK_URL;
      if (!url) {
        return { ...result, reason: 'webhook_nao_configurado' };
      }

      for (const reminder of due) {
        // Agendamento fora de confirmado (cancelado, faltou, chegou,
        // concluído...) com lembrete ainda pendente
        // (registro antigo, por exemplo) não recebe lembrete.
        if (reminder.appointmentStatus !== 'confirmado') continue;
        const message =
          'Olá, ' +
          reminder.tutorName +
          '! Lembrete da Beautiful Pets: ' +
          reminder.petName +
          ' tem ' +
          serviceLabel(reminder.service) +
          ' agendado para ' +
          dateBr(reminder.date) +
          ' às ' +
          reminder.time +
          '. Te esperamos!';
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              phone: webhookPhone(reminder.phone),
              message,
              type: 'lembrete',
              reminder: { id: reminder.id, sendAt: reminder.sendAt },
              appointment: {
                id: reminder.appointmentId,
                tutorName: reminder.tutorName,
                petName: reminder.petName,
                phone: reminder.phone,
                service: reminder.service,
                size: reminder.size,
                date: reminder.date,
                time: reminder.time,
              },
            }),
          });
          if (response && response.ok === false) {
            throw new Error('Webhook respondeu com erro.');
          }
          await markReminderSentInternal(reminder.id);
          result.sent += 1;
        } catch (error) {
          result.failed += 1;
        }
      }
      result.pending = result.total - result.sent;
      return result;
    },

    // ---------- pets cadastrados do cliente ----------

    // Pets de um usuário, para o cliente não redigitar nome, raça e
    // porte a cada agendamento. No Supabase, RLS garante que cada um
    // só enxerga os próprios (admin enxerga todos).
    async listPets(userId) {
      if (!userId) return [];
      if (useSupabase) {
        const { data, error } = await client
          .from('pets')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: true });
        if (error) throw new Error('Não foi possível carregar os pets.');
        return data.map(fromPetRow);
      }
      return read(KEYS.pets, [])
        .filter((pet) => pet.userId === userId)
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    },

    // Cria ou atualiza um pet. Sem id (ou id desconhecido no modo
    // local), cria; com id existente, atualiza nome, raça, porte e
    // observações, sem trocar o dono. Campos: id, userId, name,
    // breed, size (P/M/G), notes.
    async savePet(pet) {
      const clean = cleanPet(pet);
      const userId = pet && pet.userId;
      if (!userId) throw new Error('Pet precisa estar vinculado a um usuário.');

      // Os .select() daqui (e o do deletePet) podem ficar: pet só
      // existe vinculado a um usuário logado, e o dono — ou o admin —
      // tem select dos próprios pets. Não há caminho de visitante
      // como no agendamento.
      if (useSupabase) {
        const row = {
          user_id: userId,
          name: clean.name,
          breed: clean.breed || null,
          size: clean.size || null,
          notes: clean.notes || null,
          updated_at: new Date().toISOString(),
        };
        const isUuid =
          typeof pet.id === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pet.id);
        if (isUuid) {
          const { data, error } = await client
            .from('pets')
            .update(row)
            .eq('id', pet.id)
            .select()
            .maybeSingle();
          if (error) throw new Error('Não foi possível salvar o pet.');
          if (data) return fromPetRow(data);
          // Id não encontrado (ou de outro dono): cai para criação
          // sem reaproveitar o id, para não colidir nem sequestrar
          // o registro de outra pessoa.
        }
        const { data, error } = await client.from('pets').insert(row).select().single();
        if (error) throw new Error('Não foi possível salvar o pet.');
        return fromPetRow(data);
      }

      const all = read(KEYS.pets, []);
      const now = new Date().toISOString();
      const existing = pet.id ? all.find((item) => item.id === pet.id) : null;
      if (existing) {
        Object.assign(existing, clean, { updatedAt: now });
        write(KEYS.pets, all);
        return clone(existing);
      }
      const created = {
        id: pet.id || uid(),
        userId,
        ...clean,
        createdAt: now,
        updatedAt: now,
      };
      all.push(created);
      write(KEYS.pets, all);
      return clone(created);
    },

    // Apaga um pet cadastrado. Devolve true se apagou, false se não
    // existia (ou não era do usuário, no Supabase).
    async deletePet(id) {
      if (useSupabase) {
        const { data, error } = await client.from('pets').delete().eq('id', id).select();
        if (error) throw new Error('Não foi possível excluir o pet.');
        return Array.isArray(data) && data.length > 0;
      }
      const all = read(KEYS.pets, []);
      const remaining = all.filter((pet) => pet.id !== id);
      if (remaining.length === all.length) return false;
      write(KEYS.pets, remaining);
      return true;
    },

    // Esqueci minha senha: o Supabase manda o e-mail com o link
    // que volta para pages/nova-senha.html já com sessão de
    // recuperação. A resposta é a mesma exista ou não a conta,
    // para ninguém descobrir quais e-mails têm cadastro.
    async requestPasswordReset(email) {
      email = email.trim().toLowerCase();
      if (!useSupabase) {
        throw new Error('Redefinir a senha só funciona com o banco conectado.');
      }
      const redirectTo = new URL('nova-senha.html', location.href).href;
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) {
        throw new Error('Não foi possível enviar o e-mail agora. Tente de novo em instantes.');
      }
    },

    // Nova senha a partir do link de recuperação (sessão aberta
    // pelo retorno do e-mail).
    async updatePassword(password) {
      if (!useSupabase) {
        throw new Error('Redefinir a senha só funciona com o banco conectado.');
      }
      const { error } = await client.auth.updateUser({ password });
      if (error) {
        throw new Error(
          /password/i.test(error.message || '')
            ? 'A senha não atende aos requisitos. Escolha uma senha mais forte.'
            : 'Não foi possível trocar a senha. Peça um novo link e tente outra vez.',
        );
      }
    },

    async registerUser({ name, email, password, phone }) {
      email = email.trim().toLowerCase();
      if (useSupabase) {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          // Nome e telefone também nos metadados do Auth: se o
          // perfil só puder nascer depois da confirmação do e-mail,
          // os dados do cadastro não se perdem no caminho.
          options: {
            data: { name, phone: phone || '' },
            // O link do e-mail volta para a tela que avisa, com
            // todas as letras, que a confirmação deu certo.
            emailRedirectTo: new URL('email-confirmado.html', location.href).href,
          },
        });
        if (error) {
          throw new Error(
            /already registered|already exists/i.test(error.message || '')
              ? 'Já existe uma conta com esse e-mail. Tente entrar.'
              : /password/i.test(error.message || '')
                ? 'A senha não atende aos requisitos. Escolha uma senha mais forte.'
                : 'Não foi possível criar a conta. Confira os dados.',
          );
        }
        // Com a confirmação de e-mail ligada, cadastrar um e-mail que
        // já tem conta não dá erro: volta um usuário sem identidade
        // nenhuma. Sem este corte, a tela diria para confirmar um
        // e-mail que nunca vai chegar.
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          throw new Error('Já existe uma conta com esse e-mail. Tente entrar.');
        }

        // Perfil via upsert: se um trigger já criou a linha, atualiza;
        // se não criou, insere. Insert puro quebraria no primeiro caso.
        let profileError = null;
        if (data.user) {
          const result = await client.from('profiles').upsert(
            {
              id: data.user.id,
              name,
              email,
              phone: phone || null,
              role: 'cliente',
              status: 'ativo',
            },
            { onConflict: 'id' },
          );
          profileError = result.error;
        }

        // Sem session, a confirmação de e-mail está ligada: a conta
        // existe, mas entrar agora só falharia. Avisa para confirmar
        // e entrar depois — sem tentar o login. (Se o upsert acima
        // foi barrado pelo RLS por ainda não haver sessão, o perfil
        // nasce no primeiro salvamento em updateProfile, que também
        // é upsert.)
        if (!data.session) {
          throw new Error(
            'Conta criada! Enviamos um e-mail de confirmação para ' +
              email +
              '. Confirme o e-mail e depois entre com sua senha.',
          );
        }
        if (profileError || !data.user) {
          // Conta criada e sessão aberta, mas o perfil não salvou:
          // encerra a sessão para a tela não ficar num meio-termo e
          // orienta o caminho de volta (entrar e completar o perfil).
          await client.auth.signOut().catch(() => {});
          throw new Error(
            'Sua conta foi criada, mas não foi possível salvar seu perfil agora. ' +
              'Entre com seu e-mail e senha e complete seus dados no perfil.',
          );
        }
        const profile = await supabaseProfile(data.user.id, data.user.email, data.user);
        if (profile.status !== 'ativo') {
          await client.auth.signOut();
          throw new Error(BLOCKED_MESSAGE);
        }
        return rememberHeaderUser(profile);
      }
      const users = read(KEYS.users, []);
      if (users.some((u) => u.email === email)) {
        throw new Error('Já existe uma conta com esse e-mail. Tente entrar.');
      }
      const user = {
        id: uid(),
        name,
        email,
        phone: phone || '',
        role: 'cliente',
        status: 'ativo',
        // Mesmo registro que o trigger grava no banco real:
        // aceite carimbado na criação, com a versão vigente.
        termsAcceptedAt: new Date().toISOString(),
        termsVersion: TERMS_VERSION,
        createdAt: new Date().toISOString(),
        passwordHash: hashPassword(password),
      };
      users.push(user);
      write(KEYS.users, users);
      write(KEYS.session, user.id);
      return rememberHeaderUser(publicUser(user));
    },

    async login(email, password) {
      email = email.trim().toLowerCase();
      if (useSupabase) {
        const { data, error } = await client.auth.signInWithPassword({
          email,
          password,
        });
        if (error) {
          throw new Error(
            /email not confirmed/i.test(error.message || '')
              ? 'Seu e-mail ainda não foi confirmado. Abra o link que enviamos para ' +
                  email +
                  ' e depois entre.'
              : 'E-mail ou senha incorretos.',
          );
        }
        const profile = await supabaseProfile(data.user.id, data.user.email, data.user);
        if (profile.status !== 'ativo') {
          await client.auth.signOut();
          throw new Error(BLOCKED_MESSAGE);
        }
        return rememberHeaderUser(profile);
      }
      const user = read(KEYS.users, []).find((u) => u.email === email);
      if (!user || user.passwordHash !== hashPassword(password)) {
        throw new Error('E-mail ou senha incorretos.');
      }
      if ((user.status || 'ativo') !== 'ativo') {
        throw new Error(BLOCKED_MESSAGE);
      }
      write(KEYS.session, user.id);
      return rememberHeaderUser(publicUser(user));
    },

    // Entrar com o Google (OAuth do Supabase). O navegador sai
    // para o Google e volta para pages/conta.html na mesma
    // origem; lá o supabase-js captura a sessão da URL e o
    // currentUser cria o perfil na primeira vez, se faltar.
    // A URL de retorno precisa estar liberada no Supabase
    // (Authentication > URL Configuration) e o provedor Google
    // ligado com as credenciais do Google Cloud.
    async loginWithGoogle() {
      if (!useSupabase) {
        throw new Error(
          'Entrar com o Google só funciona com o banco conectado. ' +
            'No modo demonstração, entre com e-mail e senha.',
        );
      }
      const redirectTo = new URL('conta.html', window.location.href).href;
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo },
      });
      if (error) {
        throw new Error(
          'Não foi possível entrar com o Google agora. Tente de novo ou use e-mail e senha.',
        );
      }
    },

    // Salva os dados do perfil (nome, telefone e endereço). O e-mail
    // é o login e não muda por aqui. Só PROFILE_FIELDS passa: o
    // registro de aceite dos termos fica fora de propósito, editar
    // o perfil nunca altera data nem versão do aceite.
    async updateProfile(patch) {
      const clean = {};
      PROFILE_FIELDS.forEach((field) => {
        if (patch[field] !== undefined) clean[field] = String(patch[field]).trim();
      });
      if (useSupabase) {
        const { data: auth } = await client.auth.getUser();
        if (!auth.user) throw new Error('Faça login para salvar seus dados.');
        // Upsert, não update: se a linha do perfil não existe
        // (cadastro com confirmação de e-mail, em que o perfil não
        // pôde nascer junto), salvar aqui recria o perfil em vez de
        // atualizar zero linhas em silêncio. Role e status ficam de
        // fora de propósito: quem define é o banco (padrão cliente/
        // ativo na criação) e salvar o perfil nunca pode reativar
        // uma conta bloqueada pelo admin.
        const { error } = await client
          .from('profiles')
          .upsert({ id: auth.user.id, email: auth.user.email, ...clean }, { onConflict: 'id' });
        if (error) throw new Error('Não foi possível salvar seus dados.');
        return rememberHeaderUser(await supabaseProfile(auth.user.id, auth.user.email, auth.user));
      }
      const id = read(KEYS.session, null);
      const users = read(KEYS.users, []);
      const user = users.find((u) => u.id === id);
      if (!user || (user.status || 'ativo') !== 'ativo')
        throw new Error('Faça login para salvar seus dados.');
      Object.assign(user, clean);
      write(KEYS.users, users);
      return rememberHeaderUser(publicUser(user));
    },

    // Resgate de agendamento feito como visitante: vincula à conta
    // logada os agendamentos sem dono com o mesmo e-mail confirmado.
    // Falha aqui nunca quebra o perfil (ex.: migration ainda não
    // rodada no banco): devolve 0 e a lista abre normal.
    async claimGuestAppointments() {
      if (useSupabase) {
        try {
          const { data, error } = await client.rpc('claim_guest_appointments');
          if (error) return 0;
          return Number(data) || 0;
        } catch (e) {
          return 0;
        }
      }
      const user = await this.currentUser();
      if (!user || !user.email) return 0;
      const all = read(KEYS.appointments, []);
      let total = 0;
      all.forEach((a) => {
        if (!a.userId && a.email && a.email.trim().toLowerCase() === user.email.trim().toLowerCase()) {
          a.userId = user.id;
          total += 1;
        }
      });
      if (total) write(KEYS.appointments, all);
      return total;
    },

    // Resgate manual pelo código da tela de sucesso + telefone
    // informado no agendamento. Devolve true se vinculou.
    async claimAppointmentByCode(code, phone) {
      if (useSupabase) {
        const { data, error } = await client.rpc('claim_appointment_by_code', {
          codigo: code,
          telefone: phone,
        });
        if (error) throw new Error('Não foi possível resgatar agora. Tente de novo em instantes.');
        return data === true;
      }
      const user = await this.currentUser();
      if (!user) return false;
      const cleanCode = String(code || '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
      const digits = String(phone || '').replace(/\D/g, '');
      if (cleanCode.length < 8 || digits.length < 10) return false;
      const all = read(KEYS.appointments, []);
      let found = false;
      all.forEach((a) => {
        if (
          !a.userId &&
          String(a.id).replace(/-/g, '').toLowerCase().startsWith(cleanCode) &&
          String(a.phone || '').replace(/\D/g, '') === digits
        ) {
          a.userId = user.id;
          found = true;
        }
      });
      if (found) write(KEYS.appointments, all);
      return found;
    },

    async logout() {
      if (useSupabase) await client.auth.signOut();
      localStorage.removeItem(KEYS.session);
      rememberHeaderUser(null);
    },

    async currentUser() {
      if (useSupabase) {
        const { data } = await client.auth.getUser();
        if (!data.user) {
          rememberHeaderUser(null);
          return null;
        }
        const profile = await supabaseProfile(data.user.id, data.user.email, data.user);
        // Bloqueado/excluído pelo admin: a sessão deixa de valer no site.
        if (profile.status !== 'ativo') {
          await client.auth.signOut();
          rememberHeaderUser(null);
          return null;
        }
        return rememberHeaderUser(profile);
      }
      const id = read(KEYS.session, null);
      if (!id) {
        rememberHeaderUser(null);
        return null;
      }
      const user = read(KEYS.users, []).find((u) => u.id === id) || null;
      if (!user || (user.status || 'ativo') !== 'ativo') {
        localStorage.removeItem(KEYS.session);
        rememberHeaderUser(null);
        return null;
      }
      return rememberHeaderUser(publicUser(user));
    },

    // ---------- gestão de usuários (painel do administrador) ----------

    // Todos os usuários registrados, inclusive bloqueados e excluídos:
    // quem filtra é a tela. Exclusão aqui é lógica (status), nunca
    // apaga o registro nem os agendamentos da pessoa. É a única
    // leitura que traz adminNotes (observação interna do dono):
    // no modo local ela mora no registro do usuário, mas
    // publicUser só a expõe aqui; no Supabase ela mora na tabela
    // admin_client_notes, com RLS só para admin — profiles é lido
    // pelo próprio cliente, então a nota nunca fica lá.
    async listUsers() {
      if (useSupabase) {
        const { data, error } = await client
          .from('profiles')
          .select('*')
          .order('created_at', { ascending: true });
        if (error) throw new Error('Não foi possível carregar os usuários.');
        // Notas do dono: se a tabela ainda não existir no banco
        // (schema novo não rodado), a lista abre sem notas em vez
        // de quebrar a tela de usuários inteira.
        const notesByUser = {};
        const notesResult = await client.from('admin_client_notes').select('user_id, notes');
        if (!notesResult.error && Array.isArray(notesResult.data)) {
          notesResult.data.forEach((row) => {
            notesByUser[row.user_id] = row.notes || '';
          });
        }
        return data.map((row) => ({
          id: row.id,
          name: row.name || '',
          email: row.email || '',
          phone: row.phone || '',
          cep: row.cep || '',
          street: row.street || '',
          number: row.number || '',
          complement: row.complement || '',
          neighborhood: row.neighborhood || '',
          city: row.city || '',
          role: row.role || 'cliente',
          status: row.status || 'ativo',
          adminNotes: notesByUser[row.id] || '',
          createdAt: row.created_at || null,
        }));
      }
      return read(KEYS.users, [])
        .map((user) => publicUser(user, { includeAdminNotes: true }))
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    },

    // O admin edita os dados de um usuário (nome, telefone, endereço),
    // muda o status dele ('ativo', 'bloqueado' ou 'excluido') e grava
    // adminNotes, a observação interna do dono sobre o cliente (só
    // admin lê/escreve; nunca volta para o cliente em currentUser,
    // login ou perfil). Bloquear ou excluir não apaga nada do
    // banco — só impede o acesso, e dá para desbloquear/restaurar
    // depois. Devolve o usuário já com adminNotes, como listUsers.
    async updateUserByAdmin(id, patch) {
      const clean = {};
      PROFILE_FIELDS.forEach((field) => {
        if (patch[field] !== undefined) clean[field] = String(patch[field]).trim();
      });
      if (patch.status !== undefined) {
        if (!['ativo', 'bloqueado', 'excluido'].includes(patch.status)) {
          throw new Error('Status de usuário inválido.');
        }
        clean.status = patch.status;
      }
      const hasAdminNotes = patch.adminNotes !== undefined;
      const adminNotes = hasAdminNotes ? String(patch.adminNotes || '') : undefined;
      if (useSupabase) {
        let data = null;
        if (Object.keys(clean).length) {
          // .select() mantido: quem executa é o admin, que tem select
          // de todos os perfis.
          const result = await client.from('profiles').update(clean).eq('id', id).select().single();
          if (result.error) throw new Error('Não foi possível atualizar o usuário.');
          data = result.data;
        } else {
          const result = await client.from('profiles').select('*').eq('id', id).single();
          if (result.error || !result.data) throw new Error('Usuário não encontrado.');
          data = result.data;
        }
        let savedNotes = '';
        if (hasAdminNotes) {
          // Nota vazia apaga a linha: sem observação, sem registro.
          const notesResult = adminNotes.trim()
            ? await client
                .from('admin_client_notes')
                .upsert(
                  { user_id: id, notes: adminNotes, updated_at: new Date().toISOString() },
                  { onConflict: 'user_id' },
                )
            : await client.from('admin_client_notes').delete().eq('user_id', id);
          if (notesResult.error) {
            throw new Error('Não foi possível salvar a observação do cliente.');
          }
          savedNotes = adminNotes;
        } else {
          const notesResult = await client
            .from('admin_client_notes')
            .select('notes')
            .eq('user_id', id)
            .maybeSingle();
          if (!notesResult.error && notesResult.data) savedNotes = notesResult.data.notes || '';
        }
        return {
          id: data.id,
          name: data.name || '',
          email: data.email || '',
          phone: data.phone || '',
          cep: data.cep || '',
          street: data.street || '',
          number: data.number || '',
          complement: data.complement || '',
          neighborhood: data.neighborhood || '',
          city: data.city || '',
          role: data.role || 'cliente',
          status: data.status || 'ativo',
          adminNotes: savedNotes,
          createdAt: data.created_at || null,
        };
      }
      const users = read(KEYS.users, []);
      const user = users.find((u) => u.id === id);
      if (!user) throw new Error('Usuário não encontrado.');
      Object.assign(user, clean);
      if (hasAdminNotes) user.adminNotes = adminNotes;
      write(KEYS.users, users);
      return publicUser(user, { includeAdminNotes: true });
    },
  };

  // Sistema indisponível: nenhuma operação lê ou grava dado local
  // fingindo ser real. Toda chamada da API recusa com a mesma
  // mensagem, e um aviso fixo no topo da página orienta o cliente
  // a chamar a loja no WhatsApp (vale para login, agendar, conta
  // e painel, sem tela presa em "carregando" sem explicação).
  if (unavailable) {
    Object.keys(window.BPDB).forEach((key) => {
      if (typeof window.BPDB[key] === 'function') {
        window.BPDB[key] = async () => {
          throw new Error(unavailableMessage);
        };
      }
    });
    const showUnavailableBanner = () => {
      if (!document.body || document.getElementById('bpUnavailableBanner')) return;
      const banner = document.createElement('div');
      banner.id = 'bpUnavailableBanner';
      banner.setAttribute('role', 'alert');
      banner.style.cssText =
        'background:#9b2226;color:#fff;font-weight:700;text-align:center;' +
        'padding:14px 20px;font-size:16px;line-height:1.45;position:relative;z-index:60;';
      banner.append(document.createTextNode(unavailableMessage + ' '));
      const link = document.createElement('a');
      link.href = 'https://wa.me/' + whatsappDigits;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Abrir o WhatsApp da loja';
      link.style.cssText = 'color:#FFD166;text-decoration:underline;';
      banner.append(link);
      document.body.prepend(banner);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', showUnavailableBanner);
    } else {
      showUnavailableBanner();
    }
  }
})();
