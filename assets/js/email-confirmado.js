// Retorno do link de confirmação de e-mail. O Supabase volta
// com a sessão na URL (ou com erro, se o link expirou). A tela
// diz com todas as letras se confirmou ou não.

(function () {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(location.search);
  const errorDescription =
    params.get('error_description') || query.get('error_description') || '';

  const show = (id) => {
    ['confirmChecking', 'confirmOk', 'confirmError'].forEach((box) =>
      $(box).classList.toggle('hidden', box !== id),
    );
  };

  if (errorDescription) {
    show('confirmError');
    return;
  }

  // Dá um instante para o supabase-js capturar a sessão da URL
  // e então confere se há usuário logado.
  setTimeout(async () => {
    const user = await BPDB.currentUser().catch(() => null);
    if (user) {
      const firstName = (user.name || '').trim().split(' ')[0];
      if (firstName) $('confirmName').textContent = ', ' + firstName;
      show('confirmOk');
    } else {
      show('confirmError');
    }
  }, 600);
})();
