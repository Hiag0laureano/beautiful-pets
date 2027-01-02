// Smoke test dos fluxos principais com jsdom: home, página pública
// (cabeçalho sem Supabase), agendar, conta e painel. Roda com
// `npm run test:smoke` depois do `npm install`. Não acessa rede:
// scripts externos (fontes, GSAP, supabase-js) são ignorados e o
// sistema roda no modo demonstração (localStorage), que só existe
// em localhost sem as chaves reais — por isso o config.js é
// esvaziado ao carregar, exceto no teste do modo indisponível.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name, condition) {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}`);
  if (!condition) failures++;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(40);
  }
  return fn();
}

function loadPage(file, { width = 1280, keepRealKeys = false } = {}) {
  const html = readFileSync(join(root, file), 'utf8');
  const errors = [];
  const dom = new JSDOM(html, {
    url: `http://localhost/${file}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  window.addEventListener('error', (event) => errors.push(event.message));
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  window.IntersectionObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(el) {
      this.callback([{ isIntersecting: true, target: el }]);
    }
    unobserve() {}
    disconnect() {}
  };
  window.HTMLCanvasElement.prototype.getContext = () => ({
    clearRect() {},
    drawImage() {},
  });
  window.HTMLElement.prototype.scrollIntoView = function () {};
  window.scrollTo = () => {};
  window.alert = () => errors.push('alert nativo chamado');
  window.confirm = () => {
    errors.push('confirm nativo chamado');
    return false;
  };
  window.Image = class {
    set src(value) {
      this._src = value;
      this.complete = true;
      this.naturalWidth = 960;
      this.naturalHeight = 540;
      queueMicrotask(() => this.onload && this.onload());
    }
    get src() {
      return this._src;
    }
  };
  const scripts = [...window.document.querySelectorAll('script[src]')]
    .map((script) => script.getAttribute('src'))
    .filter((src) => !src.startsWith('http'))
    .map((src) => src.split('?')[0].replace(/^\.\.\//, ''));
  const run = (src) => {
    window.eval(readFileSync(join(root, src), 'utf8'));
    // Sem as chaves reais, localhost cai no modo demonstração.
    if (!keepRealKeys && src.endsWith('config.js') && window.BP_CONFIG) {
      window.BP_CONFIG.SUPABASE_URL = '';
      window.BP_CONFIG.SUPABASE_ANON_KEY = '';
    }
  };
  return { dom, window, errors, scripts, run };
}

// --- home (desktop e celular escolhem sequências diferentes) ---
for (const [label, width, dir] of [
  ['desktop', 1280, 'assets/img/frames/'],
  ['celular', 390, 'assets/img/frames-mobile/'],
]) {
  const page = loadPage('index.html', { width });
  const loaded = [];
  const OriginalImage = page.window.Image;
  page.window.Image = class extends OriginalImage {
    set src(value) {
      loaded.push(value);
      super.src = value;
    }
  };
  // Tabela alterada no painel (preço fora do padrão): a home tem
  // que anunciar o valor da tabela, não um número fixo no HTML.
  page.window.localStorage.setItem('bp_seeded', '1');
  page.window.localStorage.setItem(
    'bp_prices',
    JSON.stringify({
      banho: { P: 52, M: 67, G: 88 },
      tosa: { P: 58, M: 73, G: 94 },
      combo: { P: 91, M: 119, G: 151 },
    }),
  );
  let heroTop = 0;
  const drawnFrames = [];
  if (label === 'desktop') {
    const section = page.window.document.getElementById('homeScroll');
    Object.defineProperty(section, 'offsetHeight', { value: 1520, configurable: true });
    section.getBoundingClientRect = () => ({ top: heroTop, bottom: heroTop + 1520 });
    page.window.HTMLCanvasElement.prototype.getContext = () => ({
      clearRect() {},
      drawImage(image) {
        drawnFrames.push(image._src);
      },
    });
  }
  page.scripts.forEach(page.run);
  await wait(150);
  if (label === 'desktop') {
    const { document } = page.window;
    check(
      'home desktop: nasce dormindo no topo',
      drawnFrames.at(-1)?.endsWith('frame_001.webp') &&
        document.getElementById('scrollProgress').style.transform === 'scaleX(0)' &&
        document.getElementById('scrollHint').style.opacity === '1' &&
        document.getElementById('heroText').style.opacity === '1',
    );
    heroTop = -752; // fim do trecho pinado (1520 - 768)
    page.window.dispatchEvent(new page.window.Event('scroll'));
    await until(() => drawnFrames.at(-1)?.endsWith('frame_146.webp'));
    check(
      'home desktop: fim acorda e esmaece o texto',
      drawnFrames.at(-1)?.endsWith('frame_146.webp') &&
        document.getElementById('heroText').style.opacity === '0',
    );
    heroTop = 0;
    page.window.dispatchEvent(new page.window.Event('scroll'));
    await wait(80);
    check(
      'home desktop: voltar ao topo dorme de novo',
      drawnFrames.at(-1)?.endsWith('frame_001.webp') &&
        document.getElementById('scrollProgress').style.transform === 'scaleX(0)' &&
        document.getElementById('scrollHint').style.opacity === '1' &&
        document.getElementById('heroText').style.opacity === '1',
    );
  }
  check(
    `home ${label}: frames de ${dir}`,
    loaded.length > 0 && loaded.every((s) => s.startsWith(dir)),
  );
  check(
    `home ${label}: preço dinâmico da tabela`,
    page.window.document.querySelector('[data-price-value="banho"]')?.textContent.includes('52'),
  );
  check(`home ${label}: sem erros`, page.errors.length === 0);
}

// --- página pública: cabeçalho lê o resumo da sessão, sem BPDB ---
{
  const page = loadPage('pages/servicos.html');
  page.window.localStorage.setItem(
    'bp_header_user',
    JSON.stringify({ firstName: 'Maria', role: 'cliente' }),
  );
  page.window.localStorage.setItem('bp_seeded', '1');
  page.window.localStorage.setItem(
    'bp_prices',
    JSON.stringify({
      banho: { P: 52, M: 67, G: 88 },
      tosa: { P: 58, M: 73, G: 94 },
      combo: { P: 91, M: 119, G: 151 },
    }),
  );
  const publicRest = page.scripts.filter((s) => !s.endsWith('config.js') && !s.endsWith('db.js'));
  page.run('assets/js/config.js');
  page.run('assets/js/db.js');
  await page.window.BPDB.registerUser({
    name: 'Maria Teste',
    email: 'maria@publica.com',
    password: 'teste123',
    phone: '(11) 98276-1679',
  });
  publicRest.forEach(page.run);
  await wait(80);
  const link = page.window.document.querySelector('a[data-auth-link]');
  check('pública: "Olá, Maria" com sessão conferida', link && link.textContent === 'Olá, Maria');
  const menuBtn = page.window.document.getElementById('menuBtn');
  menuBtn.click();
  check(
    'pública: menu mobile aria-expanded',
    menuBtn.getAttribute('aria-expanded') === 'true' &&
      !page.window.document.getElementById('mobileMenu').classList.contains('hidden'),
  );
  const reveal = page.window.document.querySelector('.reveal');
  check('pública: reveal via IntersectionObserver', reveal.classList.contains('revealed'));
  check(
    'serviços: preços por porte dinâmicos',
    page.window.document.querySelector('[data-price-size="combo:G"]')?.textContent.includes('151'),
  );
  check('pública: sem erros', page.errors.length === 0);
}

// --- agendar: fluxo completo até a tela de sucesso ---
{
  const page = loadPage('pages/agendar.html');
  const bookingRest = page.scripts.filter(
    (s) => !s.endsWith('config.js') && !s.endsWith('db.js') && !s.endsWith('phone-mask.js'),
  );
  page.run('assets/js/phone-mask.js');
  page.run('assets/js/config.js');
  page.run('assets/js/db.js');
  // Sessão do administrador aberta (no site ele vê "Entrar"): o
  // agendamento tem que nascer de visitante, sem vínculo com ele.
  await page.window.BPDB.login('admin@beautifulpets.com.br', 'admin123');
  bookingRest.forEach(page.run);
  const { document } = page.window;
  await until(() => document.querySelector('[data-price-from]')?.textContent.includes('R$'));
  document.querySelector('#serviceOptions [data-service="banho"]').click();
  document.querySelector('#sizeOptions [data-size="P"]').click();
  // próxima data em dia de atendimento (seg–sáb)
  const date = new Date();
  do date.setDate(date.getDate() + 1);
  while (date.getDay() === 0);
  const iso = date.toISOString().slice(0, 10);
  const dateInput = document.getElementById('dateInput');
  dateInput.value = iso;
  dateInput.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  const gotChips = await until(
    () => document.querySelectorAll('#timeGrid .time-chip:not([disabled])').length > 0,
  );
  check('agendar: grade de horários carregou', gotChips);
  document.querySelector('#timeGrid .time-chip:not([disabled])').click();
  document.getElementById('petName').value = 'Teste';
  document.getElementById('tutorName').value = 'Maria Teste';
  document.getElementById('phone').value = '(11) 98276-1679';
  document
    .getElementById('bookingForm')
    .dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  await wait(60);
  check(
    'agendar: modal de conferência abre',
    document.getElementById('confirmModal').hidden === false,
  );
  check(
    'agendar: foco vai para confirmar',
    document.activeElement === document.getElementById('confirmSendBtn'),
  );
  document.getElementById('confirmSendBtn').click();
  const success = await until(
    () => !document.getElementById('successBox').classList.contains('hidden'),
  );
  check('agendar: sucesso após confirmar', success);
  const created = JSON.parse(page.window.localStorage.getItem('bp_appointments') || '[]').find(
    (a) => a.petName === 'Teste',
  );
  check(
    'agendar: visitante/admin sem vínculo de conta',
    created && created.userId === null && created.email === '',
  );
  check(
    'agendar: preço gravado é o do popup',
    created && document.getElementById('successSummary').textContent.includes('40'),
  );
  check('agendar: sem erros', page.errors.length === 0);
}

// --- conta: cliente logado vê pets/agendamentos, loading some ---
{
  const page = loadPage('pages/conta.html');
  const [config, db, ...rest] = page.scripts.filter((s) => !s.endsWith('phone-mask.js'));
  page.run('assets/js/phone-mask.js');
  page.run(config);
  page.run(db);
  await page.window.BPDB.registerUser({
    name: 'Maria Teste',
    email: 'maria@teste.com',
    password: 'teste123',
    phone: '(11) 98276-1679',
  });
  const me = await page.window.BPDB.currentUser();
  const future = new Date();
  future.setDate(future.getDate() + 5);
  const past = new Date();
  past.setDate(past.getDate() - 5);
  const iso = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await page.window.BPDB.createAppointment({
    userId: me.id,
    email: me.email,
    petName: 'Futuro',
    tutorName: me.name,
    phone: me.phone,
    service: 'banho',
    size: 'P',
    date: iso(future),
    time: '10:00',
    status: 'confirmado',
    origin: 'online',
  });
  await page.window.BPDB.createAppointment(
    {
      userId: me.id,
      email: me.email,
      petName: 'Passado',
      tutorName: me.name,
      phone: me.phone,
      service: 'banho',
      size: 'P',
      date: iso(past),
      time: '10:00',
      status: 'concluído',
      origin: 'online',
      price: 40,
    },
    { admin: true },
  );
  rest.forEach(page.run);
  const { document } = page.window;
  const loaded = await until(
    () =>
      document.getElementById('petsLoading').classList.contains('hidden') &&
      document.getElementById('appointmentsLoading').classList.contains('hidden'),
  );
  check(
    'conta: próximos por padrão, passado fora',
    document.getElementById('appointmentsTitle').textContent === 'Próximos agendamentos' &&
      document.getElementById('appointmentsList').textContent.includes('Futuro') &&
      !document.getElementById('appointmentsList').textContent.includes('Passado'),
  );
  check('conta: loadings somem após carregar', loaded);
  check(
    'conta: estado vazio de pets aparece',
    !document.getElementById('petsEmpty').classList.contains('hidden'),
  );
  check('conta: sem erros', page.errors.length === 0);
}

// --- painel: admin, tabelas, sino, modal e toast sem alert nativo ---
{
  const page = loadPage('pages/admin.html');
  const rest = page.scripts.filter(
    (s) => !s.endsWith('config.js') && !s.endsWith('db.js') && !s.endsWith('phone-mask.js'),
  );
  page.run('assets/js/phone-mask.js');
  page.run('assets/js/config.js');
  page.run('assets/js/db.js');
  await page.window.BPDB.login('admin@beautifulpets.com.br', 'admin123');
  rest.forEach(page.run);
  const { document } = page.window;
  const loaded = await until(
    () =>
      document.getElementById('todayLoading').hidden &&
      document.querySelectorAll('#todayTable tr').length > 0,
  );
  check('admin: tabela de hoje carregou e loading sumiu', loaded);
  const bell = document.getElementById('bellBtn');
  bell.click();
  await wait(80);
  check(
    'admin: sino aria-expanded',
    bell.getAttribute('aria-expanded') === 'true' && !document.getElementById('notifPanel').hidden,
  );
  bell.click();
  const editBtn = document.querySelector('#todayTable [data-edit]');
  editBtn.click();
  await wait(80);
  check(
    'admin: modal de edição abre com foco dentro',
    document.querySelector('.modal-backdrop:not([hidden])') !== null &&
      document.activeElement === document.getElementById('editPetName'),
  );
  // Tab no último focável circula de volta para o primeiro do modal
  const focusables = [
    ...document.querySelectorAll(
      '.modal-backdrop:not([hidden]) button, .modal-backdrop:not([hidden]) input, .modal-backdrop:not([hidden]) select, .modal-backdrop:not([hidden]) textarea',
    ),
  ];
  focusables[focusables.length - 1].focus();
  document.dispatchEvent(
    new page.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
  );
  check('admin: Tab preso dentro do modal', document.activeElement === focusables[0]);
  document.dispatchEvent(
    new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  await wait(40);
  check('admin: Escape fecha e devolve o foco', document.activeElement === editBtn);
  check('admin: configurações fora da visão geral', document.getElementById('openTime') === null);
  check(
    'admin: menu tem Configurações e busca global',
    document.querySelector('.sidebar nav a[href="admin-configuracoes.html"]') !== null &&
      document.getElementById('globalSearch') !== null,
  );
  check('admin: sem alert/confirm nativos nem erros', page.errors.length === 0);
}

// --- configurações: página própria, salvando com toast sem alert ---
{
  const page = loadPage('pages/admin-configuracoes.html');
  const rest = page.scripts.filter(
    (s) => !s.endsWith('config.js') && !s.endsWith('db.js') && !s.endsWith('phone-mask.js'),
  );
  page.run('assets/js/phone-mask.js');
  page.run('assets/js/config.js');
  page.run('assets/js/db.js');
  await page.window.BPDB.login('admin@beautifulpets.com.br', 'admin123');
  rest.forEach(page.run);
  const { document } = page.window;
  const loaded = await until(() => document.querySelectorAll('#daysRow input').length === 7);
  check('configurações: horários/dias carregaram', loaded);
  check(
    'configurações: item ativo no menu e sino presente',
    document.querySelector('.sidebar nav a.active')?.getAttribute('href') ===
      'admin-configuracoes.html' && document.getElementById('bellBtn') !== null,
  );
  // salvar sem nenhum dia: toast, não alert
  document.querySelectorAll('#daysRow input:checked').forEach((input) => (input.checked = false));
  document.getElementById('saveSettingsBtn').click();
  await wait(60);
  check(
    'configurações: erro vira toast próprio',
    document.querySelector('.admin-toast.show') !== null,
  );
  check('configurações: sem alert/confirm nativos nem erros', page.errors.length === 0);
}

// --- aceite dos termos: cadastro carimba, edição não mexe ---
{
  const page = loadPage('pages/login.html');
  page.run('assets/js/config.js');
  page.run('assets/js/db.js');
  const created = await page.window.BPDB.registerUser({
    name: 'Maria Aceite',
    email: 'maria@aceite.com',
    password: 'teste123',
    phone: '(11) 98276-1679',
  });
  check(
    'aceite: cadastro grava data/hora e versão dos termos',
    Boolean(created.termsAcceptedAt) &&
      !Number.isNaN(Date.parse(created.termsAcceptedAt)) &&
      created.termsVersion === '2027-01-01',
  );
  const stored = JSON.parse(page.window.localStorage.getItem('bp_users') || '[]').find(
    (u) => u.email === 'maria@aceite.com',
  );
  check(
    'aceite: registro fica salvo no perfil',
    stored &&
      stored.termsAcceptedAt === created.termsAcceptedAt &&
      stored.termsVersion === '2027-01-01',
  );
  const edited = await page.window.BPDB.updateProfile({
    name: 'Maria Aceite Editada',
    termsAcceptedAt: '2000-01-01T00:00:00.000Z',
    termsVersion: '1999-01-01',
  });
  check(
    'aceite: editar o perfil não altera o registro',
    edited.name === 'Maria Aceite Editada' &&
      edited.termsAcceptedAt === created.termsAcceptedAt &&
      edited.termsVersion === '2027-01-01',
  );
  // Conta antiga (seed, sem o campo): continua sem registro,
  // nada de aceite retroativo fabricado.
  await page.window.BPDB.logout();
  await page.window.BPDB.login('admin@beautifulpets.com.br', 'admin123');
  const admin = await page.window.BPDB.currentUser();
  check(
    'aceite: conta antiga segue sem registro (null)',
    admin.termsAcceptedAt === null && admin.termsVersion === null,
  );
  check('aceite: sem erros', page.errors.length === 0);
}

// --- indisponível: chaves reais sem a biblioteca nunca vira demo ---
{
  const page = loadPage('pages/login.html', { keepRealKeys: true });
  page.scripts.forEach(page.run);
  await wait(80);
  const { document } = page.window;
  check('indisponível: modo não é demo', page.window.BPDB.mode === 'indisponivel');
  check(
    'indisponível: aviso com WhatsApp no topo',
    document.getElementById('bpUnavailableBanner')?.textContent.includes('98276-1679'),
  );
  check('indisponível: sem caixa de demonstração', document.getElementById('demoBox') === null);
  let recusou = false;
  try {
    await page.window.BPDB.createAppointment({ petName: 'Teste' });
  } catch (error) {
    recusou = /indisponível/.test(error.message);
  }
  check('indisponível: agendar recusa em vez de salvar local', recusou);
  check(
    'indisponível: nada gravado no navegador',
    page.window.localStorage.getItem('bp_appointments') === null,
  );
  check('login: links de termos e privacidade', Boolean(
    document.querySelector('a[href="termos.html"]') &&
      document.querySelector('a[href="privacidade.html"]'),
  ));
}

console.log(failures ? `\n${failures} falha(s)` : '\nTudo certo.');
process.exit(failures ? 1 : 0);
