// Nova senha a partir do link de recuperação enviado por e-mail.
// O retorno do Supabase abre uma sessão temporária nesta página;
// sem sessão, o link expirou ou já foi usado.

(function () {
  const $ = (id) => document.getElementById(id);
  const errorBox = $('resetError');
  const infoBox = $('resetInfo');

  const fail = (message) => {
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
  };

  $('resetForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.classList.add('hidden');
    infoBox.classList.add('hidden');

    const password = $('newPasswordInput').value;
    const confirm = $('confirmPasswordInput').value;
    if (password.length < 6) return fail('A senha precisa de pelo menos 6 caracteres.');
    if (password !== confirm) return fail('As senhas não conferem. Digite a mesma senha nos dois campos.');

    const button = $('resetSubmit');
    button.disabled = true;
    button.textContent = 'Um instante...';
    try {
      await BPDB.updatePassword(password);
      infoBox.textContent = 'Senha trocada! Redirecionando para a sua conta...';
      infoBox.classList.remove('hidden');
      setTimeout(() => {
        window.location.href = 'conta.html';
      }, 1200);
    } catch (error) {
      fail(error.message);
      button.disabled = false;
      button.textContent = 'Salvar nova senha';
    }
  });
})();
