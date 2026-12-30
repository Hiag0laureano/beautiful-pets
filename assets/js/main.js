// Beautiful Pets — comportamentos compartilhados entre as páginas.
// Menu mobile, animações de entrada (reveal) ao rolar a página e o
// botão de perfil do cabeçalho. Não depende do Supabase: páginas
// públicas não carregam a biblioteca de dados só para saber o nome
// de quem está logado (ver updateAuthLinks).

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

if (prefersReducedMotion) {
  document.documentElement.classList.add('no-motion');
}

// Menu mobile, com aria-expanded acompanhando o estado.
const menuButton = document.getElementById('menuBtn');
const mobileMenu = document.getElementById('mobileMenu');

function setMobileMenu(open) {
  if (!menuButton || !mobileMenu) return;
  mobileMenu.classList.toggle('hidden', !open);
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
}

if (menuButton && mobileMenu) {
  menuButton.addEventListener('click', () => {
    setMobileMenu(mobileMenu.classList.contains('hidden'));
  });
  // Escolheu um destino: fecha o menu (âncora na mesma página inclusa).
  mobileMenu.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => setMobileMenu(false));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !mobileMenu.classList.contains('hidden')) {
      setMobileMenu(false);
      menuButton.focus();
    }
  });
  // Voltou pelo navegador (bfcache): menu sempre fechado.
  window.addEventListener('pageshow', () => setMobileMenu(false));
}

// Elementos com .reveal entram em cena quando aparecem na tela.
// data-reveal define a direção (left, right ou pop) e data-delay o atraso,
// usado para criar o efeito cascata nos grupos de cards.
//
// Só a home carrega GSAP (pin/scrub do hero); nas páginas internas o
// reveal é IntersectionObserver + transição CSS (.io-reveals), sem
// biblioteca nenhuma. Se o GSAP estiver presente, ele manda, para a
// transição CSS não brigar com a animação dele.
const revealItems = document.querySelectorAll('.reveal');

if (prefersReducedMotion) {
  revealItems.forEach((item) => {
    item.style.opacity = 1;
    item.style.transform = 'none';
  });
} else if (window.gsap && window.ScrollTrigger) {
  gsap.registerPlugin(ScrollTrigger);
  revealItems.forEach((item) => {
    gsap.to(item, {
      opacity: 1,
      x: 0,
      y: 0,
      scale: 1,
      duration: 1.05,
      delay: parseFloat(item.dataset.delay || 0),
      ease: 'back.out(1.4)',
      scrollTrigger: { trigger: item, start: 'top 90%' },
    });
  });
} else if ('IntersectionObserver' in window) {
  document.documentElement.classList.add('io-reveals');
  const revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const item = entry.target;
        item.style.transitionDelay = `${parseFloat(item.dataset.delay || 0)}s`;
        item.classList.add('revealed');
        revealObserver.unobserve(item);
      });
    },
    { rootMargin: '0px 0px -10% 0px', threshold: 0.05 },
  );
  revealItems.forEach((item) => revealObserver.observe(item));
} else {
  revealItems.forEach((item) => {
    item.style.opacity = 1;
    item.style.transform = 'none';
  });
}

// Rede de segurança: se alguma animação não disparar, o conteúdo
// aparece mesmo assim em vez de ficar invisível.
window.addEventListener('load', () => {
  if (window.ScrollTrigger) ScrollTrigger.refresh();
  setTimeout(() => {
    document.querySelectorAll('.reveal').forEach((item) => {
      const rect = item.getBoundingClientRect();
      const inView = rect.top < window.innerHeight && rect.bottom > 0;
      if (inView && getComputedStyle(item).opacity === '0') {
        item.style.opacity = 1;
        item.style.transform = 'none';
      }
    });
  }, 2500);
});

// Botão de perfil: com um CLIENTE logado, o "Entrar" do cabeçalho e do
// menu mobile vira "Olá, <nome>" (ou "Perfil") e leva para a página de
// perfil. Sessão de administrador não mostra saudação no site: o dono
// navega como visitante e o botão continua "Entrar".
//
// Como as páginas públicas não carregam supabase-js nem a camada de
// dados, quem responde aqui é um resumo leve da sessão que o db.js
// guarda no localStorage ao entrar/cadastrar/atualizar o perfil
// (primeiro nome + role, nada sensível). Sem resumo, tenta ler a
// sessão que o próprio supabase-js guardou; se não der para saber,
// degrada para "Entrar". Nas páginas com dados (agendar, conta,
// login), o BPDB confere de verdade e corrige o resumo.
const HEADER_USER_KEY = 'bp_header_user';

function readHeaderHint() {
  try {
    const hint = JSON.parse(localStorage.getItem(HEADER_USER_KEY) || 'null');
    if (hint && hint.role) return hint;
  } catch (error) {
    // resumo corrompido: ignora e tenta a sessão do supabase-js
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!/^sb-.+-auth-token$/.test(key || '')) continue;
      const session = JSON.parse(localStorage.getItem(key) || 'null');
      const user = session && (session.user || (session.currentSession || {}).user);
      if (!user) continue;
      const meta = user.user_metadata || {};
      const firstName = String(meta.full_name || meta.name || '')
        .trim()
        .split(' ')[0];
      // Role não mora na sessão do Auth; sem o resumo do db.js, trata
      // como cliente (admin que nunca passou por página com dados
      // depois do login veria "Olá" — o próximo login corrige).
      return { firstName, role: 'cliente' };
    }
  } catch (error) {
    // storage indisponível: cabeçalho fica como visitante
  }
  return null;
}

function paintAuthLinks(user) {
  const inPages = window.location.pathname.includes('/pages/');
  const loginHref = inPages ? 'login.html' : 'pages/login.html';
  const contaHref = inPages ? 'conta.html' : 'pages/conta.html';
  // Marca os links de autenticação na primeira passada para conseguir
  // achá-los de novo depois que viraram "Olá, <nome>".
  document.querySelectorAll('a[href$="login.html"], a[href$="conta.html"], a[href$="admin.html"]').forEach((link) => {
    const t = link.textContent.trim();
    if (t === 'Entrar' || t.startsWith('Olá,') || t === 'Meu perfil') link.dataset.authLink = '1';
  });
  const links = document.querySelectorAll('a[data-auth-link]');
  links.forEach((link) => {
    if (!user) {
      link.href = loginHref;
      link.textContent = 'Entrar';
      link.classList.remove('auth-logged');
    } else {
      link.href = user.role === 'admin' ? (inPages ? 'admin.html' : 'pages/admin.html') : contaHref;
      link.textContent = user.firstName ? `Olá, ${user.firstName}` : 'Meu perfil';
      link.classList.add('auth-logged');
    }
  });
}

async function updateAuthLinks() {
  const hint = readHeaderHint();
  if (hint) paintAuthLinks(hint);
  // Página com camada de dados: confere a sessão de verdade (conta
  // bloqueada/excluída perde a saudação aqui também).
  if (!window.BPDB) return;
  try {
    const user = await BPDB.currentUser();
    if (user) {
      paintAuthLinks({ firstName: (user.name || '').trim().split(' ')[0], role: user.role });
    } else if (!readHeaderHint() && !document.querySelector('a[data-auth-link].auth-logged')) {
      paintAuthLinks(null);
    }
  } catch (error) {
    // mantém o que o resumo local já pintou
  }
}

window.updateAuthLinks = updateAuthLinks;
updateAuthLinks();
setTimeout(updateAuthLinks, 800);
setTimeout(updateAuthLinks, 2500); setTimeout(updateAuthLinks, 5000); setTimeout(updateAuthLinks, 9000);
window.addEventListener('focus', updateAuthLinks);
document.addEventListener('click', (e) => { if (e.target.closest('#menuBtn')) updateAuthLinks(); });
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  // Página restaurada do cache: menu mobile fechado e cabeçalho
  // revalidado, para nenhum estado velho capturar clique ou sessão.
  setMobileMenu(false);
  updateAuthLinks();
});

// Olhinho de mostrar/ocultar senha em todo campo de senha do site.
document.querySelectorAll('input[type="password"]').forEach((input) => {
  const wrap = document.createElement('div');
  wrap.className = 'password-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'password-eye';
  button.setAttribute('aria-label', 'Mostrar senha');
  button.setAttribute('aria-pressed', 'false');
  button.innerHTML =
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  button.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    button.setAttribute('aria-label', showing ? 'Mostrar senha' : 'Ocultar senha');
    button.setAttribute('aria-pressed', String(!showing));
    button.classList.toggle('is-showing', !showing);
    input.focus();
  });
  wrap.appendChild(button);
});
