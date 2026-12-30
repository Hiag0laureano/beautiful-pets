// Acessibilidade dos modais do site e do painel: foco preso dentro
// do diálogo enquanto ele está aberto e foco devolvido a quem abriu
// quando fecha. O papel de diálogo (role="dialog" aria-modal) fica
// no HTML de cada modal; aqui só cuidamos do teclado.
(function () {
  const returnFocus = new WeakMap();
  // Nem todo navegador foca o botão ao clicar (Safari, por exemplo):
  // guardamos o último elemento clicado para devolver o foco a ele.
  let lastActivator = null;
  document.addEventListener(
    'click',
    (event) => {
      const el = event.target.closest && event.target.closest('a, button, [tabindex]');
      if (el) lastActivator = el;
    },
    true,
  );
  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
    'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function isVisible(el) {
    if (el.closest('[hidden]')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  function focusables(backdrop) {
    return [...backdrop.querySelectorAll(FOCUSABLE)].filter(isVisible);
  }

  // Um único ouvinte para todos os modais: Tab circula dentro do
  // diálogo aberto em vez de escapar para a página atrás dele.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const open = [...document.querySelectorAll('[role="dialog"]')].find(isVisible);
    if (!open) return;
    const items = focusables(open);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (!open.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  });

  window.BPModal = {
    // Mostra o backdrop e leva o foco para dentro (elemento pedido
    // ou primeiro focável), guardando quem tinha o foco antes.
    open(backdrop, focusTarget) {
      if (!backdrop) return;
      const active = document.activeElement;
      returnFocus.set(backdrop, active && active !== document.body ? active : lastActivator);
      backdrop.hidden = false;
      const target = focusTarget || focusables(backdrop)[0];
      if (target) target.focus();
    },
    // Esconde e devolve o foco ao botão que abriu o modal.
    close(backdrop) {
      if (!backdrop) return;
      backdrop.hidden = true;
      const back = returnFocus.get(backdrop);
      returnFocus.delete(backdrop);
      if (back && document.contains(back) && typeof back.focus === 'function') back.focus();
    },
  };
})();
