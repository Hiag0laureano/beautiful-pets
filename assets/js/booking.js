// Página de agendamento do cliente.
// O preço vem da tabela (BPDB.getPrices) e muda ao vivo conforme
// serviço + porte. A grade de horários respeita a capacidade
// configurada pelo dono (listSlotCounts) e as datas bloqueadas
// pontuais (feriado, férias...), que aparecem com o motivo.
// Cliente logado com pet cadastrado escolhe em "Meus pets" e
// nome, raça e porte já vêm preenchidos.

(function () {
  const state = { service: null, size: null, date: null, time: null };
  let prices = null;
  let settings = null;
  let user = null;

  const $ = (id) => document.getElementById(id);
  const money = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const SIZE_LABEL = {
    P: 'Pequeno (até 10 kg)',
    M: 'Médio (10–25 kg)',
    G: 'Grande (acima de 25 kg)',
  };

  function currentPrice() {
    if (!prices || !state.service || !state.size) return null;
    return prices[state.service][state.size];
  }

  // Resumo da barra fixa inferior: acompanha o cliente durante toda a
  // rolagem, então ele nunca precisa subir a página para confirmar.
  function renderSummary() {
    const parts = [];
    if (state.service) parts.push(BPDB.SERVICES[state.service]);
    if (state.size) parts.push('porte ' + SIZE_LABEL[state.size].split(' (')[0].toLowerCase());
    if (state.date) {
      parts.push(
        new Date(state.date + 'T12:00:00').toLocaleDateString('pt-BR', {
          weekday: 'short',
          day: '2-digit',
          month: '2-digit',
        }),
      );
    }
    if (state.time) parts.push('às ' + state.time);
    $('barSummary').textContent = parts.length
      ? parts.join(' · ')
      : 'Escolha o serviço e o porte para ver o valor';
    const price = currentPrice();
    $('barPrice').textContent = price === null ? 'R$ —' : money(price);
  }

  function selectGroup(containerId, attr, key) {
    $(containerId)
      .querySelectorAll('.option-card')
      .forEach((card) => {
        card.addEventListener('click', () => {
          $(containerId)
            .querySelectorAll('.option-card')
            .forEach((c) => c.classList.remove('selected'));
          card.classList.add('selected');
          state[key] = card.dataset[attr];
          renderSummary();
        });
      });
  }

  // Marca o porte nos cartões (ou limpa a escolha, com null).
  // Usado pelo seletor "Meus pets" para preencher o porte sozinho.
  function applySize(size) {
    $('sizeOptions')
      .querySelectorAll('.option-card')
      .forEach((card) => card.classList.toggle('selected', card.dataset.size === size));
    state.size = size || null;
    renderSummary();
  }

  // Seletor "Meus pets": só para cliente logado com pet cadastrado.
  // Escolher um pet preenche nome, raça e porte; "Outro pet" limpa
  // os campos para digitar um pet novo na mão, como sempre foi.
  // Sem login ou sem pets, o seletor nem aparece.
  let myPets = [];

  async function loadMyPets() {
    if (!user || user.role === 'admin') return;
    try {
      myPets = await BPDB.listPets(user.id);
    } catch (error) {
      return; // sem a lista, o formulário manual continua valendo
    }
    if (!myPets.length) return;

    const select = $('petSelect');
    const other = document.createElement('option');
    other.value = 'outro';
    other.textContent = 'Outro pet';
    select.appendChild(other);
    myPets.forEach((pet) => {
      const option = document.createElement('option');
      option.value = pet.id;
      option.textContent =
        pet.name + (pet.breed ? ` · ${pet.breed}` : '') + (pet.size ? ` · porte ${pet.size}` : '');
      select.appendChild(option);
    });
    $('myPetsWrap').classList.remove('hidden');
  }

  // Data que não aceita agendamento: bloqueio pontual do dono
  // (feriado, férias, obra — com o motivo, quando houver) ou dia da
  // semana fora do funcionamento. Devolve a mensagem para o cliente,
  // ou null se a data está liberada.
  function dateProblem(value) {
    const blocked = (settings.blockedDates || []).find((entry) => entry.date === value);
    if (blocked) {
      return (
        'Nesse dia a loja está fechada' +
        (blocked.reason ? ` (${blocked.reason})` : '') +
        '. Escolha outra data, por favor.'
      );
    }
    if (!settings.days.includes(new Date(value + 'T12:00:00').getDay())) {
      return 'Nesse dia a loja não atende. Escolha outra data.';
    }
    return null;
  }

  const TIME_HINT_DEFAULT = 'Escolha uma data para ver os horários livres.';
  const TIME_HINT_CLOSED =
    'Nesse dia não há horários. Escolha outra data para ver os horários livres.';

  // O token evita que uma grade antiga (troca rápida de data)
  // sobrescreva a grade da data escolhida por último.
  let timesToken = 0;

  async function renderTimes() {
    const token = ++timesToken;
    const grid = $('timeGrid');
    grid.innerHTML = '';
    state.time = null;
    renderSummary();
    if (!state.date) return;
    $('timeHint').textContent = 'Carregando horários...';

    // Relê as configurações: o dono pode ter bloqueado a data ou
    // mudado a capacidade com a página já aberta.
    settings = await BPDB.getSettings();
    if (token !== timesToken) return;

    const problem = dateProblem(state.date);
    if (problem) {
      $('dateWarning').textContent = problem;
      $('dateWarning').classList.remove('hidden');
      state.date = null;
      $('timeHint').textContent = TIME_HINT_CLOSED;
      renderSummary();
      return;
    }
    $('dateWarning').classList.add('hidden');

    const counts = await BPDB.listSlotCounts(state.date);
    if (token !== timesToken) return;
    const capacity = settings.capacity || 1;

    const today = new Date();
    const isToday =
      state.date ===
      `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    // Grade gerada a partir dos horários configurados pelo dono no painel.
    // Horário só desabilita quando lota: com capacidade maior que 1,
    // o chip mostra quantas vagas ainda restam.
    const [openH, openM] = settings.openTime.split(':').map(Number);
    const [closeH, closeM] = settings.closeTime.split(':').map(Number);
    const startMin = openH * 60 + openM;
    const endMin = closeH * 60 + closeM;
    for (let minute = startMin; minute <= endMin; minute += settings.intervalMin) {
      const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      const past = isToday && minute <= today.getHours() * 60 + today.getMinutes();
      const remaining = capacity - (counts[time] || 0);
      const full = remaining <= 0;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'time-chip';
      chip.disabled = full || past;
      chip.title = past
        ? 'Horário já passou'
        : full
          ? capacity > 1
            ? 'Horário lotado'
            : 'Horário ocupado'
          : capacity > 1
            ? `${remaining} ${remaining === 1 ? 'vaga restante' : 'vagas restantes'}`
            : '';
      const label = document.createElement('span');
      label.textContent = time;
      chip.appendChild(label);
      if (capacity > 1 && !past) {
        const vagas = document.createElement('small');
        vagas.textContent = full ? 'lotado' : remaining === 1 ? '1 vaga' : `${remaining} vagas`;
        chip.appendChild(vagas);
      }
      chip.addEventListener('click', () => {
        grid.querySelectorAll('.time-chip').forEach((c) => c.classList.remove('selected'));
        chip.classList.add('selected');
        state.time = time;
        renderSummary();
      });
      grid.appendChild(chip);
    }
    $('timeHint').textContent =
      capacity > 1
        ? 'Horários riscados estão lotados ou já passaram. Embaixo de cada horário, quantas vagas restam.'
        : 'Horários riscados já estão ocupados ou já passaram.';
  }

  function showError(message) {
    const box = $('formError');
    box.textContent = message;
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function init() {
    // Sistema indisponível: aviso visível e confirmar desligado,
    // para ninguém preencher tudo e só descobrir no fim.
    if (BPDB.unavailable) {
      showError(BPDB.unavailableMessage);
      $('barSubmitBtn').disabled = true;
      $('timeHint').textContent = 'Agendamento online indisponível no momento.';
      renderSummary();
      return;
    }
    prices = await BPDB.getPrices();
    settings = await BPDB.getSettings();
    document.querySelectorAll('[data-price-from]').forEach((el) => {
      const service = el.dataset.priceFrom;
      el.textContent = `a partir de ${money(prices[service].P)}`;
    });

    user = await BPDB.currentUser();
    // Pré-preenche só para cliente logado. Conta de administrador
    // testando o agendamento não joga nome nenhum no formulário.
    if (user && user.role !== 'admin') {
      $('tutorName').value = user.name || '';
      $('phone').value = user.phone ? formatPhone(user.phone) : '';
      // Logado: confirmação vai para o e-mail da conta, sem edição aqui.
      $('email').value = user.email || '';
      $('email').readOnly = true;
    }

    selectGroup('serviceOptions', 'service', 'service');
    selectGroup('sizeOptions', 'size', 'size');

    const dateInput = $('dateInput');
    const today = new Date();
    dateInput.min = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    dateInput.addEventListener('change', () => {
      const value = dateInput.value;
      // Data bloqueada ou fora do funcionamento: aviso com o motivo
      // e nenhum horário oferecido.
      const problem = value ? dateProblem(value) : null;
      $('dateWarning').textContent = problem || '';
      $('dateWarning').classList.toggle('hidden', !problem);
      state.date = problem ? null : value || null;
      if (!state.date) {
        $('timeGrid').innerHTML = '';
        state.time = null;
        // Data fechada mantém a explicação na tela; só volta ao
        // convite padrão quando o campo é limpo de verdade.
        $('timeHint').textContent = problem ? TIME_HINT_CLOSED : TIME_HINT_DEFAULT;
      }
      renderTimes();
      renderSummary();
    });

    $('petSelect').addEventListener('change', (event) => {
      const pet = myPets.find((item) => item.id === event.target.value);
      if (!pet) {
        // "Outro pet": limpa para digitar o pet novo manualmente.
        $('petName').value = '';
        $('breed').value = '';
        applySize(null);
        return;
      }
      $('petName').value = pet.name || '';
      $('breed').value = pet.breed || '';
      applySize(pet.size || null);
    });

    await loadMyPets();
    renderSummary();
  }

  // Coleta e valida os dados do formulário. Devolve null (já mostrando
  // o erro) se faltar alguma coisa.
  function collectBooking() {
    const petName = $('petName').value.trim();
    const tutorName = $('tutorName').value.trim();
    const phone = $('phone').value.trim();
    const email = $('email').value.trim().toLowerCase();

    if (!state.service) return (showError('Escolha o serviço para continuar.'), null);
    if (!state.size) return (showError('Escolha o porte do pet.'), null);
    if (!state.date) return (showError('Escolha uma data de atendimento.'), null);
    if (!state.time) return (showError('Escolha um horário livre.'), null);
    if (!petName) return (showError('Conta pra gente o nome do pet.'), null);
    if (!tutorName) return (showError('Falta o seu nome.'), null);
    if (phone.replace(/\D/g, '').length < 10)
      return (showError('Confira o WhatsApp: precisa ter DDD e número.'), null);
    // E-mail é opcional para visitante, mas se preencher tem que
    // ser válido: é para ele que vai a confirmação e é por ele
    // que o agendamento aparece no perfil depois do cadastro.
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return (showError('Confira o e-mail: parece que falta alguma parte dele.'), null);

    return {
      petName,
      breed: $('breed').value.trim(),
      tutorName,
      phone,
      email,
      notes: $('notes').value.trim(),
    };
  }

  const escapeHtml = (value) =>
    String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  // Popup de conferência: mostra o resumo completo antes de enviar,
  // para o cliente corrigir qualquer dado sem perder o que preencheu.
  let pendingBooking = null;

  async function openConfirmModal(data) {
    // Relê a tabela antes de mostrar o popup: o valor conferido
    // aqui é o que será gravado (conferido de novo no envio).
    prices = await BPDB.getPrices();
    renderSummary();
    pendingBooking = { ...data, price: currentPrice() };
    const detail = (label, value, wide) => `
      <div class="rounded-2xl px-4 py-3 ${wide ? 'col-span-2' : ''}" style="background: var(--cream)">
        <dt class="text-xs font-extrabold uppercase tracking-wide opacity-60">${label}</dt>
        <dd class="font-extrabold mt-1">${escapeHtml(value)}</dd>
      </div>`;
    const dateLong = new Date(state.date + 'T12:00:00').toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    $('confirmSummary').innerHTML =
      detail('Pet', data.petName) +
      (data.breed ? detail('Raça', data.breed) : '') +
      detail('Tutor', data.tutorName) +
      detail('WhatsApp', data.phone) +
      (data.email ? detail('E-mail', data.email) : '') +
      detail('Serviço', BPDB.SERVICES[state.service]) +
      detail('Porte', SIZE_LABEL[state.size]) +
      detail(
        'Data e horário',
        `${dateLong.charAt(0).toUpperCase() + dateLong.slice(1)} às ${state.time}`,
        true,
      ) +
      (data.notes ? detail('Observação', data.notes, true) : '');
    // E-mail vazio (visitante): avisa sem bloquear — ele pode
    // voltar e preencher ou confirmar assim mesmo e resgatar
    // depois com o código + telefone.
    $('confirmEmailWarning').hidden = Boolean(data.email);
    $('confirmPrice').textContent = money(pendingBooking.price);
    BPModal.open($('confirmModal'), $('confirmSendBtn'));
  }

  function closeConfirmModal() {
    BPModal.close($('confirmModal'));
    pendingBooking = null;
  }

  $('confirmBackBtn').addEventListener('click', closeConfirmModal);
  $('confirmModal').addEventListener('click', (event) => {
    if (event.target === $('confirmModal')) closeConfirmModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('confirmModal').hidden) closeConfirmModal();
  });

  $('bookingForm').addEventListener('submit', (event) => {
    event.preventDefault();
    $('formError').classList.add('hidden');
    const data = collectBooking();
    if (data) openConfirmModal(data).catch((error) => showError(error.message));
  });

  $('confirmSendBtn').addEventListener('click', async () => {
    if (!pendingBooking) return;
    const { petName, breed, tutorName, phone, email, notes, price: confirmedPrice } = pendingBooking;

    const buttons = [$('barSubmitBtn'), $('confirmSendBtn')];
    buttons.forEach((button) => {
      button.disabled = true;
      button.textContent = 'Agendando...';
    });

    try {
      // Trava de horário: reconfere na confirmação, com as
      // configurações frescas. Data bloqueada no meio do caminho e
      // horário que lotou (atingiu a capacidade) barram aqui, com a
      // grade atualizada para o cliente escolher outro.
      settings = await BPDB.getSettings();
      // Se a tabela mudou entre o popup e o clique, não grava com
      // valor diferente do conferido: atualiza e pede nova conferência.
      prices = await BPDB.getPrices();
      if (currentPrice() !== confirmedPrice) {
        closeConfirmModal();
        renderSummary();
        showError(
          'O valor desse serviço acabou de ser atualizado. Confira o novo total e confirme de novo, por favor.',
        );
        return;
      }
      const problem = dateProblem(state.date);
      if (problem) {
        closeConfirmModal();
        showError(problem);
        renderTimes();
        return;
      }
      const countsNow = await BPDB.listSlotCounts(state.date);
      if ((countsNow[state.time] || 0) >= (settings.capacity || 1)) {
        closeConfirmModal();
        showError(
          settings.capacity > 1
            ? 'Esse horário acabou de lotar. Escolha outro, por favor.'
            : 'Esse horário acabou de ser ocupado. Escolha outro, por favor.',
        );
        renderTimes();
        return;
      }
      // Sessão relida na hora de gravar: só CLIENTE logado vincula
      // a conta. Visitante fica sem vínculo e sessão de
      // administrador (que no site navega como visitante, com o
      // botão "Entrar") nunca vira dono do agendamento.
      const sessionUser = await BPDB.currentUser().catch(() => null);
      const linkedClient = sessionUser && sessionUser.role !== 'admin' ? sessionUser : null;
      user = sessionUser;
      const created = await BPDB.createAppointment({
        userId: linkedClient ? linkedClient.id : null,
        // Visitante: vale o e-mail digitado no passo 4 (pode ser
        // vazio). Logado: sempre o e-mail da conta.
        email: linkedClient ? linkedClient.email : email,
        petName,
        breed,
        tutorName,
        phone,
        service: state.service,
        size: state.size,
        date: state.date,
        time: state.time,
        price: confirmedPrice,
        status: 'confirmado',
        origin: 'online',
        notes,
      });

      closeConfirmModal();
      // Tela de sucesso limpa: sai título, formulário e barra fixa,
      // entra só o cartão de confirmação com os detalhes em grade.
      $('bookingHeader').classList.add('hidden');
      $('bookingForm').classList.add('hidden');
      $('bookingBar').classList.add('hidden');
      $('successCode').textContent = created.id.toUpperCase();
      const detail = (label, value) => `
        <div class="rounded-2xl px-4 py-3" style="background: var(--cream)">
          <dt class="text-xs font-extrabold uppercase tracking-wide opacity-60">${label}</dt>
          <dd class="font-extrabold mt-1">${escapeHtml(value)}</dd>
        </div>`;
      $('successSummary').innerHTML =
        detail('Pet', petName) +
        detail('Serviço', BPDB.SERVICES[state.service]) +
        detail('Porte', SIZE_LABEL[state.size]) +
        detail(
          'Data',
          new Date(state.date + 'T12:00:00').toLocaleDateString('pt-BR', {
            weekday: 'short',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
          }),
        ) +
        detail('Horário', state.time) +
        detail('Total no local', money(created.price)) +
        (created.email ? detail('E-mail', created.email) : '');
      // Quem agendou sem login recebe o convite para criar conta
      // e acompanhar, remarcar ou cancelar sozinho depois.
      if (!linkedClient) {
        // Texto conforme informou e-mail ou não: com e-mail, o
        // caminho é criar conta com ele; sem, resgate por código.
        $('guestInviteText').innerHTML = email
          ? 'A confirmação vai para o e-mail que você informou. Crie sua conta gratuita ' +
            '<strong>com esse mesmo e-mail</strong> e esse agendamento aparece ' +
            'no seu perfil para ver, remarcar ou cancelar quando quiser.'
          : 'Crie sua conta gratuita e guarde o código acima: com ele e seu ' +
            'telefone você resgata esse agendamento no seu perfil para ver, ' +
            'remarcar ou cancelar quando quiser.';
        $('guestInvite').classList.remove('hidden');
      }
      $('successBox').classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      closeConfirmModal();
      showError(error.message);
      renderTimes();
    } finally {
      buttons.forEach((button) => {
        button.disabled = false;
        button.textContent = 'Confirmar agendamento';
      });
    }
  });

  init();
})();
