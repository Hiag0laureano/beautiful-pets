// Página de perfil do cliente: dados pessoais editáveis (nome,
// telefone e endereço), os pets cadastrados dele (para agendar sem
// redigitar nome, raça e porte) e os agendamentos, com opção de
// reagendar ou cancelar até 3 horas antes do horário.

(async function () {
  const $ = (id) => document.getElementById(id);
  const money = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const escapeHtml = (v) =>
    String(v || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  // Regra de antecedência: até 3 horas antes do horário o cliente
  // cancela direto pelo site; depois disso, só falando com a loja,
  // porque o horário já está reservado e difícil de preencher.
  const CANCEL_LIMIT_HOURS = 3;
  function hoursUntil(appointment) {
    const when = new Date(`${appointment.date}T${appointment.time}:00`);
    return (when - Date.now()) / 3600000;
  }

  function smallButton(text, background) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn !py-2 !px-5';
    if (background) button.style.background = background;
    button.textContent = text;
    return button;
  }

  // Revalidação de sessão ao exibir a página, inclusive voltando
  // pelo botão Voltar: o navegador pode restaurar esta página do
  // cache (bfcache) já preenchida com os dados de quem estava
  // logado antes, sem rodar o script de novo. Sem isso, sair da
  // conta do cliente, entrar como admin e voltar mostrava nome,
  // telefone e endereço do cliente anterior. No pageshow restaurado,
  // limpa tudo que é pessoal na hora e confere quem está logado:
  // sem login vai para o login, admin vai para o painel, outro
  // cliente recarrega a página limpa, mesmo cliente recarrega os
  // dados atuais.
  let currentUserId = null;
  window.addEventListener('pageshow', async (event) => {
    if (!event.persisted || BPDB.unavailable) return;
    closeCancelModal();
    closeRescheduleModal();
    hideRescheduleBanner();
    $('accountGreeting').textContent = '';
    fillProfile({});
    $('appointmentsList').innerHTML = '';
    $('petsList').innerHTML = '';
    let fresh = null;
    try {
      fresh = await BPDB.currentUser();
    } catch (error) {
      fresh = null;
    }
    if (!fresh) {
      window.location.replace('login.html');
      return;
    }
    if (fresh.role === 'admin') {
      window.location.replace('admin.html');
      return;
    }
    if (fresh.id !== currentUserId) {
      window.location.reload();
      return;
    }
    $('accountGreeting').textContent = fresh.name
      ? `Olá, ${fresh.name.split(' ')[0]}! Seus dados, seus pets e os horários deles ficam aqui.`
      : 'Seus dados, seus pets e os horários deles ficam aqui.';
    fillProfile(fresh);
    load();
    loadPets();
  });

  if (BPDB.unavailable) {
    $('accountGreeting').textContent = BPDB.unavailableMessage;
    return;
  }

  const user = await BPDB.currentUser();
    if (window.updateAuthLinks) window.updateAuthLinks();
    document.querySelectorAll('a[href$="login.html"]').forEach((l)=>{ if(l.textContent.trim()==='Entrar'){ l.textContent='Olá, '+(user.name||'').trim().split(' ')[0]; l.href='conta.html'; l.classList.add('auth-logged'); }});
  if (!user) {
    window.location.href = 'login.html';
    return;
  }
  if (user.role === 'admin') {
    // Perfil é área do cliente; o dono tem o painel dele.
    window.location.href = 'admin.html';
    return;
  }
  currentUserId = user.id;
  $('accountGreeting').textContent = user.name
    ? `Olá, ${user.name.split(' ')[0]}! Seus dados, seus pets e os horários deles ficam aqui.`
    : 'Seus dados, seus pets e os horários deles ficam aqui.';

  // Puxa todas as informações salvas e preenche o formulário.
  function fillProfile(profile) {
    $('profileName').value = profile.name || '';
    $('profileEmail').value = profile.email || '';
    $('profilePhone').value = profile.phone ? formatPhone(profile.phone) : '';
    $('profileCep').value = profile.cep || '';
    $('profileStreet').value = profile.street || '';
    $('profileNumber').value = profile.number || '';
    $('profileComplement').value = profile.complement || '';
    $('profileNeighborhood').value = profile.neighborhood || '';
    $('profileCity').value = profile.city || '';
  }
  fillProfile(user);

  // Máscara do CEP: 00000-000
  $('profileCep').addEventListener('input', (event) => {
    const digits = event.target.value.replace(/\D/g, '').slice(0, 8);
    event.target.value = digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
  });

  $('profileForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('saveProfileBtn');
    const saved = $('profileSaved');
    const errorBox = $('profileError');
    saved.classList.add('hidden');
    errorBox.classList.add('hidden');
    const phone = $('profilePhone').value.trim();
    if (phone && phone.replace(/\D/g, '').length < 10) {
      errorBox.textContent = 'Confira o WhatsApp: precisa ter DDD e número.';
      errorBox.classList.remove('hidden');
      return;
    }
    button.disabled = true;
    button.textContent = 'Salvando...';
    try {
      const updated = await BPDB.updateProfile({
        name: $('profileName').value,
        phone,
        cep: $('profileCep').value,
        street: $('profileStreet').value,
        number: $('profileNumber').value,
        complement: $('profileComplement').value,
        neighborhood: $('profileNeighborhood').value,
        city: $('profileCity').value,
      });
      fillProfile(updated);
      saved.classList.remove('hidden');
      setTimeout(() => saved.classList.add('hidden'), 3500);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    } finally {
      button.disabled = false;
      button.textContent = 'Salvar dados';
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    await BPDB.logout();
    window.location.href = '../index.html';
  });

  // ---------- meus pets ----------
  // Pets cadastrados do cliente: listar, cadastrar, editar e
  // remover. É essa lista que alimenta o seletor "Meus pets" da
  // página de agendamento.

  const SIZE_LABEL = { P: 'Pequeno', M: 'Médio', G: 'Grande' };
  let myPets = [];
  let editingPetId = null;
  let confirmingPetRemovalId = null;
  let petFeedbackTimer = null;

  function showPetFeedback(message, isError = false) {
    const saved = $('petSaved');
    const error = $('petError');
    clearTimeout(petFeedbackTimer);
    saved.classList.toggle('hidden', isError);
    error.classList.toggle('hidden', !isError);
    (isError ? error : saved).textContent = message;
    if (!isError) petFeedbackTimer = setTimeout(() => saved.classList.add('hidden'), 3500);
  }

  function hidePetFeedback() {
    $('petSaved').classList.add('hidden');
    $('petError').classList.add('hidden');
  }

  function resetPetForm() {
    editingPetId = null;
    $('petFormName').value = '';
    $('petFormBreed').value = '';
    $('petFormSize').value = '';
    $('petFormNotes').value = '';
    $('petFormTitle').textContent = 'Cadastrar pet';
    $('savePetBtn').textContent = 'Cadastrar pet';
    $('cancelPetEditBtn').classList.add('hidden');
  }

  function startEditPet(pet) {
    editingPetId = pet.id;
    confirmingPetRemovalId = null;
    $('petFormName').value = pet.name || '';
    $('petFormBreed').value = pet.breed || '';
    $('petFormSize').value = pet.size || '';
    $('petFormNotes').value = pet.notes || '';
    $('petFormTitle').textContent = `Editar pet: ${pet.name}`;
    $('savePetBtn').textContent = 'Salvar alterações';
    $('cancelPetEditBtn').classList.remove('hidden');
    hidePetFeedback();
    renderPets();
    $('petFormTitle').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('petFormName').focus();
  }

  async function removePet(pet) {
    try {
      await BPDB.deletePet(pet.id);
      confirmingPetRemovalId = null;
      if (editingPetId === pet.id) resetPetForm();
      await loadPets();
      showPetFeedback(`${pet.name} foi removido dos seus pets.`);
    } catch (error) {
      showPetFeedback(error.message, true);
    }
  }

  function renderPets() {
    const list = $('petsList');
    list.innerHTML = '';
    $('petsLoading').classList.add('hidden');
    $('petsEmpty').classList.toggle('hidden', myPets.length > 0);
    myPets.forEach((pet) => {
      const details = [pet.breed, pet.size ? `porte ${SIZE_LABEL[pet.size] || pet.size}` : '']
        .filter(Boolean)
        .join(' · ');
      const el = document.createElement('article');
      el.className = 'rounded-[1.4rem] p-5 border-2';
      el.style.borderColor = 'rgba(10, 52, 84, 0.14)';
      el.style.background = 'var(--cream)';
      el.innerHTML = `
        <p class="font-display text-3xl">${escapeHtml(pet.name)}</p>
        ${details ? `<p class="font-bold opacity-80 mt-1">${escapeHtml(details)}</p>` : ''}
        ${pet.notes ? `<p class="font-semibold opacity-70 mt-1">${escapeHtml(pet.notes)}</p>` : ''}
        <div class="flex flex-wrap items-center gap-3 mt-4"></div>`;
      const actions = el.querySelector('div');
      if (confirmingPetRemovalId === pet.id) {
        // Remoção em dois passos, direto no cartão, sem popup.
        const question = document.createElement('span');
        question.className = 'font-extrabold';
        question.textContent = `Remover ${pet.name}?`;
        const confirmBtn = smallButton('Sim, remover');
        confirmBtn.addEventListener('click', () => removePet(pet));
        const backBtn = smallButton('Voltar', 'var(--bath)');
        backBtn.addEventListener('click', () => {
          confirmingPetRemovalId = null;
          renderPets();
        });
        actions.append(question, confirmBtn, backBtn);
      } else {
        const editBtn = smallButton('Editar', 'var(--bath)');
        editBtn.addEventListener('click', () => startEditPet(pet));
        const removeBtn = smallButton('Remover', 'var(--baby)');
        removeBtn.style.color = 'var(--navy)';
        removeBtn.style.boxShadow = 'none';
        removeBtn.addEventListener('click', () => {
          confirmingPetRemovalId = pet.id;
          renderPets();
        });
        actions.append(editBtn, removeBtn);
      }
      list.appendChild(el);
    });
  }

  async function loadPets() {
    try {
      myPets = await BPDB.listPets(user.id);
    } catch (error) {
      myPets = [];
      showPetFeedback('Não foi possível carregar seus pets agora.', true);
    }
    renderPets();
  }

  $('cancelPetEditBtn').addEventListener('click', () => {
    resetPetForm();
    hidePetFeedback();
  });

  $('petForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    hidePetFeedback();
    const name = $('petFormName').value.trim();
    const size = $('petFormSize').value;
    if (!name) return showPetFeedback('Conta pra gente o nome do pet.', true);
    if (!size) return showPetFeedback('Escolha o porte do pet.', true);

    const wasEditing = Boolean(editingPetId);
    const button = $('savePetBtn');
    button.disabled = true;
    button.textContent = 'Salvando...';
    try {
      await BPDB.savePet({
        id: editingPetId || undefined,
        userId: user.id,
        name,
        breed: $('petFormBreed').value.trim(),
        size,
        notes: $('petFormNotes').value.trim(),
      });
      resetPetForm();
      await loadPets();
      showPetFeedback(wasEditing ? 'Pet atualizado!' : 'Pet cadastrado!');
    } catch (error) {
      showPetFeedback(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = editingPetId ? 'Salvar alterações' : 'Cadastrar pet';
    }
  });

  function card(appointment, canManage) {
    const date = new Date(appointment.date + 'T12:00:00').toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
    });
    const el = document.createElement('article');
    el.className =
      'bg-white rounded-[1.6rem] p-6 flex flex-wrap items-center justify-between gap-4';
    el.innerHTML = `
      <div>
        <p class="font-display text-3xl">${escapeHtml(appointment.petName)}
          <span class="status-pill status-${escapeHtml(appointment.status)} align-middle ml-1">${escapeHtml((BPDB.STATUS_LABELS || {})[appointment.status] || appointment.status)}</span>
        </p>
        <p class="font-bold opacity-80 mt-1">
          ${BPDB.SERVICES[appointment.service] || escapeHtml(appointment.service)} · porte ${escapeHtml(appointment.size)} · ${money(appointment.price)}
        </p>
        <p class="font-semibold opacity-70">${date} às ${escapeHtml(appointment.time)}</p>
        <p class="font-semibold opacity-50 text-sm mt-1">Código ${escapeHtml(String(appointment.id).toUpperCase())}</p>
        ${
          appointment.status === 'cancelado' && appointment.cancelReason
            ? `<p class="cancel-reason">Motivo do cancelamento: ${escapeHtml(appointment.cancelReason)}</p>`
            : ''
        }
      </div>`;
    if (canManage) {
      if (hoursUntil(appointment) < CANCEL_LIMIT_HOURS) {
        // Faltando menos de 3h, reagendar ou cancelar é direto com a loja:
        // o botão abre o WhatsApp da loja já com a mensagem do
        // agendamento preenchida, sem passar por outra página.
        const ownerWhatsapp = (window.BP_CONFIG || {}).OWNER_WHATSAPP || '';
        const message =
          `Olá, Beautiful Pets! Sou ${appointment.tutorName || 'cliente'} e preciso falar ` +
          `sobre o agendamento do(a) ${appointment.petName} ` +
          `(${BPDB.SERVICES[appointment.service] || appointment.service}, ${date} às ${appointment.time}, ` +
          `código ${String(appointment.id).toUpperCase()}). Pode me ajudar?`;
        const whatsappUrl = ownerWhatsapp
          ? `https://wa.me/${ownerWhatsapp}?text=${encodeURIComponent(message)}`
          : 'visite.html';
        const wrap = document.createElement('div');
        wrap.className = 'text-right';
        wrap.innerHTML = `
          <a class="btn !py-2.5 !px-6" style="background: var(--bath)" href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noopener">
            Falar com a loja
          </a>
          <p class="font-semibold text-sm opacity-70 mt-2 max-w-[240px]">
            Faltam menos de 3 horas para o horário. Para reagendar ou cancelar agora, fale com a
            loja.
          </p>`;
        el.appendChild(wrap);
      } else {
        const actions = document.createElement('div');
        actions.className = 'flex flex-wrap gap-3';
        const rescheduleBtn = smallButton('Reagendar');
        rescheduleBtn.className = 'btn !py-2.5 !px-6';
        rescheduleBtn.addEventListener('click', () => openRescheduleModal(appointment));
        const cancelBtn = smallButton('Cancelar', 'var(--bath)');
        cancelBtn.className = 'btn !py-2.5 !px-6';
        cancelBtn.addEventListener('click', () => openCancelModal(appointment));
        actions.append(rescheduleBtn, cancelBtn);
        el.appendChild(actions);
      }
    }
    return el;
  }

  // Aviso verde de reagendamento: some sozinho depois de alguns
  // segundos e é escondido a cada nova ação (abrir cancelar ou
  // reagendar, trocar o filtro), para nunca ficar um "reagendado"
  // velho na tela depois de a pessoa já ter cancelado.
  let rescheduleBannerTimer = null;
  function hideRescheduleBanner() {
    clearTimeout(rescheduleBannerTimer);
    $('rescheduleSuccess').classList.add('hidden');
  }
  function showRescheduleBanner(message) {
    const banner = $('rescheduleSuccess');
    banner.textContent = message;
    banner.classList.remove('hidden');
    clearTimeout(rescheduleBannerTimer);
    rescheduleBannerTimer = setTimeout(hideRescheduleBanner, 8000);
    banner.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ---------- modal de cancelamento com motivo ----------

  const REASONS = ['Imprevisto', 'Pet não está bem', 'Vou remarcar', 'Outro'];
  let cancelling = null;

  const cancelModal = document.createElement('div');
  cancelModal.className = 'cancel-backdrop';
  cancelModal.hidden = true;
  cancelModal.innerHTML = `
    <div class="cancel-card" role="dialog" aria-modal="true" aria-labelledby="cancelTitle">
      <h2 id="cancelTitle" class="font-display text-4xl">Cancelar agendamento</h2>
      <p id="cancelSummary" class="font-bold opacity-80 mt-2"></p>
      <p class="font-extrabold mt-6 mb-3">Qual o motivo?</p>
      <div class="grid grid-cols-2 gap-3" id="cancelReasons">
        ${REASONS.map(
          (reason) =>
            `<button type="button" class="reason-chip" data-reason="${reason}">${reason}</button>`,
        ).join('')}
      </div>
      <div class="field mt-5">
        <label for="cancelDetail">Quer detalhar? (opcional)</label>
        <textarea id="cancelDetail" rows="2" placeholder="Conta pra gente o que aconteceu"></textarea>
      </div>
      <p id="cancelError" class="hidden font-extrabold mt-4" style="color: #9b2226" role="alert" aria-live="assertive"></p>
      <div class="flex flex-wrap gap-3 mt-7">
        <button type="button" id="cancelConfirmBtn" class="btn">Confirmar cancelamento</button>
        <button type="button" id="cancelBackBtn" class="btn" style="background: var(--bath)">
          Voltar
        </button>
      </div>
      <p class="font-semibold text-sm opacity-70 mt-4">
        Ao cancelar, o horário fica livre para outro pet e a loja é avisada na hora.
      </p>
    </div>`;
  document.body.appendChild(cancelModal);

  let selectedReason = '';
  cancelModal.querySelectorAll('.reason-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      cancelModal.querySelectorAll('.reason-chip').forEach((c) => c.classList.remove('selected'));
      chip.classList.add('selected');
      selectedReason = chip.dataset.reason;
      $('cancelError').classList.add('hidden');
    });
  });

  function closeCancelModal() {
    BPModal.close(cancelModal);
    cancelling = null;
  }

  function openCancelModal(appointment) {
    hideRescheduleBanner();
    cancelling = appointment;
    selectedReason = '';
    cancelModal.querySelectorAll('.reason-chip').forEach((c) => c.classList.remove('selected'));
    $('cancelDetail').value = '';
    $('cancelError').classList.add('hidden');
    const date = new Date(appointment.date + 'T12:00:00').toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
    });
    $('cancelSummary').textContent =
      `${appointment.petName} · ${BPDB.SERVICES[appointment.service]} · ${date} às ${appointment.time}`;
    BPModal.open(cancelModal, cancelModal.querySelector('.reason-chip'));
  }

  $('cancelBackBtn').addEventListener('click', closeCancelModal);
  cancelModal.addEventListener('click', (event) => {
    if (event.target === cancelModal) closeCancelModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !cancelModal.hidden) closeCancelModal();
  });

  $('cancelConfirmBtn').addEventListener('click', async () => {
    if (!cancelling) return;
    const detail = $('cancelDetail').value.trim();
    const errorBox = $('cancelError');
    if (!selectedReason && !detail) {
      errorBox.textContent = 'Escolha um motivo ou conte pra gente o que aconteceu.';
      errorBox.classList.remove('hidden');
      return;
    }
    if (selectedReason === 'Outro' && !detail) {
      errorBox.textContent = 'Conta pra gente o motivo no campo de detalhe.';
      errorBox.classList.remove('hidden');
      return;
    }
    const reason =
      selectedReason && detail && selectedReason !== 'Outro'
        ? `${selectedReason} — ${detail}`
        : detail || selectedReason;
    const button = $('cancelConfirmBtn');
    button.disabled = true;
    button.textContent = 'Cancelando...';
    try {
      await BPDB.cancelAppointment(cancelling.id, reason, true);
      closeCancelModal();
      load();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    } finally {
      button.disabled = false;
      button.textContent = 'Confirmar cancelamento';
    }
  });

  // ---------- modal de reagendamento ----------
  // Mesmas regras da grade do agendamento: dias de funcionamento,
  // datas bloqueadas com o motivo, capacidade por horário e
  // horários que já passaram desabilitados. O horário atual do
  // agendamento aparece marcado como "atual" e já selecionado.

  let rescheduleSettings = null;
  let rescheduling = null;
  let rescheduleDate = null;
  let rescheduleTime = null;
  let rescheduleToken = 0;

  const rescheduleModal = document.createElement('div');
  rescheduleModal.className = 'cancel-backdrop';
  rescheduleModal.hidden = true;
  rescheduleModal.innerHTML = `
    <div
      class="cancel-card reschedule-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rescheduleTitle"
    >
      <h2 id="rescheduleTitle" class="font-display text-4xl">Reagendar</h2>
      <p id="rescheduleSummary" class="font-bold opacity-80 mt-2"></p>
      <div class="field max-w-xs mt-6">
        <label for="rescheduleDateInput">Nova data</label>
        <input type="date" id="rescheduleDateInput" />
      </div>
      <p
        id="rescheduleWarning"
        class="hidden font-bold mt-3 rounded-2xl px-5 py-4"
        style="background: #fde2e2; color: #9b2226"
        role="alert"
      ></p>
      <div id="rescheduleTimeGrid" class="grid grid-cols-3 sm:grid-cols-5 gap-3 mt-5"></div>
      <p id="rescheduleHint" class="font-semibold opacity-70 mt-3" role="status" aria-live="polite"></p>
      <div class="field mt-5">
        <label for="rescheduleReason">Motivo (opcional)</label>
        <input id="rescheduleReason" placeholder="Ex.: imprevisto no trabalho" />
      </div>
      <p id="rescheduleError" class="hidden font-extrabold mt-4" style="color: #9b2226" role="alert" aria-live="assertive"></p>
      <div class="flex flex-wrap gap-3 mt-7">
        <button type="button" id="rescheduleConfirmBtn" class="btn">Confirmar reagendamento</button>
        <button type="button" id="rescheduleBackBtn" class="btn" style="background: var(--bath)">
          Voltar
        </button>
      </div>
      <p class="font-semibold text-sm opacity-70 mt-4">
        Ao reagendar, o horário antigo libera para outro pet e a loja é avisada na hora.
      </p>
    </div>`;
  document.body.appendChild(rescheduleModal);

  function rescheduleDateProblem(value) {
    const blocked = (rescheduleSettings.blockedDates || []).find((entry) => entry.date === value);
    if (blocked) {
      return (
        'Nesse dia a loja está fechada' +
        (blocked.reason ? ` (${blocked.reason})` : '') +
        '. Escolha outra data, por favor.'
      );
    }
    if (!rescheduleSettings.days.includes(new Date(value + 'T12:00:00').getDay())) {
      return 'Nesse dia a loja não atende. Escolha outra data.';
    }
    return null;
  }

  function showRescheduleError(message) {
    const errorBox = $('rescheduleError');
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
  }

  async function renderRescheduleTimes() {
    const token = ++rescheduleToken;
    const grid = $('rescheduleTimeGrid');
    grid.innerHTML = '';
    rescheduleTime = null;
    if (!rescheduleDate || !rescheduling) return;

    // Configurações frescas a cada grade: bloqueio ou capacidade
    // podem ter mudado com o modal aberto.
    rescheduleSettings = await BPDB.getSettings();
    if (token !== rescheduleToken) return;

    const problem = rescheduleDateProblem(rescheduleDate);
    if (problem) {
      $('rescheduleWarning').textContent = problem;
      $('rescheduleWarning').classList.remove('hidden');
      $('rescheduleHint').textContent = 'Escolha outra data para ver os horários livres.';
      return;
    }
    $('rescheduleWarning').classList.add('hidden');

    const counts = await BPDB.listSlotCounts(rescheduleDate);
    if (token !== rescheduleToken) return;
    const capacity = rescheduleSettings.capacity || 1;

    const today = new Date();
    const isToday = rescheduleDate === isoToday();
    const [openH, openM] = rescheduleSettings.openTime.split(':').map(Number);
    const [closeH, closeM] = rescheduleSettings.closeTime.split(':').map(Number);
    const startMin = openH * 60 + openM;
    const endMin = closeH * 60 + closeM;
    for (let minute = startMin; minute <= endMin; minute += rescheduleSettings.intervalMin) {
      const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      const past = isToday && minute <= today.getHours() * 60 + today.getMinutes();
      // O horário que o cliente já tem não conta como lotado para
      // ele mesmo: aparece marcado como "atual", já selecionado.
      const isCurrent = rescheduleDate === rescheduling.date && time === rescheduling.time;
      const remaining = capacity - (counts[time] || 0);
      const full = remaining <= 0 && !isCurrent;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'time-chip';
      chip.disabled = full || past;
      chip.title = isCurrent
        ? 'Horário atual do agendamento'
        : past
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
      if (isCurrent || (capacity > 1 && !past)) {
        const detail = document.createElement('small');
        detail.textContent = isCurrent
          ? 'atual'
          : full
            ? 'lotado'
            : remaining === 1
              ? '1 vaga'
              : `${remaining} vagas`;
        chip.appendChild(detail);
      }
      if (isCurrent && !past) {
        chip.classList.add('selected');
        rescheduleTime = time;
      }
      chip.addEventListener('click', () => {
        grid.querySelectorAll('.time-chip').forEach((c) => c.classList.remove('selected'));
        chip.classList.add('selected');
        rescheduleTime = time;
        $('rescheduleError').classList.add('hidden');
      });
      grid.appendChild(chip);
    }
    $('rescheduleHint').textContent =
      (capacity > 1
        ? 'Horários riscados estão lotados ou já passaram; embaixo de cada um, as vagas restantes. '
        : 'Horários riscados já estão ocupados ou já passaram. ') +
      'O marcado como "atual" é o horário que você já tem.';
  }

  function closeRescheduleModal() {
    BPModal.close(rescheduleModal);
    rescheduling = null;
    rescheduleDate = null;
    rescheduleTime = null;
  }

  function openRescheduleModal(appointment) {
    hideRescheduleBanner();
    rescheduling = appointment;
    rescheduleDate = appointment.date;
    rescheduleTime = null;
    const date = new Date(appointment.date + 'T12:00:00').toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
    });
    $('rescheduleSummary').textContent =
      `${appointment.petName} · ${BPDB.SERVICES[appointment.service]} · ` +
      `hoje está para ${date} às ${appointment.time}. Escolha o novo dia e horário:`;
    const dateInput = $('rescheduleDateInput');
    dateInput.min = isoToday();
    dateInput.value = appointment.date;
    $('rescheduleReason').value = '';
    $('rescheduleError').classList.add('hidden');
    $('rescheduleWarning').classList.add('hidden');
    $('rescheduleHint').textContent = 'Carregando os horários...';
    BPModal.open(rescheduleModal, dateInput);
    renderRescheduleTimes();
  }

  $('rescheduleDateInput').addEventListener('change', (event) => {
    rescheduleDate = event.target.value || null;
    $('rescheduleError').classList.add('hidden');
    if (!rescheduleDate) {
      $('rescheduleTimeGrid').innerHTML = '';
      $('rescheduleWarning').classList.add('hidden');
      $('rescheduleHint').textContent = 'Escolha uma data para ver os horários livres.';
      rescheduleTime = null;
      return;
    }
    renderRescheduleTimes();
  });

  $('rescheduleBackBtn').addEventListener('click', closeRescheduleModal);
  rescheduleModal.addEventListener('click', (event) => {
    if (event.target === rescheduleModal) closeRescheduleModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !rescheduleModal.hidden) closeRescheduleModal();
  });

  $('rescheduleConfirmBtn').addEventListener('click', async () => {
    if (!rescheduling) return;
    if (!rescheduleDate || !rescheduleTime) {
      showRescheduleError('Escolha a nova data e um horário livre para reagendar.');
      return;
    }
    if (rescheduleDate === rescheduling.date && rescheduleTime === rescheduling.time) {
      showRescheduleError(
        'Esse já é o horário atual do agendamento. Escolha um horário diferente para reagendar.',
      );
      return;
    }
    const petName = rescheduling.petName;
    const button = $('rescheduleConfirmBtn');
    button.disabled = true;
    button.textContent = 'Reagendando...';
    try {
      const updated = await BPDB.rescheduleAppointment(rescheduling.id, {
        date: rescheduleDate,
        time: rescheduleTime,
        reason: $('rescheduleReason').value.trim(),
      });
      closeRescheduleModal();
      // Mostra o mês do novo horário, para o cliente ver o
      // agendamento já atualizado na lista, mesmo se ele saiu do
      // período que estava filtrado.
      filter = { type: 'month', value: updated.date.slice(0, 7) };
      $('filterMonth').value = filter.value;
      await load();
      const date = new Date(updated.date + 'T12:00:00').toLocaleDateString('pt-BR', {
        weekday: 'long',
        day: '2-digit',
        month: 'long',
      });
      showRescheduleBanner(
        `Pronto! ${petName} foi reagendado para ${date} às ${updated.time}. ` +
          'A loja já foi avisada.',
      );
    } catch (error) {
      // Horário lotou (ou a data foi bloqueada) no meio do caminho:
      // mensagem clara e grade refeita com a situação atual.
      const suffix = /lotado|limite|ocupado|fechado/i.test(error.message)
        ? ' A grade foi atualizada, escolha outro horário.'
        : '';
      showRescheduleError(error.message + suffix);
      renderRescheduleTimes();
    } finally {
      button.disabled = false;
      button.textContent = 'Confirmar reagendamento';
    }
  });

  // Lista de agendamentos: por padrão os próximos (hoje em diante,
  // ordem crescente), para o cliente nunca perder um futuro de
  // vista. Atalho "Hoje" e filtro de mês (onde ficam os passados).
  let mine = [];
  let filter = { type: 'upcoming' };

  function isoToday() {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  }

  function monthLabel(value) {
    const [year, month] = value.split('-').map(Number);
    const label = new Date(year, month - 1, 1).toLocaleDateString('pt-BR', {
      month: 'long',
      year: 'numeric',
    });
    return label.replace(/^./, (c) => c.toUpperCase());
  }

  function renderAppointments() {
    const todayIso = isoToday();
    const visible = mine
      .filter((a) => {
        if (filter.type === 'upcoming') return a.date >= todayIso;
        if (filter.type === 'today') return a.date === todayIso;
        return a.date.startsWith(filter.value);
      })
      .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

    $('appointmentsTitle').textContent =
      filter.type === 'upcoming'
        ? 'Próximos agendamentos'
        : filter.type === 'today'
          ? 'Hoje'
          : monthLabel(filter.value);
    const list = $('appointmentsList');
    list.innerHTML = '';
    $('appointmentsLoading').classList.add('hidden');
    visible.forEach((a) => {
      // Reagendar/cancelar pelo site só de confirmado (e dentro da
      // regra das 3h, no cartão): chegou em diante, concluído,
      // cancelado e faltou são só histórico aqui.
      const canManage = a.date >= todayIso && a.status === 'confirmado';
      list.appendChild(card(a, canManage));
    });
    const empty = $('appointmentsEmpty');
    empty.textContent =
      filter.type === 'upcoming'
        ? 'Nenhum agendamento próximo. Que tal marcar o próximo banho? Os que já passaram ficam no filtro por mês, aqui em cima.'
        : filter.type === 'today'
          ? 'Nenhum agendamento hoje. Os próximos estão no botão Próximos, e os passados no filtro por mês.'
          : `Nenhum agendamento em ${monthLabel(filter.value).toLowerCase()}.`;
    empty.classList.toggle('hidden', visible.length > 0);
    $('filterUpcomingBtn').style.background = filter.type === 'upcoming' ? '' : 'var(--bath)';
    $('filterTodayBtn').style.background = filter.type === 'today' ? '' : 'var(--bath)';
  }

  $('filterUpcomingBtn').addEventListener('click', () => {
    filter = { type: 'upcoming' };
    $('filterMonth').value = '';
    hideRescheduleBanner();
    renderAppointments();
  });

  $('filterTodayBtn').addEventListener('click', () => {
    filter = { type: 'today' };
    $('filterMonth').value = '';
    hideRescheduleBanner();
    renderAppointments();
  });

  $('filterMonth').addEventListener('change', (event) => {
    if (!event.target.value) return;
    filter = { type: 'month', value: event.target.value };
    hideRescheduleBanner();
    renderAppointments();
  });


  // Resgate manual de agendamento de visitante (código + telefone).
  $('claimForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = $('claimFeedback');
    const button = $('claimBtn');
    const show = (text, ok) => {
      feedback.textContent = text;
      feedback.style.background = ok ? '#d8f3dc' : '#ffe3e3';
      feedback.style.color = ok ? '#1b6b3a' : '#8a1f1f';
      feedback.classList.remove('hidden');
    };
    button.disabled = true;
    try {
      const claimed = await BPDB.claimAppointmentByCode(
        $('claimCode').value,
        $('claimPhone').value
      );
      if (claimed) {
        show('Agendamento resgatado! Ele já aparece na sua lista abaixo.', true);
        $('claimCode').value = '';
        await load();
      } else {
        show(
          'Não encontramos agendamento sem conta com esse código e telefone. Confira os dois e tente de novo.',
          false
        );
      }
    } catch (error) {
      show(error.message || 'Não foi possível resgatar agora.', false);
    } finally {
      button.disabled = false;
    }
  });

  async function load() {
    const all = await BPDB.listAppointments();
    // Só vínculo de verdade (userId da conta): agendamento de
    // visitante, mesmo com e-mail parecido, não entra na conta
    // de ninguém.
    mine = all.filter((a) => a.userId && a.userId === user.id);
    renderAppointments();
  }

  // Antes de listar: vincula agendamentos de visitante feitos com
  // o mesmo e-mail confirmado desta conta.
  BPDB.claimGuestAppointments()
    .catch(() => 0)
    .finally(() => load());
  loadPets();
})();
