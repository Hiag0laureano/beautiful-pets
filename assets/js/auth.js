// Login e cadastro do cliente. Administrador cai no painel,
// cliente cai na área dele.

(function () {
  const $ = (id) => document.getElementById(id);
  let mode = 'login';

  function setMode(next) {
    mode = next;
    const registering = mode === 'register';
    $('nameField').classList.toggle('hidden', !registering);
    $('phoneField').classList.toggle('hidden', !registering);
    $('forgotRow').classList.toggle('hidden', registering);
    $('authSubmit').textContent = registering ? 'Criar conta' : 'Entrar';
    $('tabLogin').style.background = registering ? 'transparent' : 'var(--butter)';
    $('tabRegister').style.background = registering ? 'var(--butter)' : 'transparent';
    $('authError').classList.add('hidden');
  }

  $('tabLogin').addEventListener('click', () => setMode('login'));
  $('tabRegister').addEventListener('click', () => setMode('register'));
  // Convite pós-agendamento chega com ?modo=cadastro e já abre
  // na aba de criar conta.
  setMode(new URLSearchParams(location.search).get('modo') === 'cadastro' ? 'register' : 'login');

  // A caixa com o acesso de demonstração só aparece no modo local.
  if (BPDB.mode === 'local') $('demoBox').classList.remove('hidden');

  // Entrar com o Google: visível nas duas abas. Em caso de
  // sucesso o navegador sai para o Google e volta logado em
  // conta.html; aqui só tratamos o erro de nem conseguir sair
  // (provedor desligado, modo demonstração...).
  $('googleBtn').addEventListener('click', async () => {
    const button = $('googleBtn');
    const label = $('googleLabel');
    const errorBox = $('authError');
    errorBox.classList.add('hidden');
    button.disabled = true;
    label.textContent = 'Redirecionando para o Google...';
    try {
      await BPDB.loginWithGoogle();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
      button.disabled = false;
      label.textContent = 'Entrar com o Google';
    }
  });

  // Esqueci minha senha: usa o e-mail já digitado no formulário
  // e manda o link de redefinição. A mensagem é a mesma exista
  // ou não conta com esse e-mail.
  $('forgotBtn').addEventListener('click', async () => {
    const email = $('emailInput').value.trim();
    const errorBox = $('authError');
    const infoBox = $('authInfo');
    errorBox.classList.add('hidden');
    infoBox.classList.add('hidden');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorBox.textContent = 'Digite seu e-mail no campo acima e toque em "Esqueci minha senha".';
      errorBox.classList.remove('hidden');
      $('emailInput').focus();
      return;
    }
    const button = $('forgotBtn');
    button.disabled = true;
    button.textContent = 'Enviando...';
    try {
      await BPDB.requestPasswordReset(email);
      infoBox.textContent =
        'Se existir uma conta com ' +
        email +
        ', enviamos um link para redefinir a senha. Confira sua caixa de entrada e o spam.';
      infoBox.classList.remove('hidden');
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    } finally {
      button.disabled = false;
      button.textContent = 'Esqueci minha senha';
    }
  });

  $('authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('emailInput').value.trim();
    const password = $('passwordInput').value;
    const errorBox = $('authError');
    errorBox.classList.add('hidden');

    const fail = (message) => {
      errorBox.textContent = message;
      errorBox.classList.remove('hidden');
    };

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return fail('Confira o e-mail, parece incompleto.');
    if (password.length < 6) return fail('A senha precisa de pelo menos 6 caracteres.');
    if (mode === 'register' && !$('nameInput').value.trim())
      return fail('Conta pra gente o seu nome.');

    const button = $('authSubmit');
    button.disabled = true;
    button.textContent = 'Um instante...';

    try {
      const user =
        mode === 'register'
          ? await BPDB.registerUser({
              name: $('nameInput').value.trim(),
              email,
              password,
              phone: $('phoneInput').value.trim(),
            })
          : await BPDB.login(email, password);
      window.location.href = user.role === 'admin' ? 'admin.html' : 'conta.html';
    } catch (error) {
      fail(error.message);
      button.disabled = false;
      button.textContent = mode === 'register' ? 'Criar conta' : 'Entrar';
    }
  });
})();
