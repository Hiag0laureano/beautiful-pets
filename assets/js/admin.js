// Painel do administrador, dividido em cinco páginas que compartilham
// este arquivo: Visão geral (admin.html, o painel do dia),
// Agendamentos (admin-agendamentos.html), Preços
// (admin-precos.html), Usuários (admin-usuarios.html) e
// Configurações (admin-configuracoes.html). Cada bloco só roda se os
// elementos dele existirem na página. Autenticação, busca global e
// sino de notificações são os mesmos nas cinco. Só entra quem tem
// role "admin"; qualquer outro volta para o login. Preços têm
// validação e resumo antes de salvar, Usuários tem a ficha do
// cliente (histórico, pets e observações do dono) e a Visão geral
// fecha com relatórios rápidos e exportação CSV do período.

(async function () {
  const $ = (id) => document.getElementById(id);
  const money = (v) =>
    Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  // Telefone sempre formatado na exibição, mesmo se o cadastro antigo
  // guardou só dígitos: (11) 98276-1679.
  const displayPhone = (phone) => {
    const raw = String(phone || '').trim();
    if (!raw) return '—';
    return typeof formatPhone === 'function' ? formatPhone(raw) : raw;
  };

  // Sistema indisponível: o aviso do topo (db.js) já explica e
  // orienta o WhatsApp; não redireciona para o login em loop.
  if (BPDB.unavailable) {
    document.querySelectorAll('body *').forEach((el) => {
      if (!el.children.length && /^Carregando/.test(el.textContent.trim())) {
        el.textContent = 'Sistema indisponível no momento.';
      }
    });
    return;
  }

  const user = await BPDB.currentUser();
  if (!user || user.role !== 'admin') {
    window.location.href = 'login.html';
    return;
  }

  if ($('logoutBtn'))
    $('logoutBtn').addEventListener('click', async () => {
      await BPDB.logout();
      window.location.href = '../index.html';
    });

  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const now = new Date();
  let todayIso = iso(now);
  let monthPrefix = todayIso.slice(0, 7);
  let yearPrefix = todayIso.slice(0, 4);

  // Painel aberto virando a meia-noite: "hoje" acompanha o relógio a
  // cada atualização, em vez de ficar preso no dia em que abriu.
  function refreshToday() {
    todayIso = iso(new Date());
    monthPrefix = todayIso.slice(0, 7);
    yearPrefix = todayIso.slice(0, 4);
    if ($('todayLabel'))
      $('todayLabel').textContent = new Date().toLocaleDateString('pt-BR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
  }
  refreshToday();

  const tomorrowIso = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return iso(d);
  };
  const addDaysIso = (baseIso, days) => {
    const d = new Date(baseIso + 'T12:00:00');
    d.setDate(d.getDate() + days);
    return iso(d);
  };

  let appointments = [];
  let appointmentsLoaded = false;
  let panelSettings = null;
  let remindersCache = [];
  let panelUsers = [];

  const escapeHtml = (v) =>
    String(v || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  // Nome capitalizado só na exibição ("ana paula" -> "Ana Paula",
  // "MARIA DAS DORES" -> "Maria das Dores"); o dado gravado não muda.
  const NAME_PARTICLES = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
  function capName(value) {
    const words = String(value || '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!words.length) return '—';
    return words
      .map((word, index) =>
        index > 0 && NAME_PARTICLES.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1),
      )
      .join(' ');
  }

  const SIZE_LABELS = { P: 'Pequeno', M: 'Médio', G: 'Grande' };
  const sizeLabel = (size) => SIZE_LABELS[size] || size || '—';
  const serviceLabel = (service) => BPDB.SERVICES[service] || service || '—';
  const statusLabel = (status) => (BPDB.STATUS_LABELS || {})[status] || status || '—';
  const ACTIVE_STATUSES = BPDB.ACTIVE_STATUSES || [
    'confirmado',
    'chegou',
    'em_atendimento',
    'pronto',
  ];
  const OCCUPYING_STATUSES = BPDB.OCCUPYING_STATUSES || [...ACTIVE_STATUSES, 'concluído'];
  const isActive = (a) => ACTIVE_STATUSES.includes(a.status);
  const occupies = (a) => OCCUPYING_STATUSES.includes(a.status);
  const apptDateTime = (a) => new Date(`${a.date}T${String(a.time || '00:00').slice(0, 5)}:00`);
  // Pendente/atrasado: ativo (esperado, na loja ou pronto) cujo
  // horário já passou e ninguém fechou — inclusive de dias anteriores.
  const isOverdue = (a) => isActive(a) && apptDateTime(a).getTime() < Date.now();
  const byDateTime = (a, b) =>
    `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`) ||
    String(a.petName).localeCompare(String(b.petName));

  const formatDateBr = (dateIso) =>
    dateIso
      ? new Date(dateIso + 'T12:00:00').toLocaleDateString('pt-BR', {
          weekday: 'short',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        })
      : '—';
  const formatDateShort = (dateIso) =>
    dateIso
      ? new Date(dateIso + 'T12:00:00')
          .toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })
          .replace('.', '')
      : '—';
  const formatDateTimeBr = (isoString) =>
    isoString
      ? new Date(isoString).toLocaleString('pt-BR', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—';

  // Toast próprio do painel no lugar do alert nativo: não trava a
  // tela, some sozinho e é anunciado (role status/alert). Aceita uma
  // ação opcional (ex.: "Desfazer" ao concluir), que fica clicável
  // por mais tempo.
  const toast = document.createElement('div');
  toast.className = 'admin-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.innerHTML = '<span class="admin-toast-text"></span>';
  document.body.appendChild(toast);
  let toastTimer = null;
  function showToast(message, isError = false, action = null) {
    toast.querySelector('.admin-toast-text').textContent = message;
    const oldButton = toast.querySelector('.admin-toast-action');
    if (oldButton) oldButton.remove();
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'admin-toast-action';
      button.textContent = action.label;
      button.addEventListener('click', () => {
        hideToast();
        action.handler();
      });
      toast.appendChild(button);
    }
    toast.classList.toggle('error', isError);
    toast.classList.toggle('has-action', Boolean(action));
    toast.setAttribute('role', isError ? 'alert' : 'status');
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, action ? 9000 : 4500);
  }
  function hideToast() {
    toast.classList.remove('show');
    clearTimeout(toastTimer);
  }

  // Telefone no formato do wa.me: só dígitos, com o 55 do Brasil
  // quando o cadastro veio sem código do país.
  function whatsappPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 11) return '55' + digits;
    return digits;
  }
  const hasWhatsapp = (phone) => whatsappPhone(phone).length >= 12;

  // Mensagem educada já pronta, conforme o momento do atendimento.
  function appointmentWhatsappUrl(a) {
    const when = `${new Date(a.date + 'T12:00:00').toLocaleDateString('pt-BR')} às ${a.time}`;
    const tutor = capName(a.tutorName);
    const pet = capName(a.petName);
    let message;
    if (a.status === 'pronto') {
      message = `Olá, ${tutor}! Aqui é da Beautiful Pets: ${pet} já está pronto(a) para buscar. Te esperamos!`;
    } else if (a.status === 'confirmado') {
      message =
        `Olá, ${tutor}! Aqui é da Beautiful Pets. Passando para confirmar o agendamento de ` +
        `${pet} (${serviceLabel(a.service)}) em ${when}. Qualquer imprevisto, é só chamar por aqui.`;
    } else {
      message =
        `Olá, ${tutor}! Aqui é da Beautiful Pets, sobre o agendamento de ${pet} ` +
        `(${serviceLabel(a.service)}) em ${when}.`;
    }
    return `https://wa.me/${whatsappPhone(a.phone)}?text=${encodeURIComponent(message)}`;
  }

  // ---------- grade de horários (encaixe, remarcar, editar) ----------

  // Horários que a loja oferece num dia, a partir das configurações:
  // da abertura ao último horário, de intervalo em intervalo.
  function slotTimes(settings) {
    if (!settings) return [];
    const [openH, openM] = String(settings.openTime || '09:00')
      .split(':')
      .map(Number);
    const [closeH, closeM] = String(settings.closeTime || '17:00')
      .split(':')
      .map(Number);
    const start = openH * 60 + (openM || 0);
    const end = closeH * 60 + (closeM || 0);
    const step = Math.max(5, Number(settings.intervalMin) || 60);
    const times = [];
    for (let minute = start; minute <= end && times.length < 100; minute += step) {
      times.push(`${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`);
    }
    return times;
  }

  // Quantos ocupam cada horário do dia (ativos + concluídos;
  // cancelado e faltou liberam), sem contar o próprio agendamento
  // quando ele está sendo editado/remarcado.
  function slotCounts(date, excludeId) {
    const counts = {};
    appointments
      .filter((a) => a.date === date && a.id !== excludeId && occupies(a))
      .forEach((a) => {
        const time = String(a.time).slice(0, 5);
        counts[time] = (counts[time] || 0) + 1;
      });
    return counts;
  }

  // Monta a grade clicável de horários de uma data: livres,
  // ocupados/lotados (capacidade), passados, dia fechado e data
  // bloqueada. `current` é o agendamento sendo editado/remarcado:
  // o horário atual dele aparece marcado como "atual" e continua
  // selecionável mesmo se saiu da grade (mudança de configurações),
  // se o dia foi bloqueado depois ou se já passou — editar o resto
  // não pode obrigar a trocar de horário. A trava final continua
  // sendo a camada de dados ao salvar; aqui é a leitura da agenda
  // já carregada, para a escolha ser informada.
  function renderSlotGrid(container, options) {
    const { date, selectedTime, excludeId, current, onSelect } = options;
    container.innerHTML = '';
    if (!date) {
      container.innerHTML = '<p class="slot-hint">Escolha uma data para ver os horários.</p>';
      return;
    }
    const settings = panelSettings || BPDB.DEFAULT_SETTINGS;
    const capacity = settings.capacity || 1;
    const blocked = (settings.blockedDates || []).find((entry) => entry.date === date);
    const closedDay = !(settings.days || []).includes(new Date(date + 'T12:00:00').getDay());
    const counts = slotCounts(date, excludeId);
    const isCurrentSlot = (time) =>
      Boolean(current && current.date === date && String(current.time).slice(0, 5) === time);

    if (blocked || closedDay) {
      const note = document.createElement('p');
      note.className = 'slot-hint slot-warning';
      note.textContent = blocked
        ? `Esse dia está bloqueado${blocked.reason ? ` (${blocked.reason})` : ''}: não aceita agendamento novo.` +
          (current && current.date === date
            ? ' O horário atual deste agendamento pode ser mantido.'
            : ' Escolha outra data.')
        : 'Nesse dia a loja não atende.' +
          (current && current.date === date
            ? ' O horário atual deste agendamento pode ser mantido.'
            : ' Escolha outra data.');
      container.appendChild(note);
    }

    let times = slotTimes(settings);
    if (current && current.date === date && !times.includes(String(current.time).slice(0, 5))) {
      times = [...times, String(current.time).slice(0, 5)].sort();
    }
    if (!times.length) {
      container.insertAdjacentHTML(
        'beforeend',
        '<p class="slot-hint">Nenhum horário configurado para esse dia.</p>',
      );
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'slot-grid-chips';
    times.forEach((time) => {
      const currentSlot = isCurrentSlot(time);
      const remaining = capacity - (counts[time] || 0);
      const full = remaining <= 0 && !currentSlot;
      const past = new Date(`${date}T${time}:00`).getTime() <= Date.now();
      const disabled =
        !currentSlot && (Boolean(blocked) || closedDay || past || full || date < todayIso);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'slot-chip' + (time === selectedTime ? ' selected' : '');
      chip.disabled = disabled;
      chip.setAttribute('aria-pressed', String(time === selectedTime));
      chip.dataset.slotTime = time;
      let small = '';
      if (currentSlot) small = 'atual';
      else if (full) small = capacity > 1 ? 'lotado' : 'ocupado';
      else if (past || date < todayIso) small = 'passou';
      else if (capacity > 1) small = remaining === 1 ? '1 vaga' : `${remaining} vagas`;
      chip.innerHTML = `<span>${escapeHtml(time)}</span>${small ? `<small>${small}</small>` : ''}`;
      chip.title = currentSlot
        ? 'Horário atual deste agendamento'
        : full
          ? capacity > 1
            ? 'Horário lotado'
            : 'Horário ocupado'
          : past
            ? 'Horário já passou'
            : '';
      chip.addEventListener('click', () => onSelect(time));
      grid.appendChild(chip);
    });
    container.appendChild(grid);
  }

  async function ensureSettings() {
    try {
      panelSettings = await BPDB.getSettings();
    } catch (error) {
      panelSettings = panelSettings || BPDB.DEFAULT_SETTINGS;
    }
    return panelSettings;
  }

  // Faturamento só entra quando o atendimento é concluído: agendamento
  // confirmado ainda é expectativa, não dinheiro no caixa.
  const countsForRevenue = (a) => a.status === 'concluído';
  const sum = (list) => list.reduce((total, a) => total + Number(a.price || 0), 0);

  // ---------- Visão geral: painel do dia ----------

  function plural(count, singular, pluralForm) {
    return `${count} ${count === 1 ? singular : pluralForm}`;
  }

  // Contagem do dia explicada: "7 marcados · 5 concluídos ·
  // 1 cancelado · 1 pendente" (falta entra quando existe).
  function todayCountText(todayAll) {
    const done = todayAll.filter((a) => a.status === 'concluído').length;
    const cancelled = todayAll.filter((a) => a.status === 'cancelado').length;
    const missed = todayAll.filter((a) => a.status === 'faltou').length;
    const pending = todayAll.filter(isActive).length;
    const parts = [
      plural(todayAll.length, 'marcado', 'marcados'),
      plural(done, 'concluído', 'concluídos'),
    ];
    if (cancelled) parts.push(plural(cancelled, 'cancelado', 'cancelados'));
    if (missed) parts.push(plural(missed, 'falta', 'faltas'));
    parts.push(plural(pending, 'pendente', 'pendentes'));
    return parts.join(' · ');
  }

  function renderOpsPanel() {
    if (!$('nextApptTitle')) return;
    const settings = panelSettings || BPDB.DEFAULT_SETTINGS;
    const todayAll = appointments.filter((a) => a.date === todayIso);

    // Próximo atendimento: o ativo mais perto daqui em diante.
    const next = appointments
      .filter((a) => isActive(a) && apptDateTime(a).getTime() >= Date.now())
      .sort(byDateTime)[0];
    const inStore = todayAll.filter((a) =>
      ['chegou', 'em_atendimento', 'pronto'].includes(a.status),
    ).length;
    if (next) {
      $('nextApptTitle').textContent =
        `${next.date === todayIso ? '' : formatDateShort(next.date) + ' · '}${next.time} · ${capName(next.petName)}`;
      $('nextApptHint').textContent =
        `${capName(next.tutorName)} · ${serviceLabel(next.service)} · porte ${sizeLabel(next.size).toLowerCase()} · ${statusLabel(next.status)}` +
        (inStore ? ` · ${plural(inStore, 'pet', 'pets')} na loja agora` : '');
    } else {
      $('nextApptTitle').textContent = 'Nenhum';
      $('nextApptHint').textContent =
        'Sem atendimento ativo daqui em diante.' +
        (inStore ? ` ${plural(inStore, 'pet', 'pets')} na loja agora.` : '');
    }

    // Pendentes/atrasados, incluindo dias anteriores.
    const overdue = appointments.filter(isOverdue).sort(byDateTime);
    $('overdueCount').textContent = overdue.length;
    $('overdueCard').classList.toggle('ops-alert', overdue.length > 0);
    $('overdueHint').textContent = overdue.length
      ? `Mais antigo: ${capName(overdue[0].petName)} · ${formatDateShort(overdue[0].date)} às ${overdue[0].time} · ${statusLabel(overdue[0].status)}`
      : 'Tudo fechado por aqui.';
    if ($('pendentes')) $('pendentes').hidden = overdue.length === 0;

    // Horários livres de hoje, respeitando dias/horários, capacidade
    // e bloqueio pontual. Horário que já passou não é vaga.
    const blockedToday = (settings.blockedDates || []).find((entry) => entry.date === todayIso);
    const closedToday = !(settings.days || []).includes(new Date().getDay());
    if (blockedToday) {
      $('freeSlotsCount').textContent = 'Fechado';
      $('freeSlotsHint').textContent =
        `Hoje está bloqueado${blockedToday.reason ? ` (${blockedToday.reason})` : ''}.`;
    } else if (closedToday) {
      $('freeSlotsCount').textContent = 'Fechado';
      $('freeSlotsHint').textContent = 'Hoje não é dia de atendimento.';
    } else {
      const capacity = settings.capacity || 1;
      const counts = slotCounts(todayIso, null);
      const free = slotTimes(settings)
        .map((time) => ({ time, remaining: capacity - (counts[time] || 0) }))
        .filter(
          ({ time, remaining }) =>
            remaining > 0 && new Date(`${todayIso}T${time}:00`).getTime() > Date.now(),
        );
      const vagas = free.reduce((total, slot) => total + slot.remaining, 0);
      $('freeSlotsCount').textContent = vagas;
      $('freeSlotsHint').textContent = free.length
        ? `${plural(vagas, 'vaga', 'vagas')}: ` +
          free
            .map(({ time, remaining }) => (capacity > 1 ? `${time} (${remaining})` : time))
            .join(' · ')
        : 'Nenhum horário livre restante hoje.';
    }

    // Lembretes vencidos esperando envio.
    const overdueReminders = remindersCache
      .filter((r) => r.status === 'pendente' && new Date(r.sendAt).getTime() <= Date.now())
      .sort((a, b) => String(a.sendAt).localeCompare(String(b.sendAt)));
    $('overdueRemindersCount').textContent = overdueReminders.length;
    $('overdueRemindersCard').classList.toggle('ops-alert', overdueReminders.length > 0);
    $('overdueRemindersHint').textContent = overdueReminders.length
      ? `Mais antigo: ${capName(overdueReminders[0].petName)} (${capName(overdueReminders[0].tutorName)}), atendimento ${formatDateShort(overdueReminders[0].date)} às ${overdueReminders[0].time}.`
      : settings.reminderEnabled
        ? 'Nenhum lembrete esperando envio.'
        : 'Lembrete desligado nas configurações.';

    if ($('todayCountLine'))
      $('todayCountLine').textContent = todayAll.length
        ? `${todayCountText(todayAll)}. Na ordem do horário.`
        : 'Na ordem do horário.';
  }

  function renderDashboard() {
    if (!$('revenueDay')) return;
    const valid = appointments.filter(countsForRevenue);
    const day = valid.filter((a) => a.date === todayIso);
    const month = valid.filter((a) => a.date.startsWith(monthPrefix));
    const year = valid.filter((a) => a.date.startsWith(yearPrefix));

    // Realizada = concluídos de hoje. Prevista = ativos + concluídos
    // de hoje (cancelado e falta fora): o teto do dia se tudo fechar.
    const expectedToday = appointments.filter(
      (a) => a.date === todayIso && (isActive(a) || a.status === 'concluído'),
    );
    $('revenueDay').textContent = money(sum(day));
    $('revenueDayHint').textContent =
      `Prevista hoje: ${money(sum(expectedToday))} · ` +
      plural(day.length, 'concluído', 'concluídos');
    if ($('revenueMonth')) {
      $('revenueMonth').textContent = money(sum(month));
      $('revenueMonthHint').textContent =
        `${plural(month.length, 'concluído', 'concluídos')} no mês`;
    }
    if ($('revenueYear')) {
      $('revenueYear').textContent = money(sum(year));
      $('revenueYearHint').textContent = `${plural(year.length, 'concluído', 'concluídos')} no ano`;
    }

    renderOpsPanel();
    renderWeekOccupation();
    renderChart(valid);
  }

  // Ocupação por dia (hoje + próximos 6): marcados que ocupam vaga
  // sobre a capacidade total do dia (horários da grade × capacidade),
  // com barra. Dia fechado/bloqueado aparece como tal, sem esconder
  // quem já estava marcado nele.
  function renderWeekOccupation() {
    const wrap = $('weekOccupation');
    if (!wrap) return;
    const settings = panelSettings || BPDB.DEFAULT_SETTINGS;
    const capacityTotal = slotTimes(settings).length * (settings.capacity || 1);
    wrap.innerHTML = '';
    for (let offset = 0; offset < 7; offset++) {
      const date = addDaysIso(todayIso, offset);
      const marked = appointments.filter((a) => a.date === date && occupies(a)).length;
      const blocked = (settings.blockedDates || []).find((entry) => entry.date === date);
      const closed = !(settings.days || []).includes(new Date(date + 'T12:00:00').getDay());
      const dayLabel =
        offset === 0
          ? 'Hoje'
          : new Date(date + 'T12:00:00')
              .toLocaleDateString('pt-BR', { weekday: 'short' })
              .replace('.', '');
      const dateLabel = new Date(date + 'T12:00:00').toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
      });
      const item = document.createElement('div');
      item.className =
        'occupancy-day' + (offset === 0 ? ' today' : '') + (blocked || closed ? ' closed' : '');
      if (blocked || closed) {
        item.innerHTML = `
          <span class="occupancy-label">${escapeHtml(dayLabel)} ${dateLabel}</span>
          <strong>${blocked ? 'Bloqueado' : 'Fechado'}</strong>
          <span class="occupancy-detail">${marked ? `${plural(marked, 'marcado', 'marcados')} no dia` : 'sem agendamentos'}</span>`;
      } else {
        const pct = capacityTotal ? Math.min(100, Math.round((marked / capacityTotal) * 100)) : 0;
        item.innerHTML = `
          <span class="occupancy-label">${escapeHtml(dayLabel)} ${dateLabel}</span>
          <strong>${marked}/${capacityTotal}</strong>
          <span class="occupancy-bar" role="img" aria-label="${marked} de ${capacityTotal} vagas ocupadas">
            <span style="width: ${pct}%"></span>
          </span>
          <span class="occupancy-detail">${pct}% ocupado</span>`;
      }
      wrap.appendChild(item);
    }
  }

  // Gráfico de faturamento com período selecionável: semana (7 dias),
  // mês (dia a dia do mês) ou ano (mês a mês). Os relatórios rápidos
  // e a exportação CSV seguem o mesmo período e o mesmo deslocamento
  // (chartOffset: 0 = atual, negativo volta no tempo), para o dono
  // nunca comparar números de janelas diferentes sem perceber.
  let chartPeriod = 'semana';
  let chartOffset = 0;
  // Ao trocar de período, o gráfico do mês rola até o dia de hoje
  // (são 28–31 barras); nas atualizações de rotina, não mexe na
  // rolagem que o dono deixou.
  let chartScrollToCurrent = false;

  const monthYearLabel = (date) =>
    date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const capitalizeFirst = (text) => text.replace(/^./, (c) => c.toUpperCase());

  // Janela do período exibido e a janela anterior equivalente (para o
  // comparativo): semana anterior são os 7 dias antes, mês anterior é
  // o mês civil anterior e ano anterior é o ano civil anterior.
  function periodRange(period = chartPeriod, offset = chartOffset) {
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const fmt = (d) =>
      d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', '');
    if (period === 'ano') {
      const year = today.getFullYear() + offset;
      return {
        period,
        offset,
        start: `${year}-01-01`,
        end: `${year}-12-31`,
        prevStart: `${year - 1}-01-01`,
        prevEnd: `${year - 1}-12-31`,
        label: String(year),
        prevLabel: String(year - 1),
        exportLabel: `do ano de ${year}`,
        fileName: `beautiful-pets-agendamentos-${year}.csv`,
      };
    }
    if (period === 'mes') {
      const base = new Date(today.getFullYear(), today.getMonth() + offset, 1, 12);
      const prev = new Date(base.getFullYear(), base.getMonth() - 1, 1, 12);
      const lastDay = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
      const prevLastDay = new Date(prev.getFullYear(), prev.getMonth() + 1, 0).getDate();
      const prefix = `${base.getFullYear()}-${pad(base.getMonth() + 1)}`;
      const prevPrefix = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`;
      return {
        period,
        offset,
        start: `${prefix}-01`,
        end: `${prefix}-${pad(lastDay)}`,
        prevStart: `${prevPrefix}-01`,
        prevEnd: `${prevPrefix}-${pad(prevLastDay)}`,
        label: capitalizeFirst(monthYearLabel(base)),
        prevLabel: monthYearLabel(prev),
        exportLabel: `do mês de ${monthYearLabel(base)}`,
        fileName: `beautiful-pets-agendamentos-${prefix}.csv`,
      };
    }
    const end = new Date(today);
    end.setDate(end.getDate() + offset * 7);
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    const prevEnd = new Date(start);
    prevEnd.setDate(prevEnd.getDate() - 1);
    const prevStart = new Date(prevEnd);
    prevStart.setDate(prevStart.getDate() - 6);
    return {
      period,
      offset,
      start: iso(start),
      end: iso(end),
      prevStart: iso(prevStart),
      prevEnd: iso(prevEnd),
      label:
        offset === 0
          ? `Últimos 7 dias · ${fmt(start)} a ${fmt(end)}`
          : `${fmt(start)} a ${fmt(end)} de ${end.getFullYear()}`,
      prevLabel: `${fmt(prevStart)} a ${fmt(prevEnd)}`,
      exportLabel: `da semana de ${fmt(start)} a ${fmt(end)}`,
      fileName: `beautiful-pets-agendamentos-${iso(start)}_a_${iso(end)}.csv`,
    };
  }

  const inRange = (list, start, end) => list.filter((a) => a.date >= start && a.date <= end);

  function chartData(valid, range) {
    const todayKey = iso(new Date());
    if (range.period === 'ano') {
      const months = [
        'jan',
        'fev',
        'mar',
        'abr',
        'mai',
        'jun',
        'jul',
        'ago',
        'set',
        'out',
        'nov',
        'dez',
      ];
      const year = range.start.slice(0, 4);
      return months.map((label, index) => {
        const key = `${year}-${pad(index + 1)}`;
        return {
          key,
          label,
          current: key === todayKey.slice(0, 7),
          total: sum(valid.filter((a) => a.date.startsWith(key))),
        };
      });
    }
    if (range.period === 'mes') {
      const prefix = range.start.slice(0, 7);
      const lastDay = Number(range.end.slice(8, 10));
      return Array.from({ length: lastDay }, (_, index) => {
        const day = index + 1;
        const key = `${prefix}-${pad(day)}`;
        return {
          key,
          label: String(day),
          current: key === todayKey,
          total: sum(valid.filter((a) => a.date === key)),
        };
      });
    }
    return Array.from({ length: 7 }, (_, index) => {
      const key = addDaysIso(range.start, index);
      return {
        key,
        label: new Date(key + 'T12:00:00')
          .toLocaleDateString('pt-BR', { weekday: 'short' })
          .replace('.', ''),
        current: key === todayKey,
        total: sum(valid.filter((a) => a.date === key)),
      };
    });
  }

  function renderChart(valid) {
    const chart = $('weekChart');
    if (!chart) return;
    const titles = {
      semana: 'Faturamento da semana',
      mes: 'Faturamento do mês',
      ano: 'Faturamento do ano',
    };
    const range = periodRange();
    $('chartTitle').textContent = titles[range.period];
    const data = chartData(valid, range);
    $('periodLabel').textContent = range.label;
    $('periodTotal').textContent = `Total: ${money(data.reduce((total, d) => total + d.total, 0))}`;
    $('periodNext').disabled = chartOffset >= 0;
    const max = Math.max(...data.map((d) => d.total), 1);
    chart.innerHTML = '';
    data.forEach((item) => {
      const wrap = document.createElement('div');
      wrap.className = 'bar-wrap' + (item.current ? ' is-current' : '');
      wrap.title = `${item.label || item.key}: ${money(item.total)}`;
      wrap.innerHTML = `
        <span class="bar-value">${item.total ? money(item.total) : ''}</span>
        <div class="bar ${item.current ? 'today' : ''}"
             style="height: ${Math.max((item.total / max) * 72, 2)}%"></div>
        <span class="bar-day">${item.current && range.period === 'semana' ? 'hoje' : item.label}</span>`;
      chart.appendChild(wrap);
    });
    // Mês tem barra para cada dia e rola de lado: sombra na borda e
    // texto discreto avisam, para ninguém achar que o mês acabou no
    // dia que coube na tela.
    const scrollable = range.period === 'mes';
    if ($('chartScrollWrap')) $('chartScrollWrap').classList.toggle('is-scrollable', scrollable);
    if ($('chartScrollHint')) $('chartScrollHint').hidden = !scrollable;
    if (chartScrollToCurrent) {
      chartScrollToCurrent = false;
      const currentBar = chart.querySelector('.bar-wrap.is-current');
      if (currentBar && typeof currentBar.scrollIntoView === 'function') {
        currentBar.scrollIntoView({ block: 'nearest', inline: 'center' });
      } else {
        chart.scrollLeft = chart.scrollWidth;
      }
    }
    renderReports(range);
  }

  // ---------- relatórios rápidos e exportação CSV ----------

  const percentText = (fraction) =>
    fraction.toLocaleString('pt-BR', {
      style: 'percent',
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
    });

  // Números do período exibido no gráfico: ticket médio e serviço
  // mais vendido só com concluídos (dinheiro que entrou); taxas de
  // cancelamento e falta sobre todos os agendamentos do período,
  // com a contagem aberta no texto de apoio. Comparativo é a receita
  // (concluídos) contra a janela anterior equivalente.
  function renderReports(range = periodRange()) {
    if (!$('reportTicket')) return;
    const periodLabel = range.label.toLowerCase();
    $('reportPeriodLine').textContent =
      `Período selecionado no gráfico: ${periodLabel}. ` +
      'Troque Semana/Mês/Ano ou navegue com as setas para ver outro período.';
    if ($('exportCsvBtn')) $('exportCsvBtn').textContent = `Exportar CSV ${range.exportLabel}`;

    const list = inRange(appointments, range.start, range.end);
    const done = list.filter(countsForRevenue);
    const cancelled = list.filter((a) => a.status === 'cancelado');
    const missed = list.filter((a) => a.status === 'faltou');
    const revenue = sum(done);

    $('reportTicket').textContent = done.length ? money(revenue / done.length) : 'R$ —';
    $('reportTicketHint').textContent = done.length
      ? `${money(revenue)} em ${plural(done.length, 'atendimento concluído', 'atendimentos concluídos')}`
      : 'Nenhum atendimento concluído no período.';

    const byService = Object.keys(BPDB.SERVICES).map((service, index) => {
      const serviceDone = done.filter((a) => a.service === service);
      return { service, index, count: serviceDone.length, revenue: sum(serviceDone) };
    });
    const top = byService
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count || b.revenue - a.revenue || a.index - b.index)[0];
    $('reportTopService').textContent = top ? serviceLabel(top.service) : '—';
    $('reportTopServiceHint').textContent = top
      ? `${plural(top.count, 'concluído', 'concluídos')} · ${money(top.revenue)} no período`
      : 'Nenhum serviço concluído no período.';

    $('reportCancelRate').textContent = list.length
      ? percentText(cancelled.length / list.length)
      : '—';
    $('reportCancelHint').textContent = list.length
      ? `${plural(cancelled.length, 'cancelado', 'cancelados')} de ${plural(list.length, 'agendamento', 'agendamentos')} no período`
      : 'Nenhum agendamento no período.';
    $('reportMissRate').textContent = list.length ? percentText(missed.length / list.length) : '—';
    $('reportMissHint').textContent = list.length
      ? `${plural(missed.length, 'falta', 'faltas')} de ${plural(list.length, 'agendamento', 'agendamentos')} no período`
      : 'Nenhum agendamento no período.';

    const prevDone = inRange(appointments, range.prevStart, range.prevEnd).filter(countsForRevenue);
    const prevRevenue = sum(prevDone);
    const compareEl = $('reportCompare');
    compareEl.classList.remove('compare-up', 'compare-down', 'compare-flat');
    if (!revenue && !prevRevenue) {
      compareEl.textContent = '—';
      compareEl.classList.add('compare-flat');
      $('reportCompareHint').textContent =
        `Sem receita concluída neste período nem no anterior (${range.prevLabel}).`;
    } else if (!prevRevenue) {
      compareEl.textContent = '↑ novo';
      compareEl.classList.add('compare-up');
      $('reportCompareHint').textContent =
        `${money(revenue)} neste período; no anterior (${range.prevLabel}) não houve receita concluída para comparar.`;
    } else {
      const diff = (revenue - prevRevenue) / prevRevenue;
      const arrow = diff > 0 ? '↑' : diff < 0 ? '↓' : '→';
      compareEl.textContent = `${arrow} ${percentText(Math.abs(diff))}`;
      compareEl.classList.add(diff > 0 ? 'compare-up' : diff < 0 ? 'compare-down' : 'compare-flat');
      $('reportCompareHint').textContent =
        `${money(revenue)} neste período contra ${money(prevRevenue)} no anterior (${range.prevLabel}).`;
    }
  }

  // CSV para abrir no Excel brasileiro: separador ponto e vírgula,
  // BOM UTF-8 (acentos certos), valor com vírgula decimal e campo
  // com ;, aspas ou quebra de linha protegido entre aspas.
  function buildAppointmentsCsv(range = periodRange()) {
    const escapeField = (value) => {
      let text = String(value ?? '');
      // Neutraliza fórmula de planilha: campo de cliente começando
      // com =, +, - ou @ viraria fórmula ao abrir no Excel.
      if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
      return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const list = inRange(appointments, range.start, range.end).slice().sort(byDateTime);
    const header = [
      'Data',
      'Hora',
      'Pet',
      'Raça',
      'Tutor',
      'Telefone',
      'Serviço',
      'Porte',
      'Status',
      'Origem',
      'Valor',
    ];
    const lines = list.map((a) =>
      [
        new Date(a.date + 'T12:00:00').toLocaleDateString('pt-BR'),
        String(a.time || '').slice(0, 5),
        capName(a.petName),
        a.breed ? capName(a.breed) : '',
        capName(a.tutorName),
        a.phone ? displayPhone(a.phone) : '',
        serviceLabel(a.service),
        sizeLabel(a.size),
        statusLabel(a.status),
        a.origin === 'manual' ? 'Manual' : 'Online',
        Number(a.price || 0)
          .toFixed(2)
          .replace('.', ','),
      ]
        .map(escapeField)
        .join(';'),
    );
    return {
      content: '\uFEFF' + [header.join(';'), ...lines].join('\r\n') + '\r\n',
      count: list.length,
      fileName: range.fileName,
    };
  }

  if ($('exportCsvBtn'))
    $('exportCsvBtn').addEventListener('click', () => {
      const range = periodRange();
      const csv = buildAppointmentsCsv(range);
      if (!csv.count) {
        showToast(`Nenhum agendamento ${range.exportLabel} para exportar.`, true);
        return;
      }
      const blob = new Blob([csv.content], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = csv.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(
        `CSV exportado: ${plural(csv.count, 'agendamento', 'agendamentos')} ${range.exportLabel}.`,
      );
    });

  if ($('periodToggle')) {
    $('periodToggle').addEventListener('click', (event) => {
      const button = event.target.closest('[data-period]');
      if (!button) return;
      chartPeriod = button.dataset.period;
      chartOffset = 0;
      chartScrollToCurrent = true;
      $('periodToggle')
        .querySelectorAll('button')
        .forEach((b) => b.classList.toggle('active', b === button));
      renderChart(appointments.filter(countsForRevenue));
    });
    $('periodPrev').addEventListener('click', () => {
      chartOffset -= 1;
      chartScrollToCurrent = true;
      renderChart(appointments.filter(countsForRevenue));
    });
    $('periodNext').addEventListener('click', () => {
      if (chartOffset < 0) {
        chartOffset += 1;
        chartScrollToCurrent = true;
        renderChart(appointments.filter(countsForRevenue));
      }
    });
  }

  // ---------- listas de agendamentos (tabela + cartões) ----------

  // Botão principal de cada estado da operação; o resto é secundário.
  const NEXT_ACTION = {
    confirmado: ['chegou', 'Chegou'],
    chegou: ['em_atendimento', 'Iniciar'],
    em_atendimento: ['pronto', 'Pronto'],
    pronto: ['concluído', 'Concluir'],
  };

  function actionButtons(a) {
    const id = escapeHtml(a.id);
    const parts = [];
    const next = NEXT_ACTION[a.status];
    if (next)
      parts.push(
        `<button type="button" class="btn-small btn-next" data-action="${next[0]}" data-id="${id}">${next[1]}</button>`,
      );
    // Remarcar é para quem ainda é esperado; pet que já chegou está
    // na loja, não muda de horário.
    if (a.status === 'confirmado')
      parts.push(
        `<button type="button" class="btn-small" data-reschedule="${id}">Remarcar</button>`,
      );
    // Editar aparece sempre (inclusive concluído/cancelado): o dono
    // pode ter errado um campo, e pelo modal dá até para reativar um
    // cancelado mudando o status (a camada barra transição inválida).
    parts.push(`<button type="button" class="btn-small edit" data-edit="${id}">Editar</button>`);
    // Faltou só faz sentido para quem era esperado e não veio.
    if (a.status === 'confirmado')
      parts.push(
        `<button type="button" class="btn-small missed" data-action="faltou" data-id="${id}">Faltou</button>`,
      );
    if (isActive(a))
      parts.push(
        `<button type="button" class="btn-small cancel" data-action="cancelado" data-id="${id}">Cancelar</button>`,
      );
    return parts.join('');
  }

  function statusPill(a) {
    return `<span class="pill pill-${escapeHtml(a.status)}">${escapeHtml(statusLabel(a.status))}</span>`;
  }

  function originBadge(a) {
    return a.origin === 'manual'
      ? '<span class="origin-badge" title="Criado manualmente no painel (encaixe, telefone ou WhatsApp)">Manual</span>'
      : '';
  }

  // Sem e-mail o cliente não recebeu confirmação e não verá o
  // agendamento no perfil: selo amarelo para o dono priorizar o
  // WhatsApp manual perto do horário.
  function noEmailBadge(email) {
    return String(email || '').trim()
      ? ''
      : ' <span class="no-email-badge" title="Sem e-mail: não recebeu confirmação. Priorize avisar pelo WhatsApp.">Sem e-mail</span>';
  }

  // Bloco pet/tutor compartilhado pela linha da tabela e pelo cartão
  // do celular: nome capitalizado, selo Manual, telefone com
  // WhatsApp ao lado, raça, observação e motivo de cancelamento.
  function petCellHtml(a) {
    const whatsapp = hasWhatsapp(a.phone)
      ? ` <a class="whatsapp-link" href="${escapeHtml(appointmentWhatsappUrl(a))}" target="_blank" rel="noopener" title="Chamar ${escapeHtml(capName(a.tutorName))} no WhatsApp">WhatsApp</a>`
      : '';
    return `
      <strong>${escapeHtml(capName(a.petName))} ${originBadge(a)}${
        isOverdue(a) ? ' <span class="overdue-badge">Atrasado</span>' : ''
      }${isActive(a) ? noEmailBadge(a.email) : ''}</strong>
      <span>${escapeHtml(capName(a.tutorName))} · ${escapeHtml(displayPhone(a.phone))}${whatsapp}</span>
      ${a.breed ? `<span class="breed-line">${escapeHtml(capName(a.breed))}</span>` : ''}
      ${a.notes ? `<span class="note-line">Obs.: ${escapeHtml(a.notes)}</span>` : ''}
      ${
        a.status === 'cancelado' && a.cancelReason
          ? `<span class="cancel-line">Cancelado: ${escapeHtml(a.cancelReason)}</span>`
          : ''
      }`;
  }

  function row(a, withDate) {
    const tr = document.createElement('tr');
    tr.dataset.appointmentId = a.id;
    if (isOverdue(a)) tr.className = 'is-overdue';
    tr.innerHTML = `
      ${withDate ? `<td class="cell-date">${escapeHtml(formatDateShort(a.date))}</td>` : ''}
      <td class="cell-time">${escapeHtml(a.time)}</td>
      <td class="pet-cell">${petCellHtml(a)}</td>
      <td class="cell-service">${escapeHtml(serviceLabel(a.service))} · ${escapeHtml(sizeLabel(a.size))}</td>
      <td class="cell-price">${money(a.price)}</td>
      <td class="cell-status">${statusPill(a)}</td>
      <td class="cell-actions">${actionButtons(a)}</td>`;
    return tr;
  }

  // Cartão do celular (abaixo de ~640px a tabela some e estes
  // aparecem): horário grande, pet/tutor, serviço/porte/valor,
  // status e ações grandes tocáveis, sem rolagem lateral.
  function apptCard(a, withDate) {
    const card = document.createElement('article');
    card.className = 'op-card' + (isOverdue(a) ? ' is-overdue' : '');
    card.dataset.appointmentId = a.id;
    card.innerHTML = `
      <div class="op-card-head">
        <div class="op-card-when">
          <span class="op-card-time">${escapeHtml(a.time)}</span>
          ${withDate ? `<span class="op-card-date">${escapeHtml(formatDateShort(a.date))}</span>` : ''}
        </div>
        ${statusPill(a)}
      </div>
      <div class="pet-cell op-card-pet">${petCellHtml(a)}</div>
      <div class="op-card-meta">${escapeHtml(serviceLabel(a.service))} · porte ${escapeHtml(sizeLabel(a.size).toLowerCase())} · <strong>${money(a.price)}</strong></div>
      <div class="op-card-actions">${actionButtons(a)}</div>`;
    return card;
  }

  // Renderiza a mesma lista na tabela (desktop) e nos cartões
  // (celular); o CSS mostra um ou outro conforme a largura.
  function renderApptList(tbodyId, cardsId, list, withDate) {
    const tbody = $(tbodyId);
    if (tbody) {
      tbody.innerHTML = '';
      list.forEach((a) => tbody.appendChild(row(a, withDate)));
    }
    const cards = $(cardsId);
    if (cards) {
      cards.innerHTML = '';
      list.forEach((a) => cards.appendChild(apptCard(a, withDate)));
    }
  }

  // ---------- Agendamentos: chips, busca, ordem operacional ----------

  const CHIP_LABELS = {
    hoje: 'Hoje',
    amanha: 'Amanhã',
    semana: 'Semana',
    pendentes: 'Pendentes',
    atrasados: 'Atrasados',
    faltas: 'Faltas',
    todos: 'Todos',
  };
  let activeChip = 'pendentes';

  function chipMatches(a) {
    switch (activeChip) {
      case 'hoje':
        return a.date === todayIso;
      case 'amanha':
        return a.date === tomorrowIso();
      case 'semana':
        return a.date >= todayIso && a.date <= addDaysIso(todayIso, 6);
      case 'pendentes':
        return isActive(a);
      case 'atrasados':
        return isOverdue(a);
      case 'faltas':
        return a.status === 'faltou';
      default:
        return true;
    }
  }

  // Ordem operacional: atrasados/pendentes vencidos no topo, hoje em
  // ordem de horário, futuros crescentes e o histórico passado
  // (concluído/cancelado/faltou) atrás, do mais recente para o mais
  // antigo. Cancelado/falta de data futura também é histórico, não
  // operação.
  function operationalRank(a) {
    if (isOverdue(a)) return 0;
    if (a.date === todayIso) return 1;
    if (a.date > todayIso && occupies(a)) return 2;
    return 3;
  }
  function sortOperational(list) {
    return list.slice().sort((a, b) => {
      const rankA = operationalRank(a);
      const rankB = operationalRank(b);
      if (rankA !== rankB) return rankA - rankB;
      if (rankA === 3) return byDateTime(b, a);
      return byDateTime(a, b);
    });
  }

  const normalizeSearch = (value) =>
    String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  function appointmentMatchesQuery(a, query) {
    if (!query) return true;
    const haystack = normalizeSearch(
      `${a.petName} ${a.tutorName} ${a.breed || ''} ${a.email || ''} ${a.phone || ''}`,
    );
    if (haystack.includes(normalizeSearch(query))) return true;
    const digits = query.replace(/\D/g, '');
    return (
      digits.length >= 3 &&
      String(a.phone || '')
        .replace(/\D/g, '')
        .includes(digits)
    );
  }

  function syncChips() {
    if (!$('apptChips')) return;
    $('apptChips')
      .querySelectorAll('[data-chip]')
      .forEach((button) => {
        const active = button.dataset.chip === activeChip;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
  }

  if ($('apptChips'))
    $('apptChips').addEventListener('click', (event) => {
      const button = event.target.closest('[data-chip]');
      if (!button) return;
      activeChip = button.dataset.chip;
      syncChips();
      renderTables();
    });

  function renderTables() {
    if ($('overdueTable')) {
      const overdue = appointments.filter(isOverdue).sort(byDateTime);
      renderApptList('overdueTable', 'overdueCards', overdue, true);
      if ($('overdueLoading')) $('overdueLoading').hidden = true;
      if ($('overdueEmpty')) $('overdueEmpty').hidden = overdue.length > 0;
      if ($('pendentes')) $('pendentes').hidden = overdue.length === 0;
    }

    if ($('todayTable')) {
      const todayList = appointments.filter((a) => a.date === todayIso).sort(byDateTime);
      renderApptList('todayTable', 'todayCards', todayList, false);
      if ($('todayLoading')) $('todayLoading').hidden = true;
      $('todayEmpty').hidden = todayList.length > 0;
    }

    if ($('upcomingTable')) {
      // Semana: próximos 7 dias (sem contar hoje, que tem seção
      // própria), ainda ocupando vaga, do mais perto para o mais longe.
      const weekEndIso = addDaysIso(todayIso, 7);
      const weekList = appointments
        .filter(
          (a) =>
            a.date > todayIso &&
            a.date <= weekEndIso &&
            a.status !== 'cancelado' &&
            a.status !== 'faltou',
        )
        .sort(byDateTime);
      renderApptList('upcomingTable', 'upcomingCards', weekList, true);
      if ($('upcomingLoading')) $('upcomingLoading').hidden = true;
      $('upcomingEmpty').hidden = weekList.length > 0;
    }

    if ($('allTable')) {
      const query = $('searchInput').value.trim();
      const status = $('statusFilter').value;
      let filtered = appointments
        .filter(chipMatches)
        .filter((a) => !status || a.status === status)
        .filter((a) => appointmentMatchesQuery(a, query));
      filtered =
        activeChip === 'faltas'
          ? filtered.slice().sort((a, b) => byDateTime(b, a))
          : sortOperational(filtered);
      renderApptList('allTable', 'allCards', filtered, true);
      if ($('allLoading')) $('allLoading').hidden = true;
      $('allEmpty').hidden = filtered.length > 0;
      if ($('allCounter')) {
        const extras = [];
        if (query) extras.push(`busca “${query}”`);
        if (status) extras.push(`status ${statusLabel(status)}`);
        $('allCounter').textContent =
          `${plural(filtered.length, 'agendamento', 'agendamentos')} · ${CHIP_LABELS[activeChip]}` +
          (extras.length ? ` · ${extras.join(' · ')}` : '');
      }
    }
  }

  if ($('searchInput')) $('searchInput').addEventListener('input', renderTables);
  if ($('statusFilter')) $('statusFilter').addEventListener('change', renderTables);

  // Recarrega agenda, configurações e lembretes e redesenha o que a
  // página tiver. Erro de salvamento/rede vira toast e não derruba o
  // painel: a lista anterior continua na tela.
  async function refresh() {
    try {
      refreshToday();
      appointments = await BPDB.listAppointments();
      appointmentsLoaded = true;
      await ensureSettings();
      if ($('remindersTable') || $('overdueRemindersCount')) {
        try {
          remindersCache = await BPDB.listReminders();
        } catch (error) {
          // Lembrete falhando não pode esconder a agenda.
        }
      }
      renderDashboard();
      renderTables();
      if ($('remindersTable')) renderReminders();
      if ($('blockedList') && panelSettings) renderBlockedDates(panelSettings.blockedDates);
      if ($('usersTable')) await renderUsers();
    } catch (error) {
      showToast(`Não foi possível atualizar o painel: ${error.message}`, true);
    }
  }

  // ---------- confirmação própria (cancelar, faltou, usuários...) ----------

  const confirmModal = document.createElement('div');
  confirmModal.className = 'modal-backdrop';
  confirmModal.hidden = true;
  confirmModal.innerHTML = `
    <div class="modal-card modal-confirm" role="dialog" aria-modal="true" aria-labelledby="confirmTitle">
      <div class="modal-head">
        <h2 id="confirmTitle"></h2>
        <button type="button" class="modal-close" id="confirmClose" aria-label="Fechar">×</button>
      </div>
      <p class="confirm-text" id="confirmText"></p>
      <div class="modal-actions">
        <button type="button" class="btn-small" id="confirmCancel">Voltar</button>
        <button type="button" class="btn-small btn-primary" id="confirmOk">Confirmar</button>
      </div>
    </div>`;
  document.body.appendChild(confirmModal);

  let pendingUserAction = null;
  let genericConfirmResolve = null;

  function closeConfirmModal() {
    BPModal.close(confirmModal);
    pendingUserAction = null;
    if (genericConfirmResolve) {
      genericConfirmResolve(false);
      genericConfirmResolve = null;
    }
  }

  // Confirmação própria (Promise) no lugar do confirm nativo.
  // options.danger pinta o botão de confirmar de vermelho.
  function askConfirm(title, text, okLabel, options = {}) {
    return new Promise((resolve) => {
      genericConfirmResolve = resolve;
      pendingUserAction = null;
      $('confirmTitle').textContent = title;
      $('confirmText').textContent = text;
      $('confirmOk').textContent = okLabel || 'Confirmar';
      $('confirmOk').classList.toggle('btn-danger', Boolean(options.danger));
      BPModal.open(confirmModal, options.danger ? $('confirmCancel') : $('confirmOk'));
    });
  }

  $('confirmClose').addEventListener('click', closeConfirmModal);
  $('confirmCancel').addEventListener('click', closeConfirmModal);
  confirmModal.addEventListener('click', (event) => {
    if (event.target === confirmModal) closeConfirmModal();
  });

  // ---------- ações por status ----------

  // Volta um agendamento ao status anterior (Desfazer do toast),
  // respeitando as transições da camada de dados.
  async function undoStatusChange(id, previousStatus) {
    try {
      await BPDB.updateAppointment(id, { status: previousStatus });
      showToast(`Desfeito: voltou para “${statusLabel(previousStatus)}”.`);
    } catch (error) {
      showToast(`Não foi possível desfazer: ${error.message}`, true);
    }
    await refresh();
  }

  async function handleStatusAction(button) {
    const appointment = appointments.find((a) => a.id === button.dataset.id);
    if (!appointment) return;
    const nextStatus = button.dataset.action;
    const previousStatus = appointment.status;
    const who = `${capName(appointment.petName)} (${capName(appointment.tutorName)}), ${formatDateShort(appointment.date)} às ${appointment.time}`;

    if (nextStatus === 'cancelado') {
      const confirmed = await askConfirm(
        'Cancelar agendamento?',
        `${who} será cancelado e o horário fica livre para outro cliente.`,
        'Cancelar agendamento',
        { danger: true },
      );
      if (!confirmed) return;
    }
    if (nextStatus === 'faltou') {
      const confirmed = await askConfirm(
        'Marcar como falta?',
        `${who} será marcado como falta e o horário fica livre.`,
        'Marcar falta',
        { danger: true },
      );
      if (!confirmed) return;
    }

    button.disabled = true;
    try {
      if (nextStatus === 'cancelado') {
        // Pelo painel, sem notificar o próprio dono.
        await BPDB.cancelAppointment(appointment.id, '', false);
      } else {
        await BPDB.updateAppointment(appointment.id, { status: nextStatus });
      }
      const messages = {
        chegou: `${capName(appointment.petName)} chegou.`,
        em_atendimento: `Atendimento de ${capName(appointment.petName)} iniciado.`,
        pronto: `${capName(appointment.petName)} está pronto para buscar.`,
        concluído: `Atendimento de ${capName(appointment.petName)} concluído.`,
        cancelado: `Agendamento de ${capName(appointment.petName)} cancelado.`,
        faltou: `${capName(appointment.petName)} marcado como falta.`,
      };
      // Concluir (e cancelar/falta) oferece Desfazer: volta ao
      // status anterior, inclusive concluir direto de confirmado.
      const undoable = ['concluído', 'cancelado', 'faltou'].includes(nextStatus);
      showToast(
        messages[nextStatus] || 'Agendamento atualizado.',
        false,
        undoable
          ? {
              label: 'Desfazer',
              handler: () => undoStatusChange(appointment.id, previousStatus),
            }
          : null,
      );
      await refresh();
    } catch (error) {
      showToast(error.message, true);
      button.disabled = false;
    }
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (button) handleStatusAction(button);
  });

  // ---------- modal de edição de agendamento ----------

  // Espelha ADMIN_TRANSITIONS do db.js só para desabilitar no seletor
  // o que a camada barraria; quem impõe de verdade continua sendo a
  // camada de dados (e o trigger no Supabase).
  const ADMIN_TRANSITIONS = {
    confirmado: ['chegou', 'em_atendimento', 'pronto', 'concluído', 'cancelado', 'faltou'],
    chegou: ['confirmado', 'em_atendimento', 'pronto', 'concluído', 'cancelado'],
    em_atendimento: ['confirmado', 'chegou', 'pronto', 'concluído', 'cancelado'],
    pronto: ['confirmado', 'chegou', 'em_atendimento', 'concluído', 'cancelado'],
    concluído: ['confirmado', 'chegou', 'em_atendimento', 'pronto', 'cancelado', 'faltou'],
    cancelado: ['confirmado', 'faltou'],
    faltou: ['confirmado', 'cancelado'],
  };

  const serviceOptions = Object.entries(BPDB.SERVICES)
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join('');
  const sizeOptions = `
    <option value="P">Pequeno (até 10 kg)</option>
    <option value="M">Médio (10–25 kg)</option>
    <option value="G">Grande (acima de 25 kg)</option>`;

  const editModal = document.createElement('div');
  editModal.className = 'modal-backdrop';
  editModal.hidden = true;
  editModal.innerHTML = `
    <div class="modal-card modal-card-wide" role="dialog" aria-modal="true" aria-labelledby="editTitle">
      <div class="modal-head">
        <h2 id="editTitle">Editar agendamento</h2>
        <button type="button" class="modal-close" id="editClose" aria-label="Fechar">×</button>
      </div>
      <p class="modal-origin" id="editOrigin"></p>
      <form id="editForm" novalidate>
        <div class="modal-grid">
          <label>Nome do pet *
            <input id="editPetName" required />
          </label>
          <label>Raça
            <input id="editBreed" />
          </label>
          <label>Nome do tutor *
            <input id="editTutorName" required />
          </label>
          <label>Telefone / WhatsApp *
            <input id="editPhone" inputmode="tel" maxlength="15" placeholder="(11) 90000-0000" />
          </label>
          <label>Serviço
            <select id="editService">${serviceOptions}</select>
          </label>
          <label>Porte
            <select id="editSize">${sizeOptions}</select>
          </label>
          <label>Data *
            <input type="date" id="editDate" required />
          </label>
          <label>Status
            <select id="editStatus">
              <option value="confirmado">Confirmado</option>
              <option value="chegou">Chegou</option>
              <option value="em_atendimento">Em atendimento</option>
              <option value="pronto">Pronto para buscar</option>
              <option value="concluído">Concluído</option>
              <option value="cancelado">Cancelado</option>
              <option value="faltou">Faltou</option>
            </select>
          </label>
          <div class="modal-wide slot-field">
            <span class="slot-label" id="editSlotLabel">Horário *</span>
            <div id="editSlotGrid" role="group" aria-labelledby="editSlotLabel"></div>
            <p class="slot-hint" id="editSlotHint"></p>
          </div>
          <label>Valor (R$) *
            <input id="editPrice" type="number" min="0" step="0.01" inputmode="decimal" />
            <span class="field-hint" id="editPriceHint"></span>
          </label>
          <label>Observação
            <input id="editNotes" />
          </label>
        </div>
        <p class="modal-error" id="editError" hidden role="alert" aria-live="assertive"></p>
        <div class="modal-actions">
          <button type="button" class="btn-small" id="editCancel">Voltar</button>
          <button type="submit" class="btn-small btn-primary" id="editSave">Salvar alterações</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(editModal);

  let editingId = null;
  let editingOriginal = null;
  let editPrices = null;
  let editSelectedTime = null;
  let editPriceTouched = false;

  function tablePrice(prices, service, size) {
    if (!prices || !prices[service]) return null;
    const value = prices[service][size];
    return value === undefined || value === null ? null : Number(value);
  }

  function renderEditPriceHint() {
    const price = tablePrice(editPrices, $('editService').value, $('editSize').value);
    $('editPriceHint').textContent =
      price === null ? '' : `Tabela: ${money(price)} — edite se combinou outro valor.`;
    // Sem o dono ter mexido no valor, serviço/porte recalculam pela
    // tabela; valor combinado (desconto) não é sobrescrito.
    if (!editPriceTouched && price !== null) $('editPrice').value = price;
  }

  function renderEditSlotGrid() {
    renderSlotGrid($('editSlotGrid'), {
      date: $('editDate').value,
      selectedTime: editSelectedTime,
      excludeId: editingId,
      current: editingOriginal,
      onSelect: (time) => {
        editSelectedTime = time;
        renderEditSlotGrid();
      },
    });
    const hint = $('editSlotHint');
    if (editingOriginal && $('editDate').value !== editingOriginal.date && !editSelectedTime) {
      hint.textContent = 'Data alterada: escolha o novo horário na grade.';
    } else if (
      editingOriginal &&
      ($('editDate').value !== editingOriginal.date ||
        editSelectedTime !== String(editingOriginal.time).slice(0, 5))
    ) {
      hint.textContent = 'Horário novo: a vaga é conferida ao salvar (capacidade do dia).';
    } else {
      hint.textContent = '';
    }
  }

  async function openEditModal(appointment) {
    editingId = appointment.id;
    editingOriginal = appointment;
    editSelectedTime = String(appointment.time).slice(0, 5);
    editPriceTouched = false;
    await ensureSettings();
    if (!editPrices) {
      try {
        editPrices = await BPDB.getPrices();
      } catch (error) {
        editPrices = BPDB.DEFAULT_PRICES;
      }
    }
    $('editPetName').value = appointment.petName || '';
    $('editBreed').value = appointment.breed || '';
    $('editTutorName').value = appointment.tutorName || '';
    $('editPhone').value =
      typeof formatPhone === 'function' ? formatPhone(appointment.phone || '') : appointment.phone;
    $('editService').value = appointment.service;
    $('editSize').value = appointment.size;
    $('editDate').value = appointment.date;
    $('editNotes').value = appointment.notes || '';
    $('editPrice').value = Number(appointment.price || 0);
    // Valor fora da tabela (combinado no encaixe) conta como mexido:
    // trocar serviço/porte não apaga o combinado sem o dono ver.
    editPriceTouched =
      tablePrice(editPrices, appointment.service, appointment.size) !==
      Number(appointment.price || 0);
    $('editOrigin').innerHTML =
      appointment.origin === 'manual'
        ? 'Origem: <span class="origin-badge">Manual</span> criado no painel'
        : 'Origem: online (site)';
    const statusSelect = $('editStatus');
    statusSelect.value = appointment.status;
    const allowed = ADMIN_TRANSITIONS[appointment.status] || [];
    [...statusSelect.options].forEach((option) => {
      option.disabled = option.value !== appointment.status && !allowed.includes(option.value);
    });
    $('editError').hidden = true;
    renderEditPriceHint();
    renderEditSlotGrid();
    BPModal.open(editModal, $('editPetName'));
  }

  function closeEditModal() {
    BPModal.close(editModal);
    editingId = null;
    editingOriginal = null;
  }

  $('editClose').addEventListener('click', closeEditModal);
  $('editCancel').addEventListener('click', closeEditModal);
  editModal.addEventListener('click', (event) => {
    if (event.target === editModal) closeEditModal();
  });
  $('editService').addEventListener('change', renderEditPriceHint);
  $('editSize').addEventListener('change', renderEditPriceHint);
  $('editPrice').addEventListener('input', () => {
    editPriceTouched = true;
  });
  $('editDate').addEventListener('change', () => {
    // Mudou a data, o horário precisa ser escolhido na grade do dia
    // novo — exceto voltar para a data original, que restaura o atual.
    editSelectedTime =
      editingOriginal && $('editDate').value === editingOriginal.date
        ? String(editingOriginal.time).slice(0, 5)
        : null;
    renderEditSlotGrid();
  });
  if (typeof formatPhone === 'function') {
    $('editPhone').addEventListener('input', (event) => {
      event.target.value = formatPhone(event.target.value);
    });
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-edit]');
    if (!button) return;
    const appointment = appointments.find((a) => a.id === button.dataset.edit);
    if (appointment) openEditModal(appointment);
  });

  $('editForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = $('editError');
    const showEditError = (message) => {
      errorBox.textContent = message;
      errorBox.hidden = false;
    };
    errorBox.hidden = true;

    const price = Number(String($('editPrice').value).replace(',', '.'));
    const patch = {
      petName: $('editPetName').value.trim(),
      breed: $('editBreed').value.trim(),
      tutorName: $('editTutorName').value.trim(),
      phone: $('editPhone').value.trim(),
      service: $('editService').value,
      size: $('editSize').value,
      date: $('editDate').value,
      time: editSelectedTime,
      status: $('editStatus').value,
      notes: $('editNotes').value.trim(),
      price,
    };

    if (!patch.petName) return showEditError('Informe o nome do pet.');
    if (!patch.tutorName) return showEditError('Informe o nome do tutor.');
    if (patch.phone.replace(/\D/g, '').length < 10)
      return showEditError('Confira o telefone: precisa ter DDD e número.');
    if (!patch.date) return showEditError('Informe a data.');
    if (!patch.time) return showEditError('Escolha um horário na grade.');
    if (!Number.isFinite(price) || price < 0)
      return showEditError('Confira o valor: precisa ser zero ou maior.');

    // Aviso de conflito antes de salvar, com a agenda carregada: mover
    // para horário lotado, data bloqueada ou dia fechado é barrado
    // aqui com mensagem clara — e de novo na camada de dados, que é
    // quem decide se outra pessoa pegou a vaga nesse meio-tempo.
    const original = editingOriginal;
    const slotChanged =
      original &&
      (original.date !== patch.date || String(original.time).slice(0, 5) !== patch.time);
    const reactivated =
      original && !occupies(original) && OCCUPYING_STATUSES.includes(patch.status);
    if (OCCUPYING_STATUSES.includes(patch.status) && (slotChanged || reactivated)) {
      const settings = await ensureSettings();
      const blocked = (settings.blockedDates || []).find((entry) => entry.date === patch.date);
      if (blocked)
        return showEditError(
          `Esse dia está bloqueado${blocked.reason ? ` (${blocked.reason})` : ''}. Escolha outra data.`,
        );
      if (!(settings.days || []).includes(new Date(patch.date + 'T12:00:00').getDay()))
        return showEditError('Nesse dia a loja não atende. Escolha outra data.');
      const others = slotCounts(patch.date, editingId)[patch.time] || 0;
      if (others >= (settings.capacity || 1))
        return showEditError(
          (settings.capacity || 1) > 1
            ? `Esse horário já atingiu o limite de ${settings.capacity} agendamentos. Escolha outro horário.`
            : 'Esse horário já está ocupado por outro agendamento. Escolha outro horário.',
        );
    }

    const saveButton = $('editSave');
    saveButton.disabled = true;
    saveButton.textContent = 'Salvando...';
    const previousStatus = original ? original.status : null;
    const editedId = editingId;
    try {
      await BPDB.updateAppointment(editingId, patch);
      closeEditModal();
      // Concluir pelo modal (inclusive direto de confirmado) também
      // oferece Desfazer para o status anterior.
      if (patch.status === 'concluído' && previousStatus && previousStatus !== 'concluído') {
        showToast('Atendimento concluído.', false, {
          label: 'Desfazer',
          handler: () => undoStatusChange(editedId, previousStatus),
        });
      } else {
        showToast('Agendamento atualizado.');
      }
      await refresh();
    } catch (error) {
      showEditError(error.message);
      // Conflito de vaga: recarrega a agenda e a grade para o dono
      // ver o horário como ocupado e escolher outro.
      try {
        appointments = await BPDB.listAppointments();
        renderEditSlotGrid();
      } catch (ignored) {}
    } finally {
      saveButton.disabled = false;
      saveButton.textContent = 'Salvar alterações';
    }
  });

  // ---------- remarcar rápido ----------

  const rescheduleModal = document.createElement('div');
  rescheduleModal.className = 'modal-backdrop';
  rescheduleModal.hidden = true;
  rescheduleModal.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="rescheduleTitle">
      <div class="modal-head">
        <h2 id="rescheduleTitle">Remarcar agendamento</h2>
        <button type="button" class="modal-close" id="rescheduleClose" aria-label="Fechar">×</button>
      </div>
      <p class="confirm-text" id="rescheduleSummary"></p>
      <form id="rescheduleForm" novalidate>
        <div class="modal-grid">
          <label>Nova data *
            <input type="date" id="rescheduleDate" required />
          </label>
          <div class="modal-wide slot-field">
            <span class="slot-label" id="rescheduleSlotLabel">Novo horário *</span>
            <div id="rescheduleSlotGrid" role="group" aria-labelledby="rescheduleSlotLabel"></div>
          </div>
        </div>
        <p class="modal-error" id="rescheduleError" hidden role="alert" aria-live="assertive"></p>
        <div class="modal-actions">
          <button type="button" class="btn-small" id="rescheduleCancel">Voltar</button>
          <button type="submit" class="btn-small btn-primary" id="rescheduleSave">Confirmar remarcação</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(rescheduleModal);

  let rescheduling = null;
  let rescheduleSelectedTime = null;

  function renderRescheduleSlotGrid() {
    renderSlotGrid($('rescheduleSlotGrid'), {
      date: $('rescheduleDate').value,
      selectedTime: rescheduleSelectedTime,
      excludeId: rescheduling ? rescheduling.id : null,
      current: rescheduling,
      onSelect: (time) => {
        rescheduleSelectedTime = time;
        renderRescheduleSlotGrid();
      },
    });
  }

  async function openRescheduleModal(appointment) {
    rescheduling = appointment;
    // Atrasado remarcar para hoje em diante; futuro mantém a data
    // como ponto de partida para trocar só o horário.
    $('rescheduleDate').value = appointment.date < todayIso ? todayIso : appointment.date;
    $('rescheduleDate').min = todayIso;
    rescheduleSelectedTime =
      $('rescheduleDate').value === appointment.date ? String(appointment.time).slice(0, 5) : null;
    $('rescheduleSummary').textContent =
      `${capName(appointment.petName)} (${capName(appointment.tutorName)}) · ` +
      `${serviceLabel(appointment.service)} · hoje marcado para ` +
      `${formatDateBr(appointment.date)} às ${appointment.time}.`;
    $('rescheduleError').hidden = true;
    await ensureSettings();
    renderRescheduleSlotGrid();
    BPModal.open(rescheduleModal, $('rescheduleDate'));
  }

  function closeRescheduleModal() {
    BPModal.close(rescheduleModal);
    rescheduling = null;
    rescheduleSelectedTime = null;
  }

  $('rescheduleClose').addEventListener('click', closeRescheduleModal);
  $('rescheduleCancel').addEventListener('click', closeRescheduleModal);
  rescheduleModal.addEventListener('click', (event) => {
    if (event.target === rescheduleModal) closeRescheduleModal();
  });
  $('rescheduleDate').addEventListener('change', () => {
    rescheduleSelectedTime =
      rescheduling && $('rescheduleDate').value === rescheduling.date
        ? String(rescheduling.time).slice(0, 5)
        : null;
    renderRescheduleSlotGrid();
  });

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-reschedule]');
    if (!button) return;
    const appointment = appointments.find((a) => a.id === button.dataset.reschedule);
    if (appointment) openRescheduleModal(appointment);
  });

  $('rescheduleForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = $('rescheduleError');
    const showError = (message) => {
      errorBox.textContent = message;
      errorBox.hidden = false;
    };
    errorBox.hidden = true;
    if (!rescheduling) return;
    const date = $('rescheduleDate').value;
    const time = rescheduleSelectedTime;
    if (!date) return showError('Escolha a nova data.');
    if (!time) return showError('Escolha o novo horário na grade.');
    if (date === rescheduling.date && time === String(rescheduling.time).slice(0, 5)) {
      closeRescheduleModal();
      showToast('Horário mantido, nada foi alterado.');
      return;
    }
    const saveButton = $('rescheduleSave');
    saveButton.disabled = true;
    saveButton.textContent = 'Salvando...';
    try {
      // Pelo painel: updateAppointment direto, sem notificar o
      // próprio dono (o reagendamento do cliente é outro caminho).
      // Capacidade e data bloqueada são conferidas na camada.
      await BPDB.updateAppointment(rescheduling.id, { date, time });
      const pet = capName(rescheduling.petName);
      closeRescheduleModal();
      showToast(`${pet} remarcado para ${formatDateBr(date)} às ${time}.`);
      await refresh();
    } catch (error) {
      showError(error.message);
      try {
        appointments = await BPDB.listAppointments();
        renderRescheduleSlotGrid();
      } catch (ignored) {}
    } finally {
      saveButton.disabled = false;
      saveButton.textContent = 'Confirmar remarcação';
    }
  });

  // ---------- encaixe manual (Novo agendamento) ----------

  const newModal = document.createElement('div');
  newModal.className = 'modal-backdrop';
  newModal.hidden = true;
  newModal.innerHTML = `
    <div class="modal-card modal-card-wide" role="dialog" aria-modal="true" aria-labelledby="newTitle">
      <div class="modal-head">
        <h2 id="newTitle">Novo agendamento</h2>
        <button type="button" class="modal-close" id="newClose" aria-label="Fechar">×</button>
      </div>
      <p class="modal-origin">Encaixe manual: telefone, WhatsApp ou balcão. Não gera aviso para você mesmo.</p>
      <form id="newForm" novalidate>
        <div class="modal-grid">
          <label>Nome do pet *
            <input id="newPetName" required />
          </label>
          <label>Raça
            <input id="newBreed" />
          </label>
          <label>Nome do tutor *
            <input id="newTutorName" required />
          </label>
          <label>Telefone / WhatsApp *
            <input id="newPhone" inputmode="tel" maxlength="15" placeholder="(11) 90000-0000" />
          </label>
          <label class="modal-wide">E-mail do cliente (opcional, para vincular à conta)
            <input id="newEmail" type="email" placeholder="cliente@exemplo.com" />
            <span class="field-hint" id="newEmailHint"></span>
          </label>
          <label>Serviço
            <select id="newService">${serviceOptions}</select>
          </label>
          <label>Porte
            <select id="newSize">${sizeOptions}</select>
          </label>
          <label>Data *
            <input type="date" id="newDate" required />
          </label>
          <label>Status inicial
            <select id="newStatus">
              <option value="confirmado">Confirmado</option>
              <option value="chegou">Chegou (balcão)</option>
            </select>
          </label>
          <div class="modal-wide slot-field">
            <span class="slot-label" id="newSlotLabel">Horário *</span>
            <div id="newSlotGrid" role="group" aria-labelledby="newSlotLabel"></div>
          </div>
          <label>Valor (R$) *
            <input id="newPrice" type="number" min="0" step="0.01" inputmode="decimal" />
            <span class="field-hint" id="newPriceHint"></span>
          </label>
          <label>Observação
            <input id="newNotes" placeholder="Ex.: pet arisco, alergia a perfume" />
          </label>
        </div>
        <p class="modal-error" id="newError" hidden role="alert" aria-live="assertive"></p>
        <div class="modal-actions">
          <button type="button" class="btn-small" id="newCancel">Voltar</button>
          <button type="submit" class="btn-small btn-primary" id="newSave">Criar agendamento</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(newModal);

  let newPrices = null;
  let newSelectedTime = null;
  let newPriceTouched = false;
  let newLinkedUser = null;
  let searchUsersCache = null;

  async function loadUsersCache() {
    if (searchUsersCache) return searchUsersCache;
    if (panelUsers.length) {
      searchUsersCache = panelUsers;
      return searchUsersCache;
    }
    try {
      searchUsersCache = await BPDB.listUsers();
    } catch (error) {
      searchUsersCache = [];
    }
    return searchUsersCache;
  }

  function renderNewPriceHint() {
    const price = tablePrice(newPrices, $('newService').value, $('newSize').value);
    $('newPriceHint').textContent =
      price === null ? '' : `Tabela: ${money(price)} — edite se combinou outro valor.`;
    if (!newPriceTouched && price !== null) $('newPrice').value = price;
  }

  function renderNewSlotGrid() {
    renderSlotGrid($('newSlotGrid'), {
      date: $('newDate').value,
      selectedTime: newSelectedTime,
      excludeId: null,
      current: null,
      onSelect: (time) => {
        newSelectedTime = time;
        renderNewSlotGrid();
      },
    });
  }

  // Vínculo simples por e-mail: se houver conta com esse e-mail, o
  // encaixe nasce ligado a ela (e preenche tutor/telefone vazios);
  // sem conta, fica só com telefone, como visitante.
  let emailCheckTimer = null;
  async function checkNewEmailLink() {
    const email = $('newEmail').value.trim().toLowerCase();
    const hint = $('newEmailHint');
    newLinkedUser = null;
    if (!email) {
      hint.textContent = '';
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      hint.textContent = 'Confira o e-mail para vincular à conta do cliente.';
      return;
    }
    const users = await loadUsersCache();
    const found = users.find(
      (u) => u.role !== 'admin' && String(u.email || '').toLowerCase() === email,
    );
    if (found) {
      newLinkedUser = found;
      hint.textContent = `Cliente encontrado: ${capName(found.name)} — agendamento será vinculado à conta.`;
      if (!$('newTutorName').value.trim()) $('newTutorName').value = found.name || '';
      if (!$('newPhone').value.trim() && found.phone)
        $('newPhone').value =
          typeof formatPhone === 'function' ? formatPhone(found.phone) : found.phone;
    } else {
      hint.textContent = 'Nenhum cliente com esse e-mail: o agendamento fica sem vínculo de conta.';
    }
  }

  async function openNewModal() {
    newSelectedTime = null;
    newPriceTouched = false;
    newLinkedUser = null;
    ['newPetName', 'newBreed', 'newTutorName', 'newPhone', 'newEmail', 'newNotes'].forEach((id) => {
      $(id).value = '';
    });
    $('newEmailHint').textContent = '';
    $('newService').value = 'banho';
    $('newSize').value = 'P';
    $('newStatus').value = 'confirmado';
    $('newDate').value = todayIso;
    $('newDate').min = todayIso;
    $('newError').hidden = true;
    await ensureSettings();
    if (!newPrices) {
      try {
        newPrices = await BPDB.getPrices();
      } catch (error) {
        newPrices = BPDB.DEFAULT_PRICES;
      }
    }
    renderNewPriceHint();
    renderNewSlotGrid();
    BPModal.open(newModal, $('newPetName'));
  }

  function closeNewModal() {
    BPModal.close(newModal);
  }

  $('newClose').addEventListener('click', closeNewModal);
  $('newCancel').addEventListener('click', closeNewModal);
  newModal.addEventListener('click', (event) => {
    if (event.target === newModal) closeNewModal();
  });
  $('newService').addEventListener('change', renderNewPriceHint);
  $('newSize').addEventListener('change', renderNewPriceHint);
  $('newPrice').addEventListener('input', () => {
    newPriceTouched = true;
  });
  $('newDate').addEventListener('change', () => {
    newSelectedTime = null;
    renderNewSlotGrid();
  });
  $('newEmail').addEventListener('input', () => {
    clearTimeout(emailCheckTimer);
    emailCheckTimer = setTimeout(checkNewEmailLink, 350);
  });
  if (typeof formatPhone === 'function') {
    $('newPhone').addEventListener('input', (event) => {
      event.target.value = formatPhone(event.target.value);
    });
  }
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-new-appointment]')) openNewModal();
  });

  $('newForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = $('newError');
    const showError = (message) => {
      errorBox.textContent = message;
      errorBox.hidden = false;
    };
    errorBox.hidden = true;

    const price = Number(String($('newPrice').value).replace(',', '.'));
    const data = {
      petName: $('newPetName').value.trim(),
      breed: $('newBreed').value.trim(),
      tutorName: $('newTutorName').value.trim(),
      phone: $('newPhone').value.trim(),
      email: $('newEmail').value.trim(),
      service: $('newService').value,
      size: $('newSize').value,
      date: $('newDate').value,
      time: newSelectedTime,
      status: $('newStatus').value,
      notes: $('newNotes').value.trim(),
      price,
      origin: 'manual',
      userId: null,
    };

    if (!data.petName) return showError('Informe o nome do pet.');
    if (!data.tutorName) return showError('Informe o nome do tutor.');
    if (data.phone.replace(/\D/g, '').length < 10)
      return showError('Confira o telefone: precisa ter DDD e número.');
    if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email))
      return showError('Confira o e-mail do cliente ou deixe o campo vazio.');
    if (!data.date) return showError('Escolha a data.');
    if (data.date < todayIso)
      return showError('A data já passou. Escolha um dia de hoje em diante.');
    if (!data.time) return showError('Escolha um horário livre na grade.');
    if (!Number.isFinite(price) || price < 0)
      return showError('Confira o valor: precisa ser zero ou maior.');

    // Vínculo por e-mail conferido na hora de salvar também (o dono
    // pode ter colado o e-mail e já clicado em criar).
    if (data.email) {
      await checkNewEmailLink();
      if (newLinkedUser) data.userId = newLinkedUser.id;
    }

    const saveButton = $('newSave');
    saveButton.disabled = true;
    saveButton.textContent = 'Criando...';
    try {
      // { admin: true }: encaixe manual, preço editável, cliente sem
      // conta ok e sem notificação para o próprio dono. A trava de
      // capacidade/data bloqueada é da camada de dados.
      const created = await BPDB.createAppointment(data, { admin: true });
      closeNewModal();
      showToast(
        `Agendamento criado: ${capName(created.petName)} em ${formatDateBr(created.date)} às ${created.time}.`,
      );
      await refresh();
    } catch (error) {
      showError(error.message);
      try {
        appointments = await BPDB.listAppointments();
        renderNewSlotGrid();
      } catch (ignored) {}
    } finally {
      saveButton.disabled = false;
      saveButton.textContent = 'Criar agendamento';
    }
  });

  // ---------- busca global do topo ----------

  function highlightAppointment(id) {
    const elements = document.querySelectorAll(
      `[data-appointment-id="${String(id).replace(/"/g, '')}"]`,
    );
    if (!elements.length) {
      if ($('allTable')) {
        showToast('Esse agendamento não foi encontrado na lista.', true);
        return;
      }
      // O agendamento não está nesta página (ex.: é de outra semana e
      // o dono está na Visão geral): abre a lista completa destacando.
      window.location.href = `admin-agendamentos.html?destacar=${encodeURIComponent(id)}`;
      return;
    }
    // Tabela no desktop, cartão no celular: destaca o que está visível.
    const target =
      [...elements].find((el) =>
        window.innerWidth <= 640 ? el.classList.contains('op-card') : el.tagName === 'TR',
      ) || elements[0];
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    elements.forEach((el) => el.classList.add('flash'));
    setTimeout(() => elements.forEach((el) => el.classList.remove('flash')), 2600);
  }

  const globalSearchInput = $('globalSearch');
  const globalSearchResults = $('globalSearchResults');
  let globalSearchTimer = null;

  function closeGlobalSearch() {
    if (!globalSearchResults) return;
    globalSearchResults.hidden = true;
    globalSearchInput.setAttribute('aria-expanded', 'false');
  }

  async function runGlobalSearch() {
    const query = globalSearchInput.value.trim();
    if (query.length < 2) {
      closeGlobalSearch();
      return;
    }
    if (!appointmentsLoaded) {
      try {
        appointments = await BPDB.listAppointments();
        appointmentsLoaded = true;
      } catch (error) {
        // Sem agenda carregada, a busca ainda tenta os clientes.
      }
    }
    const users = await loadUsersCache();
    // A consulta pode ter mudado enquanto os dados carregavam.
    if (globalSearchInput.value.trim() !== query) return;

    const apptMatches = sortOperational(
      appointments.filter((a) => appointmentMatchesQuery(a, query)),
    ).slice(0, 6);
    const userMatches = users
      .filter((u) => u.role !== 'admin')
      .filter((u) => {
        const haystack = normalizeSearch(`${u.name} ${u.email} ${u.phone || ''}`);
        if (haystack.includes(normalizeSearch(query))) return true;
        const digits = query.replace(/\D/g, '');
        return (
          digits.length >= 3 &&
          String(u.phone || '')
            .replace(/\D/g, '')
            .includes(digits)
        );
      })
      .slice(0, 4);

    globalSearchResults.innerHTML = '';
    if (!apptMatches.length && !userMatches.length) {
      globalSearchResults.innerHTML =
        '<p class="global-search-empty">Nada encontrado para essa busca.</p>';
    }
    if (apptMatches.length) {
      const title = document.createElement('p');
      title.className = 'global-search-title';
      title.textContent = 'Agendamentos';
      globalSearchResults.appendChild(title);
      apptMatches.forEach((a) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'global-search-item';
        item.dataset.searchAppointment = a.id;
        item.innerHTML = `
          <strong>${escapeHtml(capName(a.petName))} · ${escapeHtml(capName(a.tutorName))}</strong>
          <span>${escapeHtml(formatDateShort(a.date))} às ${escapeHtml(a.time)} · ${escapeHtml(serviceLabel(a.service))} · ${escapeHtml(statusLabel(a.status))} · ${escapeHtml(displayPhone(a.phone))}</span>`;
        globalSearchResults.appendChild(item);
      });
    }
    if (userMatches.length) {
      const title = document.createElement('p');
      title.className = 'global-search-title';
      title.textContent = 'Clientes';
      globalSearchResults.appendChild(title);
      userMatches.forEach((u) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'global-search-item';
        item.dataset.searchUser = u.id;
        item.dataset.searchUserQuery = u.email || u.name || '';
        item.innerHTML = `
          <strong>${escapeHtml(capName(u.name))}</strong>
          <span>${escapeHtml(u.email || '—')} · ${escapeHtml(displayPhone(u.phone))}</span>`;
        globalSearchResults.appendChild(item);
      });
    }
    globalSearchResults.hidden = false;
    globalSearchInput.setAttribute('aria-expanded', 'true');
  }

  if (globalSearchInput && globalSearchResults) {
    globalSearchInput.addEventListener('input', () => {
      clearTimeout(globalSearchTimer);
      globalSearchTimer = setTimeout(runGlobalSearch, 180);
    });
    globalSearchInput.addEventListener('focus', () => {
      if (globalSearchInput.value.trim().length >= 2) runGlobalSearch();
    });
    globalSearchResults.addEventListener('click', async (event) => {
      const apptItem = event.target.closest('[data-search-appointment]');
      const userItem = event.target.closest('[data-search-user]');
      if (apptItem) {
        const id = apptItem.dataset.searchAppointment;
        closeGlobalSearch();
        if ($('allTable')) {
          // Já está em Agendamentos: abre o filtro para o registro
          // aparecer e destaca na lista.
          activeChip = 'todos';
          syncChips();
          $('searchInput').value = '';
          $('statusFilter').value = '';
          renderTables();
          highlightAppointment(id);
        } else {
          window.location.href = `admin-agendamentos.html?destacar=${encodeURIComponent(id)}`;
        }
        return;
      }
      if (userItem) {
        closeGlobalSearch();
        if ($('usersTable')) {
          // Já está em Usuários: abre a ficha direto, sem mexer nos
          // filtros que o dono deixou na lista.
          openUserFicha(userItem.dataset.searchUser);
        } else {
          window.location.href = `admin-usuarios.html?ficha=${encodeURIComponent(userItem.dataset.searchUser)}`;
        }
      }
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.global-search')) closeGlobalSearch();
    });
  }

  // ---------- tabela de preços ----------

  // Última tabela conhecida (a que está salva). É contra ela que a
  // tela sabe o que mudou, monta o resumo da confirmação e marca o
  // campo alterado. Salvar nunca mexe em agendamento já marcado: o
  // preço dele foi gravado na marcação e continua o combinado.
  let savedPrices = null;
  const clonePrices = (prices) => JSON.parse(JSON.stringify(prices));

  // Aceita "45", "45,5", "45,50", "R$ 45,50" e "1.234,56". Devolve
  // { value } ou { error } com a explicação do problema — vazio,
  // zero, negativo e texto não salvam de jeito nenhum.
  function parsePriceInput(raw) {
    const text = String(raw || '').trim();
    if (!text) return { error: 'Informe o valor.' };
    const cleaned = text.replace(/R\$/gi, '').replace(/\s/g, '');
    if (cleaned.startsWith('-')) return { error: 'O valor não pode ser negativo.' };
    let normalized = null;
    if (cleaned.includes(',')) {
      const parts = cleaned.split(',');
      if (parts.length !== 2) return { error: 'Digite só números, por exemplo 45,50.' };
      const integer = parts[0].replace(/\./g, '');
      const decimals = parts[1];
      if (!/^\d+$/.test(integer) || !/^\d+$/.test(decimals))
        return { error: 'Digite só números, por exemplo 45,50.' };
      if (decimals.length > 2) return { error: 'Use no máximo duas casas decimais (centavos).' };
      normalized = `${integer}.${decimals.padEnd(2, '0')}`;
    } else if (cleaned.includes('.')) {
      const parts = cleaned.split('.');
      if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]))
        return { error: 'Digite só números, por exemplo 45,50.' };
      if (parts[1].length > 2) return { error: 'Use no máximo duas casas decimais (centavos).' };
      normalized = `${parts[0]}.${parts[1].padEnd(2, '0')}`;
    } else if (/^\d+$/.test(cleaned)) {
      normalized = cleaned;
    } else {
      return { error: 'Digite só números, por exemplo 45,50.' };
    }
    const value = Number(normalized);
    if (!Number.isFinite(value)) return { error: 'Digite só números, por exemplo 45,50.' };
    if (value <= 0) return { error: 'O valor precisa ser maior que zero.' };
    return { value: Math.round(value * 100) / 100 };
  }

  function priceFieldError(input) {
    return document.getElementById(input.getAttribute('aria-describedby'));
  }

  // Valida um campo e pinta o erro embaixo dele. Ao sair do campo
  // (format=true), valor válido volta formatado: "45,5" vira
  // "R$ 45,50". Campo alterado em relação ao salvo ganha destaque.
  function validatePriceField(input, { format = false } = {}) {
    const parsed = parsePriceInput(input.value);
    const errorEl = priceFieldError(input);
    if (parsed.error) {
      input.classList.add('price-invalid');
      input.classList.remove('price-dirty');
      input.setAttribute('aria-invalid', 'true');
      if (errorEl) {
        errorEl.textContent = parsed.error;
        errorEl.hidden = false;
      }
      return null;
    }
    input.classList.remove('price-invalid');
    input.removeAttribute('aria-invalid');
    if (errorEl) errorEl.hidden = true;
    const saved =
      savedPrices && savedPrices[input.dataset.service]
        ? Number(savedPrices[input.dataset.service][input.dataset.size])
        : null;
    input.classList.toggle('price-dirty', saved !== null && parsed.value !== saved);
    if (format) input.value = money(parsed.value);
    return parsed.value;
  }

  async function renderPrices() {
    if (!$('priceGrid')) return;
    const prices = await BPDB.getPrices();
    savedPrices = clonePrices(prices);
    const grid = $('priceGrid');
    grid.innerHTML = `
      <span class="head">Serviço</span>
      <span class="head">Pequeno</span>
      <span class="head">Médio</span>
      <span class="head">Grande</span>`;
    if ($('pricesLoading')) $('pricesLoading').hidden = true;
    if ($('pricesError')) $('pricesError').hidden = true;
    Object.entries(BPDB.SERVICES).forEach(([service, label]) => {
      const name = document.createElement('span');
      name.className = 'service-name';
      name.textContent = label;
      grid.appendChild(name);
      ['P', 'M', 'G'].forEach((size) => {
        const field = document.createElement('div');
        field.className = 'price-field';
        const errorId = `priceError-${service}-${size}`;
        field.innerHTML = `
          <input type="text" inputmode="decimal" autocomplete="off"
            data-service="${service}" data-size="${size}"
            aria-label="${escapeHtml(label)}, porte ${escapeHtml(sizeLabel(size))}"
            aria-describedby="${errorId}" />
          <span class="price-field-error" id="${errorId}" hidden></span>`;
        const input = field.querySelector('input');
        input.value = money(prices[service][size]);
        input.addEventListener('blur', () => validatePriceField(input, { format: true }));
        input.addEventListener('input', () => {
          // Digitando de novo: o erro some e o destaque de alterado
          // acompanha, sem formatar no meio da digitação.
          const errorEl = priceFieldError(input);
          input.classList.remove('price-invalid');
          input.removeAttribute('aria-invalid');
          if (errorEl) errorEl.hidden = true;
          if ($('pricesError')) $('pricesError').hidden = true;
          const parsed = parsePriceInput(input.value);
          const saved = Number(savedPrices[service][size]);
          input.classList.toggle('price-dirty', !parsed.error && parsed.value !== saved);
        });
        grid.appendChild(field);
      });
    });
  }

  if ($('savePricesBtn'))
    $('savePricesBtn').addEventListener('click', async () => {
      if (!savedPrices) {
        showToast('Os preços ainda não carregaram. Aguarde um instante e tente de novo.', true);
        return;
      }
      const inputs = [...$('priceGrid').querySelectorAll('input[data-service]')];
      const prices = {};
      const problems = [];
      const changes = [];
      inputs.forEach((input) => {
        const value = validatePriceField(input, { format: true });
        if (value === null) {
          problems.push({
            input,
            label: `${serviceLabel(input.dataset.service)} · ${sizeLabel(input.dataset.size)}`,
            message: priceFieldError(input)?.textContent || 'Valor inválido.',
          });
          return;
        }
        prices[input.dataset.service] = prices[input.dataset.service] || {};
        prices[input.dataset.service][input.dataset.size] = value;
        const from = Number(savedPrices[input.dataset.service][input.dataset.size]);
        if (value !== from) {
          changes.push({
            label: `${serviceLabel(input.dataset.service)} · ${sizeLabel(input.dataset.size)}`,
            from,
            to: value,
          });
        }
      });

      const summary = $('pricesError');
      if (problems.length) {
        // Nada salva com campo inválido: erro por campo, resumo no
        // topo da grade e foco direto no primeiro problema.
        if (summary) {
          summary.textContent =
            `Confira ${plural(problems.length, 'campo', 'campos')} antes de salvar: ` +
            problems.map((p) => `${p.label} — ${p.message}`).join(' ');
          summary.hidden = false;
        }
        problems[0].input.focus();
        problems[0].input.select();
        return;
      }
      if (summary) summary.hidden = true;

      if (!changes.length) {
        flashSavedNote('savedNote', 'Nenhuma alteração para salvar.');
        showToast('Nenhuma alteração de preço para salvar.');
        return;
      }

      // Resumo antes de gravar: o dono confere de → para de cada
      // mudança e só então confirma.
      const confirmed = await askConfirm(
        'Salvar novos preços?',
        changes.map((c) => `${c.label}: de ${money(c.from)} para ${money(c.to)}`).join('\n') +
          '\n\nAgendamentos já marcados mantêm o preço combinado. ' +
          'A tabela nova vale para os próximos agendamentos.',
        'Salvar preços',
      );
      if (!confirmed) return;

      const button = $('savePricesBtn');
      button.disabled = true;
      button.textContent = 'Salvando...';
      try {
        await BPDB.savePrices(prices);
        savedPrices = clonePrices(prices);
        inputs.forEach((input) => validatePriceField(input, { format: true }));
        flashSavedNote('savedNote', 'Preços salvos.');
        showToast('Preços salvos. Agendamentos já marcados mantêm o preço combinado.');
      } catch (error) {
        // Erro ao salvar não perde o que foi digitado: os campos
        // ficam como estão para tentar de novo.
        showToast(
          `Não foi possível salvar os preços: ${error.message} Os valores digitados continuam na tela.`,
          true,
        );
      } finally {
        button.disabled = false;
        button.textContent = 'Salvar preços';
      }
    });

  // ---------- configurações da agenda (página própria) ----------

  const DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

  function flashSavedNote(id, text) {
    const note = $(id);
    if (!note) return;
    if (text) note.textContent = text;
    note.hidden = false;
    clearTimeout(note._timer);
    note._timer = setTimeout(() => (note.hidden = true), 3000);
  }

  // O seletor de antecedência só oferece 1/3/12/24/48h, mas o valor
  // salvo pode ser outro (configuração antiga ou feita por fora):
  // nesse caso ele entra como opção extra, para salvar sem trocar
  // o que o dono não mexeu.
  function setReminderHoursValue(hours) {
    const select = $('reminderHoursBefore');
    if (![...select.options].some((option) => option.value === String(hours))) {
      const extra = document.createElement('option');
      extra.value = String(hours);
      extra.textContent = `${hours} horas antes`;
      select.appendChild(extra);
    }
    select.value = String(hours);
  }

  function syncReminderToggle() {
    if (!$('reminderEnabled')) return;
    $('reminderHoursBefore').disabled = !$('reminderEnabled').checked;
  }

  async function renderSettings() {
    if (!$('openTime')) return;
    const settings = await ensureSettings();
    $('openTime').value = settings.openTime;
    $('closeTime').value = settings.closeTime;
    $('intervalMin').value = String(settings.intervalMin);
    $('capacity').value = String(settings.capacity);
    $('reminderEnabled').checked = settings.reminderEnabled;
    setReminderHoursValue(settings.reminderHoursBefore);
    syncReminderToggle();
    $('daysRow').innerHTML = DAY_NAMES.map(
      (name, day) => `
        <label class="day-check">
          <input type="checkbox" value="${day}" ${settings.days.includes(day) ? 'checked' : ''} />
          ${name}
        </label>`,
    ).join('');
    $('blockedDate').min = todayIso;
    renderBlockedDates(settings.blockedDates);
  }

  if ($('reminderEnabled')) $('reminderEnabled').addEventListener('change', syncReminderToggle);

  if ($('saveSettingsBtn'))
    $('saveSettingsBtn').addEventListener('click', async () => {
      const days = [...$('daysRow').querySelectorAll('input:checked')].map((input) =>
        Number(input.value),
      );
      if (!days.length) {
        showToast('Escolha pelo menos um dia de atendimento.', true);
        return;
      }
      if ($('closeTime').value <= $('openTime').value) {
        showToast('O último horário precisa ser depois da abertura.', true);
        return;
      }
      const button = $('saveSettingsBtn');
      button.disabled = true;
      try {
        // Parcial de propósito: datas bloqueadas não entram aqui, para
        // este salvamento nunca desfazer um bloqueio feito na lista.
        panelSettings = await BPDB.saveSettings({
          openTime: $('openTime').value,
          closeTime: $('closeTime').value,
          intervalMin: Number($('intervalMin').value),
          days,
          capacity: Number($('capacity').value),
          reminderEnabled: $('reminderEnabled').checked,
          reminderHoursBefore: Number($('reminderHoursBefore').value),
        });
        flashSavedNote('settingsSavedNote', 'Configurações salvas.');
      } catch (error) {
        showToast(error.message, true);
      } finally {
        button.disabled = false;
      }
    });

  // ---------- datas bloqueadas ----------

  // Futuras (incluindo hoje) primeiro, em ordem; passadas depois,
  // esmaecidas, só como histórico — remover continua possível.
  function renderBlockedDates(blockedDates) {
    if (!$('blockedList')) return;
    const list = blockedDates || [];
    const upcoming = list
      .filter((entry) => entry.date >= todayIso)
      .sort((a, b) => a.date.localeCompare(b.date));
    const past = list
      .filter((entry) => entry.date < todayIso)
      .sort((a, b) => b.date.localeCompare(a.date));

    const renderEntry = (entry, isPast) => {
      const activeThatDay = appointments.filter(
        (a) => a.date === entry.date && a.status !== 'cancelado' && a.status !== 'faltou',
      ).length;
      const item = document.createElement('div');
      item.className = 'blocked-item' + (isPast ? ' past' : '');
      item.innerHTML = `
        <div class="blocked-info">
          <strong>${formatDateBr(entry.date)}${isPast ? ' (já passou)' : ''}</strong>
          <span>${entry.reason ? escapeHtml(entry.reason) : 'Sem motivo informado'}</span>
          ${
            activeThatDay
              ? `<span class="blocked-warning">${plural(activeThatDay, 'agendamento ativo', 'agendamentos ativos')} nesse dia — bloquear não cancela ninguém.</span>`
              : ''
          }
        </div>
        <button type="button" class="btn-small cancel" data-unblock="${escapeHtml(entry.date)}">Remover</button>`;
      return item;
    };

    const container = $('blockedList');
    container.innerHTML = '';
    upcoming.forEach((entry) => container.appendChild(renderEntry(entry, false)));
    past.forEach((entry) => container.appendChild(renderEntry(entry, true)));
    if ($('blockedLoading')) $('blockedLoading').hidden = true;
    $('blockedEmpty').hidden = list.length > 0;
  }

  // Bloquear e remover salvam só blockedDates (parcial), sempre a
  // partir da configuração mais recente, para não desfazer ajustes
  // de horário/capacidade/lembrete feitos em outra aba ou tela.
  async function saveBlockedDates(mutator, savedText) {
    const settings = await BPDB.getSettings();
    const next = mutator([...(settings.blockedDates || [])]);
    if (!next) return false;
    const saved = await BPDB.saveSettings({ blockedDates: next });
    panelSettings = saved;
    renderBlockedDates(saved.blockedDates);
    flashSavedNote('blockedSavedNote', savedText);
    return true;
  }

  if ($('blockedForm'))
    $('blockedForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorBox = $('blockedError');
      const showBlockedError = (message) => {
        errorBox.textContent = message;
        errorBox.hidden = false;
      };
      errorBox.hidden = true;

      const date = $('blockedDate').value;
      const reason = $('blockedReason').value.trim();
      if (!date) return showBlockedError('Escolha a data que quer bloquear.');
      if (date < todayIso)
        return showBlockedError('Essa data já passou. Escolha um dia de hoje em diante.');

      const activeThatDay = appointments.filter(
        (a) => a.date === date && a.status !== 'cancelado' && a.status !== 'faltou',
      ).length;
      if (activeThatDay) {
        const confirmed = await askConfirm(
          'Bloquear mesmo assim?',
          `Já ${activeThatDay === 1 ? 'há 1 agendamento ativo' : `há ${activeThatDay} agendamentos ativos`} em ${formatDateBr(date)}. ` +
            'Bloquear a data não cancela ninguém, só impede agendamentos novos.',
          'Bloquear data',
        );
        if (!confirmed) return;
      }

      const button = $('blockDateBtn');
      button.disabled = true;
      try {
        const added = await saveBlockedDates(
          (current) => {
            if (current.some((entry) => entry.date === date)) {
              showBlockedError('Essa data já está bloqueada.');
              return null;
            }
            return [...current, { date, reason }];
          },
          `Data bloqueada: ${formatDateBr(date)}.`,
        );
        if (added) {
          $('blockedDate').value = '';
          $('blockedReason').value = '';
        }
      } catch (error) {
        showBlockedError(error.message);
      } finally {
        button.disabled = false;
      }
    });

  if ($('blockedList'))
    $('blockedList').addEventListener('click', async (event) => {
      const button = event.target.closest('[data-unblock]');
      if (!button) return;
      button.disabled = true;
      try {
        await saveBlockedDates(
          (current) => current.filter((entry) => entry.date !== button.dataset.unblock),
          'Bloqueio removido.',
        );
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
      }
    });

  // ---------- lembretes aos clientes ----------

  function reminderWhatsappUrl(reminder) {
    const message =
      `Olá, ${capName(reminder.tutorName)}! Lembrete da Beautiful Pets: ${capName(reminder.petName)} tem ` +
      `${serviceLabel(reminder.service)} agendado para ` +
      `${new Date(reminder.date + 'T12:00:00').toLocaleDateString('pt-BR')} às ${reminder.time}. ` +
      'Te esperamos!';
    return `https://wa.me/${whatsappPhone(reminder.phone)}?text=${encodeURIComponent(message)}`;
  }

  // Desenha a partir do cache (refresh/polling alimentam); vencidos
  // pendentes primeiro, depois os próximos e os enviados recentes.
  function renderReminders() {
    if (!$('remindersTable')) return;
    // Pendentes: vencidos primeiro e, entre eles, quem está sem
    // e-mail na frente (não recebeu confirmação, depende do
    // WhatsApp manual); depois por horário de disparo.
    const pending = remindersCache
      .filter((r) => r.status === 'pendente')
      .sort((a, b) => {
        const overdueA = new Date(a.sendAt).getTime() <= Date.now() ? 0 : 1;
        const overdueB = new Date(b.sendAt).getTime() <= Date.now() ? 0 : 1;
        if (overdueA !== overdueB) return overdueA - overdueB;
        const noEmailA = String(a.email || '').trim() ? 1 : 0;
        const noEmailB = String(b.email || '').trim() ? 1 : 0;
        if (noEmailA !== noEmailB) return noEmailA - noEmailB;
        return String(a.sendAt).localeCompare(String(b.sendAt));
      });
    const sent = remindersCache
      .filter((r) => r.status === 'enviado')
      .sort((a, b) => String(b.sentAt || '').localeCompare(String(a.sentAt || '')))
      .slice(0, 10);
    const list = [...pending, ...sent];

    const reminderCells = (reminder) => {
      const isPending = reminder.status === 'pendente';
      const overdue = isPending && new Date(reminder.sendAt).getTime() <= Date.now();
      const hasPhone = hasWhatsapp(reminder.phone);
      return {
        overdue,
        pet: `<strong>${escapeHtml(capName(reminder.petName))}${isPending ? noEmailBadge(reminder.email) : ''}</strong>
          <span>${escapeHtml(capName(reminder.tutorName))} · ${escapeHtml(reminder.phone ? displayPhone(reminder.phone) : 'sem telefone')}</span>`,
        service: escapeHtml(serviceLabel(reminder.service)),
        when: `${formatDateBr(reminder.date)}<br />às ${escapeHtml(reminder.time)}`,
        reminder: isPending
          ? `<span class="${overdue ? 'due-overdue' : ''}">${overdue ? 'Vencido — era para' : 'Dispara em'}<br />${formatDateTimeBr(reminder.sendAt)}</span>`
          : `Enviado em<br />${formatDateTimeBr(reminder.sentAt)}`,
        pill: `<span class="pill pill-reminder-${escapeHtml(reminder.status)}">${escapeHtml(capName(reminder.status))}</span>`,
        action: isPending
          ? hasPhone
            ? `<a class="btn-small whatsapp" href="${escapeHtml(reminderWhatsappUrl(reminder))}"
                 target="_blank" rel="noopener" data-reminder-send="${escapeHtml(reminder.id)}">Enviar no WhatsApp</a>`
            : '<span class="reminder-no-phone">Sem telefone válido</span>'
          : '',
      };
    };

    const table = $('remindersTable');
    table.innerHTML = '';
    list.forEach((reminder) => {
      const cells = reminderCells(reminder);
      const tr = document.createElement('tr');
      if (cells.overdue) tr.className = 'is-overdue';
      tr.innerHTML = `
        <td class="pet-cell">${cells.pet}</td>
        <td>${cells.service}</td>
        <td style="white-space: nowrap">${cells.when}</td>
        <td style="white-space: nowrap">${cells.reminder}</td>
        <td>${cells.pill}</td>
        <td class="cell-actions">${cells.action}</td>`;
      table.appendChild(tr);
    });

    const cards = $('remindersCards');
    if (cards) {
      cards.innerHTML = '';
      list.forEach((reminder) => {
        const cells = reminderCells(reminder);
        const card = document.createElement('article');
        card.className = 'op-card' + (cells.overdue ? ' is-overdue' : '');
        card.innerHTML = `
          <div class="op-card-head">
            <div class="op-card-when"><span class="op-card-time">${escapeHtml(reminder.time)}</span>
            <span class="op-card-date">${escapeHtml(formatDateShort(reminder.date))}</span></div>
            ${cells.pill}
          </div>
          <div class="pet-cell op-card-pet">${cells.pet}</div>
          <div class="op-card-meta">${cells.service} · ${cells.reminder}</div>
          <div class="op-card-actions">${cells.action}</div>`;
        cards.appendChild(card);
      });
    }

    if ($('remindersLoading')) $('remindersLoading').hidden = true;
    $('remindersEmpty').hidden = list.length > 0;
  }

  async function reloadReminders() {
    try {
      remindersCache = await BPDB.listReminders();
    } catch (error) {
      // Mantém o cache anterior; o próximo ciclo tenta de novo.
    }
    renderReminders();
    renderOpsPanel();
  }

  // Clicar abre o WhatsApp com a mensagem pronta (link normal, sem
  // preventDefault) e marca o lembrete como enviado aqui no painel.
  document.addEventListener('click', async (event) => {
    const link = event.target.closest('[data-reminder-send]');
    if (!link) return;
    link.classList.add('sending');
    link.textContent = 'Marcando como enviado...';
    try {
      await BPDB.markReminderSent(link.dataset.reminderSend);
    } catch (error) {
      showToast(error.message, true);
    }
    reloadReminders();
  });

  // Disparo automático dos vencidos quando há webhook: roda junto do
  // polling do sino. Sem webhook, processDueReminders não marca nada
  // e o pendente continua esperando o envio manual acima.
  async function processRemindersSafely() {
    try {
      const result = await BPDB.processDueReminders();
      if (result && result.sent > 0) await reloadReminders();
      return result;
    } catch (error) {
      return null;
    }
  }

  // ---------- gestão de usuários e ficha do cliente ----------

  // Lista de quem tem conta no site, sem endereço completo exposto
  // (só bairro/cidade; o endereço inteiro fica na ficha). Bloquear/
  // excluir é só status: nada é apagado do banco, os agendamentos
  // continuam lá, e a pessoa some da lista padrão (só aparece
  // filtrando por bloqueados/excluídos). Clicar no nome ou no número
  // de agendamentos abre a ficha: contato, pets, histórico, total
  // gasto, faltas/cancelamentos, próximo atendimento e as
  // observações do dono (adminNotes, que o cliente nunca vê).
  const USER_STATUS_LABEL = { ativo: 'Ativo', bloqueado: 'Bloqueado', excluido: 'Excluído' };

  // Endereço resumido da lista: bairro e cidade bastam para o dono
  // reconhecer a região sem expor rua e número na tela principal.
  function userAreaSummary(u) {
    const parts = [u.neighborhood, u.city].filter(Boolean);
    return parts.length ? parts.join(' · ') : '';
  }

  // Endereço completo, só dentro da ficha do cliente.
  function userAddressSummary(u) {
    const parts = [
      [u.street, u.number].filter(Boolean).join(', '),
      u.complement,
      u.neighborhood,
      u.city,
      u.cep,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : '—';
  }

  function userWhatsappUrl(u) {
    const message = `Olá, ${capName(u.name)}! Aqui é da Beautiful Pets.`;
    return `https://wa.me/${whatsappPhone(u.phone)}?text=${encodeURIComponent(message)}`;
  }

  // Agendamentos da pessoa: só vínculo de verdade, pelo userId da
  // conta. Agendamento de visitante (sem conta) não entra na ficha
  // de ninguém — nem por e-mail parecido, nem na do administrador.
  // Encaixe manual vinculado pelo dono já nasce com userId.
  function userAppointments(u) {
    return appointments.filter((a) => a.userId && a.userId === u.id).sort(byDateTime);
  }

  function userStats(u) {
    const list = userAppointments(u);
    const done = list.filter((a) => a.status === 'concluído');
    const next = list.find((a) => isActive(a) && apptDateTime(a).getTime() >= Date.now());
    return {
      list,
      total: list.length,
      doneCount: done.length,
      totalSpent: sum(done),
      misses: list.filter((a) => a.status === 'faltou').length,
      cancels: list.filter((a) => a.status === 'cancelado').length,
      lastDone: done.length ? done[done.length - 1] : null,
      next: next || null,
    };
  }

  // Pets cadastrados por usuário, com cache: a lista busca uma vez
  // por cliente e a ficha atualiza o cache ao abrir. Se a leitura
  // falhar, a lista cai para os nomes de pet dos agendamentos.
  const userPetsCache = new Map();
  async function loadUserPets(u) {
    if (userPetsCache.has(u.id)) return userPetsCache.get(u.id);
    let pets = [];
    try {
      pets = await BPDB.listPets(u.id);
    } catch (error) {
      pets = [];
    }
    userPetsCache.set(u.id, pets);
    return pets;
  }

  function userPetNames(u, stats) {
    const registered = (userPetsCache.get(u.id) || []).map((pet) => capName(pet.name));
    if (registered.length) return registered;
    return [...new Set(stats.list.map((a) => capName(a.petName)))];
  }

  function userActionButtons(u) {
    const edit = `<button type="button" class="btn-small edit" data-user-edit="${escapeHtml(u.id)}">Editar</button>`;
    // Conta de administrador não se bloqueia nem se exclui por aqui,
    // para o dono nunca se trancar para fora do próprio painel.
    if (u.role === 'admin') return edit;
    if (u.status === 'bloqueado') {
      return `${edit}
        <button type="button" class="btn-small done" data-user-action="ativo" data-id="${escapeHtml(u.id)}">Desbloquear</button>
        <button type="button" class="btn-small cancel" data-user-action="excluido" data-id="${escapeHtml(u.id)}">Excluir</button>`;
    }
    if (u.status === 'excluido') {
      return `${edit}
        <button type="button" class="btn-small done" data-user-action="ativo" data-id="${escapeHtml(u.id)}">Restaurar</button>`;
    }
    return `${edit}
      <button type="button" class="btn-small block" data-user-action="bloqueado" data-id="${escapeHtml(u.id)}">Bloquear acesso</button>
      <button type="button" class="btn-small cancel" data-user-action="excluido" data-id="${escapeHtml(u.id)}">Excluir</button>`;
  }

  async function renderUsers() {
    if (!$('usersTable')) return;
    panelUsers = await BPDB.listUsers();
    searchUsersCache = panelUsers;
    // Pets de quem ainda não está no cache (uma leitura por cliente;
    // depois disso a busca/filtro redesenha sem ir ao banco).
    await Promise.all(panelUsers.filter((u) => u.role !== 'admin').map((u) => loadUserPets(u)));
    const query = $('userSearchInput').value.trim();
    const status = $('userStatusFilter').value;
    const extra = $('userExtraFilter') ? $('userExtraFilter').value : '';
    const inactiveLimit = addDaysIso(todayIso, -60);
    const withStats = panelUsers.map((u) => ({ user: u, stats: userStats(u) }));
    const filtered = withStats
      .filter(({ user: u }) => !status || (u.status || 'ativo') === status)
      .filter(({ stats }) => {
        if (extra === 'faltas') return stats.misses > 0;
        if (extra === 'inativos')
          return !stats.next && stats.lastDone && stats.lastDone.date <= inactiveLimit;
        return true;
      })
      .filter(
        ({ user: u, stats }) =>
          !query ||
          normalizeSearch(
            `${u.name} ${u.email} ${u.phone || ''} ${u.neighborhood || ''} ${u.city || ''} ` +
              userPetNames(u, stats).join(' '),
          ).includes(normalizeSearch(query)) ||
          (query.replace(/\D/g, '').length >= 3 &&
            String(u.phone || '')
              .replace(/\D/g, '')
              .includes(query.replace(/\D/g, ''))),
      );
    if ($('usersCounter')) {
      const extras = [];
      if (status) extras.push(USER_STATUS_LABEL[status].toLowerCase() + 's');
      if (extra === 'faltas') extras.push('com faltas');
      if (extra === 'inativos') extras.push('inativos há 60+ dias');
      if (query) extras.push(`busca “${query}”`);
      $('usersCounter').textContent =
        plural(filtered.length, 'usuário', 'usuários') +
        (extras.length ? ` · ${extras.join(' · ')}` : '');
    }
    const table = $('usersTable');
    table.innerHTML = '';
    const cards = $('usersCards');
    if (cards) cards.innerHTML = '';
    filtered.forEach(({ user: u, stats }) => {
      const name = u.name ? capName(u.name) : '(sem nome)';
      const area = userAreaSummary(u);
      const pets = userPetNames(u, stats);
      const pill = `<span class="pill pill-user-${escapeHtml(u.status || 'ativo')}">${USER_STATUS_LABEL[u.status || 'ativo']}</span>`;
      const whatsapp = hasWhatsapp(u.phone)
        ? ` <a class="whatsapp-link" href="${escapeHtml(userWhatsappUrl(u))}" target="_blank" rel="noopener" title="Chamar ${escapeHtml(name)} no WhatsApp">WhatsApp</a>`
        : '';
      const lastCell = stats.lastDone
        ? `<strong>${escapeHtml(formatDateShort(stats.lastDone.date))}</strong><span>${escapeHtml(serviceLabel(stats.lastDone.service))} · ${escapeHtml(capName(stats.lastDone.petName))}</span>`
        : '<span>Nunca concluiu</span>';
      const nextCell = stats.next
        ? `<strong>${escapeHtml(formatDateShort(stats.next.date))} às ${escapeHtml(stats.next.time)}</strong><span>${escapeHtml(capName(stats.next.petName))} · ${escapeHtml(serviceLabel(stats.next.service))}</span>`
        : '<span>—</span>';
      const nameButton = `<button type="button" class="link-button" data-user-ficha="${escapeHtml(u.id)}" title="Abrir a ficha de ${escapeHtml(name)}">${escapeHtml(name)}</button>${u.role === 'admin' ? ' · administrador' : ''}`;
      const countButton = `<button type="button" class="link-button count-button" data-user-ficha="${escapeHtml(u.id)}" title="Ver o histórico de ${escapeHtml(name)}">${stats.total}</button>`;
      const tr = document.createElement('tr');
      tr.dataset.userId = u.id;
      tr.innerHTML = `
        <td class="pet-cell"><strong>${nameButton}</strong>
          <span>${escapeHtml(u.email || '—')}${area ? ` · ${escapeHtml(area)}` : ''}</span></td>
        <td>${escapeHtml(displayPhone(u.phone))}${whatsapp}</td>
        <td>${pets.length ? escapeHtml(pets.join(', ')) : '—'}</td>
        <td class="pet-cell">${lastCell}</td>
        <td class="pet-cell">${nextCell}</td>
        <td>${countButton}</td>
        <td>${pill}</td>
        <td class="cell-actions">${userActionButtons(u)}</td>`;
      table.appendChild(tr);
      if (cards) {
        const card = document.createElement('article');
        card.className = 'op-card';
        card.dataset.userId = u.id;
        card.innerHTML = `
          <div class="op-card-head">
            <div class="pet-cell op-card-pet"><strong>${nameButton}</strong>
            <span>${escapeHtml(u.email || '—')}${area ? ` · ${escapeHtml(area)}` : ''}</span>
            <span>${escapeHtml(displayPhone(u.phone))}${whatsapp}</span></div>
            ${pill}
          </div>
          <div class="op-card-meta">
            ${pets.length ? `Pets: ${escapeHtml(pets.join(', '))} · ` : ''}${countButton} ${stats.total === 1 ? 'agendamento' : 'agendamentos'}
            ${stats.lastDone ? ` · último ${escapeHtml(formatDateShort(stats.lastDone.date))}` : ''}
            ${stats.next ? ` · próximo ${escapeHtml(formatDateShort(stats.next.date))} às ${escapeHtml(stats.next.time)}` : ''}
            ${stats.misses ? ` · ${plural(stats.misses, 'falta', 'faltas')}` : ''}
          </div>
          <div class="op-card-actions">${userActionButtons(u)}</div>`;
        cards.appendChild(card);
      }
    });
    if ($('usersLoading')) $('usersLoading').hidden = true;
    $('usersEmpty').hidden = filtered.length > 0;
  }

  if ($('userSearchInput')) $('userSearchInput').addEventListener('input', renderUsers);
  if ($('userStatusFilter')) $('userStatusFilter').addEventListener('change', renderUsers);
  if ($('userExtraFilter')) $('userExtraFilter').addEventListener('change', renderUsers);

  // ---------- ficha do cliente ----------

  const fichaModal = document.createElement('div');
  fichaModal.className = 'modal-backdrop';
  fichaModal.hidden = true;
  fichaModal.innerHTML = `
    <div class="modal-card modal-card-wide ficha-card" role="dialog" aria-modal="true" aria-labelledby="fichaTitle">
      <div class="modal-head">
        <h2 id="fichaTitle">Ficha do cliente</h2>
        <button type="button" class="modal-close" id="fichaClose" aria-label="Fechar">×</button>
      </div>
      <div id="fichaBody"></div>
      <div class="ficha-notes">
        <label for="fichaAdminNotes">Observações do dono</label>
        <p class="ficha-notes-hint">
          Anotação interna da loja sobre este cliente. Só o painel vê — o cliente não enxerga
          este campo na conta dele.
        </p>
        <textarea id="fichaAdminNotes" rows="3"
          placeholder="Ex.: prefere horário da manhã; pet medroso com secador..."></textarea>
        <p class="modal-error" id="fichaNotesError" hidden role="alert"></p>
        <div class="ficha-notes-actions">
          <span class="saved-note" id="fichaNotesSaved" role="status" aria-live="polite" hidden>
            Observação salva.
          </span>
          <button type="button" class="btn-small btn-primary" id="fichaNotesSave">
            Salvar observação
          </button>
        </div>
      </div>
      <div class="modal-actions ficha-actions" id="fichaActions"></div>
    </div>`;
  document.body.appendChild(fichaModal);

  let fichaUserId = null;

  function closeFichaModal() {
    if (fichaModal.hidden) return;
    BPModal.close(fichaModal);
    fichaUserId = null;
  }

  function fichaPetsHtml(pets, stats) {
    if (pets === null) return '<p class="ficha-empty">Carregando pets...</p>';
    if (!pets.length) {
      const fromHistory = [...new Set(stats.list.map((a) => capName(a.petName)))];
      return `<p class="ficha-empty">Nenhum pet cadastrado na conta.${
        fromHistory.length
          ? ` Nos agendamentos aparece: ${escapeHtml(fromHistory.join(', '))}.`
          : ''
      }</p>`;
    }
    return `<ul class="ficha-pets">${pets
      .map(
        (pet) => `
        <li>
          <strong>${escapeHtml(capName(pet.name))}</strong>
          <span>${escapeHtml(pet.breed ? capName(pet.breed) : 'Raça não informada')}${
            pet.size ? ` · porte ${escapeHtml(sizeLabel(pet.size).toLowerCase())}` : ''
          }</span>
          ${pet.notes ? `<span class="note-line">Obs.: ${escapeHtml(pet.notes)}</span>` : ''}
        </li>`,
      )
      .join('')}</ul>`;
  }

  async function openUserFicha(userOrId) {
    const id = typeof userOrId === 'string' ? userOrId : userOrId && userOrId.id;
    let u = panelUsers.find((item) => item.id === id) || null;
    if (!u) {
      // Veio da busca global em outra página ou a lista ainda não
      // carregou: busca os usuários antes de abrir.
      try {
        panelUsers = await BPDB.listUsers();
        searchUsersCache = panelUsers;
        u = panelUsers.find((item) => item.id === id) || null;
      } catch (error) {
        u = null;
      }
    }
    if (!u) {
      showToast('Cliente não encontrado.', true);
      return;
    }
    fichaUserId = u.id;
    const stats = userStats(u);
    const name = u.name ? capName(u.name) : '(sem nome)';
    const created = u.createdAt ? new Date(u.createdAt).toLocaleDateString('pt-BR') : '—';
    const history = stats.list.slice().sort((a, b) => byDateTime(b, a));
    $('fichaTitle').textContent = `Ficha de ${name}`;
    $('fichaBody').innerHTML = `
      <div class="ficha-head">
        <span class="pill pill-user-${escapeHtml(u.status || 'ativo')}">${USER_STATUS_LABEL[u.status || 'ativo']}</span>
        ${u.role === 'admin' ? '<span class="origin-badge">Administrador</span>' : ''}
        <span class="ficha-since">Cliente desde ${escapeHtml(created)}</span>
      </div>
      <div class="ficha-contact">
        <div><span>E-mail</span><strong>${escapeHtml(u.email || '—')}</strong></div>
        <div><span>Telefone</span><strong>${escapeHtml(displayPhone(u.phone))}</strong></div>
        <div><span>Bairro / cidade</span><strong>${escapeHtml(userAreaSummary(u) || '—')}</strong></div>
        <div class="ficha-contact-wide"><span>Endereço</span><strong>${escapeHtml(userAddressSummary(u))}</strong></div>
      </div>
      <div class="ficha-stats">
        <div><span>Total gasto (concluídos)</span><strong>${money(stats.totalSpent)}</strong></div>
        <div><span>Concluídos</span><strong>${stats.doneCount}</strong></div>
        <div><span>Faltas</span><strong>${stats.misses}</strong></div>
        <div><span>Cancelamentos</span><strong>${stats.cancels}</strong></div>
        <div><span>Próximo agendamento</span><strong class="ficha-next">${
          stats.next
            ? `${escapeHtml(formatDateShort(stats.next.date))} às ${escapeHtml(stats.next.time)} · ${escapeHtml(capName(stats.next.petName))}`
            : 'Nenhum marcado'
        }</strong></div>
      </div>
      <h3 class="ficha-section-title">Pets cadastrados</h3>
      <div id="fichaPets">${fichaPetsHtml(null, stats)}</div>
      <h3 class="ficha-section-title">Histórico de agendamentos</h3>
      ${
        history.length
          ? `<div class="ficha-history">${history
              .map(
                (a) => `
            <div class="ficha-history-row">
              <span class="ficha-history-when">${escapeHtml(formatDateShort(a.date))} · ${escapeHtml(a.time)}</span>
              <span class="ficha-history-what">
                <strong>${escapeHtml(capName(a.petName))}</strong>
                ${escapeHtml(serviceLabel(a.service))} · porte ${escapeHtml(sizeLabel(a.size).toLowerCase())}
                ${a.origin === 'manual' ? '<span class="origin-badge">Manual</span>' : ''}
              </span>
              ${statusPill(a)}
              <strong class="ficha-history-price">${money(a.price)}</strong>
            </div>`,
              )
              .join('')}</div>`
          : '<p class="ficha-empty">Nenhum agendamento ainda.</p>'
      }`;
    $('fichaAdminNotes').value = u.adminNotes || '';
    $('fichaNotesError').hidden = true;
    $('fichaNotesSaved').hidden = true;
    $('fichaActions').innerHTML = `
      ${
        hasWhatsapp(u.phone)
          ? `<a class="btn-small whatsapp" href="${escapeHtml(userWhatsappUrl(u))}" target="_blank" rel="noopener">Chamar no WhatsApp</a>`
          : ''
      }
      ${userActionButtons(u)}
      <button type="button" class="btn-small" id="fichaCloseBtn">Fechar</button>`;
    $('fichaCloseBtn').addEventListener('click', closeFichaModal);
    BPModal.open(fichaModal, $('fichaClose'));

    // Pets cadastrados chegam depois (leitura própria); se o dono
    // fechar ou trocar de cliente no meio, a resposta velha é
    // descartada.
    userPetsCache.delete(u.id);
    const pets = await loadUserPets(u);
    if (fichaUserId === u.id && $('fichaPets')) {
      $('fichaPets').innerHTML = fichaPetsHtml(pets, stats);
    }
  }

  $('fichaClose').addEventListener('click', closeFichaModal);
  fichaModal.addEventListener('click', (event) => {
    if (event.target === fichaModal) closeFichaModal();
  });
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-user-ficha]');
    if (button) openUserFicha(button.dataset.userFicha);
  });

  $('fichaNotesSave').addEventListener('click', async () => {
    if (!fichaUserId) return;
    const button = $('fichaNotesSave');
    const errorBox = $('fichaNotesError');
    errorBox.hidden = true;
    button.disabled = true;
    button.textContent = 'Salvando...';
    try {
      const saved = await BPDB.updateUserByAdmin(fichaUserId, {
        adminNotes: $('fichaAdminNotes').value,
      });
      const index = panelUsers.findIndex((item) => item.id === fichaUserId);
      if (index >= 0) panelUsers[index] = { ...panelUsers[index], ...saved };
      searchUsersCache = panelUsers;
      flashSavedNote('fichaNotesSaved', 'Observação salva.');
      showToast('Observação do dono salva. O cliente não vê esse campo.');
    } catch (error) {
      errorBox.textContent = `Não foi possível salvar a observação: ${error.message}`;
      errorBox.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Salvar observação';
    }
  });

  // Modal de edição do usuário: para quando a pessoa não está
  // conseguindo corrigir os próprios dados. E-mail é o login, não muda.
  const userModal = document.createElement('div');
  userModal.className = 'modal-backdrop';
  userModal.hidden = true;
  userModal.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="userEditTitle">
      <div class="modal-head">
        <h2 id="userEditTitle">Editar usuário</h2>
        <button type="button" class="modal-close" id="userEditClose" aria-label="Fechar">×</button>
      </div>
      <form id="userEditForm" novalidate>
        <div class="modal-grid">
          <label>Nome completo
            <input id="userEditName" />
          </label>
          <label>E-mail (login, não muda)
            <input id="userEditEmail" readonly />
          </label>
          <label>Telefone / WhatsApp
            <input id="userEditPhone" inputmode="tel" maxlength="15" placeholder="(11) 90000-0000" />
          </label>
          <label>CEP
            <input id="userEditCep" inputmode="numeric" maxlength="9" placeholder="00000-000" />
          </label>
          <label>Rua
            <input id="userEditStreet" />
          </label>
          <label>Número
            <input id="userEditNumber" />
          </label>
          <label>Complemento
            <input id="userEditComplement" />
          </label>
          <label>Bairro
            <input id="userEditNeighborhood" />
          </label>
          <label>Cidade
            <input id="userEditCity" />
          </label>
        </div>
        <p class="modal-error" id="userEditError" hidden role="alert" aria-live="assertive"></p>
        <div class="modal-actions">
          <button type="button" class="btn-small" id="userEditCancel">Voltar</button>
          <button type="submit" class="btn-small btn-primary" id="userEditSave">Salvar alterações</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(userModal);

  let editingUserId = null;

  function openUserModal(u) {
    editingUserId = u.id;
    $('userEditName').value = u.name || '';
    $('userEditEmail').value = u.email || '';
    $('userEditPhone').value =
      typeof formatPhone === 'function' ? formatPhone(u.phone || '') : u.phone || '';
    $('userEditCep').value = u.cep || '';
    $('userEditStreet').value = u.street || '';
    $('userEditNumber').value = u.number || '';
    $('userEditComplement').value = u.complement || '';
    $('userEditNeighborhood').value = u.neighborhood || '';
    $('userEditCity').value = u.city || '';
    $('userEditError').hidden = true;
    BPModal.open(userModal, $('userEditName'));
  }

  function closeUserModal() {
    BPModal.close(userModal);
    editingUserId = null;
  }

  $('userEditClose').addEventListener('click', closeUserModal);
  $('userEditCancel').addEventListener('click', closeUserModal);
  userModal.addEventListener('click', (event) => {
    if (event.target === userModal) closeUserModal();
  });
  if (typeof formatPhone === 'function') {
    $('userEditPhone').addEventListener('input', (event) => {
      event.target.value = formatPhone(event.target.value);
    });
  }
  $('userEditCep').addEventListener('input', (event) => {
    const digits = event.target.value.replace(/\D/g, '').slice(0, 8);
    event.target.value = digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
  });

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-user-edit]');
    if (!button) return;
    const target = panelUsers.find((u) => u.id === button.dataset.userEdit);
    if (target) {
      closeFichaModal();
      openUserModal(target);
    }
  });

  $('userEditForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = $('userEditError');
    errorBox.hidden = true;
    const phone = $('userEditPhone').value.trim();
    if (phone && phone.replace(/\D/g, '').length < 10) {
      errorBox.textContent = 'Confira o telefone: precisa ter DDD e número.';
      errorBox.hidden = false;
      return;
    }
    const saveButton = $('userEditSave');
    saveButton.disabled = true;
    saveButton.textContent = 'Salvando...';
    try {
      await BPDB.updateUserByAdmin(editingUserId, {
        name: $('userEditName').value,
        phone,
        cep: $('userEditCep').value,
        street: $('userEditStreet').value,
        number: $('userEditNumber').value,
        complement: $('userEditComplement').value,
        neighborhood: $('userEditNeighborhood').value,
        city: $('userEditCity').value,
      });
      closeUserModal();
      showToast('Usuário atualizado.');
      await renderUsers();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      saveButton.disabled = false;
      saveButton.textContent = 'Salvar alterações';
    }
  });

  // Confirmação de bloquear / excluir / desbloquear / restaurar,
  // sempre explicando a consequência antes: bloquear derruba a
  // sessão e impede login/agendamento pela conta; excluir é lógico
  // (dados e histórico ficam guardados e dá para restaurar). Nas
  // ações destrutivas o foco nasce no "Voltar", não no confirmar.
  const USER_ACTION_TEXT = {
    bloqueado: {
      title: 'Bloquear acesso?',
      text: (u) =>
        `${capName(u.name) === '—' ? u.email : capName(u.name)} perde o acesso na hora: se estiver logado(a), a sessão deixa de valer, e não consegue mais entrar nem agendar pela conta. ` +
        'Os dados, os pets e o histórico de agendamentos continuam guardados, e você pode desbloquear quando quiser.',
      ok: 'Bloquear acesso',
    },
    excluido: {
      title: 'Excluir usuário?',
      text: (u) =>
        `${capName(u.name) === '—' ? u.email : capName(u.name)} sai da lista de ativos e não consegue mais entrar nem agendar pela conta (a sessão, se houver, deixa de valer). ` +
        'A exclusão é só lógica: nada é apagado do banco — dados, pets e histórico ficam guardados — e dá para restaurar filtrando por "Excluídos".',
      ok: 'Excluir usuário',
    },
    ativo: {
      title: 'Devolver o acesso?',
      text: (u) => `${u.name || u.email} volta a conseguir entrar na conta normalmente.`,
      ok: 'Desbloquear / restaurar',
    },
  };

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-user-action]');
    if (!button) return;
    const target = panelUsers.find((u) => u.id === button.dataset.id);
    if (!target) return;
    const nextStatus = button.dataset.userAction;
    const copy = USER_ACTION_TEXT[nextStatus];
    closeFichaModal();
    pendingUserAction = { id: target.id, status: nextStatus };
    genericConfirmResolve = null;
    $('confirmTitle').textContent = copy.title;
    $('confirmText').textContent = copy.text(target);
    $('confirmOk').textContent =
      nextStatus === 'ativo'
        ? target.status === 'excluido'
          ? 'Restaurar usuário'
          : 'Desbloquear usuário'
        : copy.ok;
    $('confirmOk').classList.toggle('btn-danger', nextStatus !== 'ativo');
    BPModal.open(confirmModal, nextStatus === 'ativo' ? $('confirmOk') : $('confirmCancel'));
  });

  $('confirmOk').addEventListener('click', async () => {
    if (genericConfirmResolve) {
      const resolve = genericConfirmResolve;
      genericConfirmResolve = null;
      BPModal.close(confirmModal);
      resolve(true);
      return;
    }
    if (!pendingUserAction) return;
    const button = $('confirmOk');
    button.disabled = true;
    try {
      await BPDB.updateUserByAdmin(pendingUserAction.id, { status: pendingUserAction.status });
      closeConfirmModal();
      showToast('Usuário atualizado.');
      await renderUsers();
    } catch (error) {
      showToast(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  // ---------- notificações ----------

  let knownNotificationIds = null;
  // Não-lidas capturadas na abertura do sino: abrir marca tudo como
  // lido, mas nesta abertura elas continuam sinalizadas com o selo
  // "Nova" e o fundo destacado, para o dono saber o que acabou de
  // chegar. Ao fechar, o selo some na próxima abertura.
  let notifSessionUnread = new Set();

  function timeAgo(isoString) {
    const when = new Date(isoString).getTime();
    if (!Number.isFinite(when)) return '';
    const minutes = Math.floor((Date.now() - when) / 60000);
    if (minutes < 1) return 'agora mesmo';
    if (minutes < 60) return `há ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `há ${hours} h`;
    return `há ${plural(Math.floor(hours / 24), 'dia', 'dias')}`;
  }

  async function renderNotifications(announceNew) {
    const notifications = await BPDB.listNotifications();
    const unread = notifications.filter((n) => !n.read).length;
    const badge = $('bellBadge');
    badge.hidden = unread === 0;
    badge.textContent = unread;

    // Chegou notificação nova desde a última olhada: sino balança
    // e a agenda recarrega para o agendamento já aparecer na lista.
    if (knownNotificationIds && announceNew) {
      const hasNew = notifications.some((n) => !knownNotificationIds.has(n.id));
      if (hasNew) {
        const bell = $('bellBtn');
        bell.classList.remove('ring');
        void bell.offsetWidth;
        bell.classList.add('ring');
        refresh();
      }
    }
    knownNotificationIds = new Set(notifications.map((n) => n.id));

    const list = $('notifList');
    list.innerHTML = '';
    if (!notifications.length) {
      list.innerHTML =
        '<p class="notif-empty">Nenhuma notificação ainda.<br>Quando um cliente agendar, cancelar ou reagendar, aparece aqui.</p>';
      return notifications;
    }
    notifications.forEach((n) => {
      const item = document.createElement('button');
      item.type = 'button';
      const isCancel = n.type === 'cancelamento';
      const isReschedule = n.type === 'reagendamento';
      // Lembrete vencido (se a camada um dia gerar esse aviso) tem a
      // mesma prioridade visual do cancelamento: borda forte e selo.
      const isReminderOverdue = /lembrete/.test(String(n.type || ''));
      const isNew = !n.read || notifSessionUnread.has(n.id);
      item.className =
        'notif-item' +
        (isNew ? ' unread' : '') +
        (isCancel ? ' cancel priority' : '') +
        (isReminderOverdue ? ' reminder-overdue priority' : '') +
        (isReschedule ? ' reschedule' : '');
      // Registro antigo ou incompleto não pode derrubar a lista:
      // data inválida vira texto vazio e o resto continua clicável.
      const parsedDate = n.date ? new Date(n.date + 'T12:00:00') : null;
      const date =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toLocaleDateString('pt-BR')
          : '';
      const title = isCancel
        ? '✕ Cancelamento'
        : isReminderOverdue
          ? 'Lembrete vencido'
          : isReschedule
            ? '↻ Reagendamento'
            : 'Novo agendamento';
      // Reagendamento mostra de onde para onde foi, com os campos
      // próprios da notificação; registro antigo sem eles cai para
      // a data/horário atual do agendamento.
      const rescheduleLine = isReschedule
        ? `<span class="reschedule-line" style="display:block">${
            n.oldDate
              ? `${new Date(n.oldDate + 'T12:00:00').toLocaleDateString('pt-BR')} às ${escapeHtml(n.oldTime)}`
              : 'Horário anterior'
          } → ${
            n.newDate
              ? `${new Date(n.newDate + 'T12:00:00').toLocaleDateString('pt-BR')} às ${escapeHtml(n.newTime)}`
              : `${date} às ${escapeHtml(n.time)}`
          }</span>`
        : '';
      item.innerHTML = `
        <span class="title">${isNew ? '<span class="notif-dot" aria-hidden="true"></span>' : ''}${title}: ${escapeHtml(capName(n.petName))} (${escapeHtml(capName(n.tutorName))})${isNew ? ' <span class="notif-new-badge">Nova</span>' : ''}</span>
        <span class="meta" style="display:block">${escapeHtml(serviceLabel(n.service))} · ${date} às ${escapeHtml(n.time || '')} · ${money(Number(n.price) || 0)}</span>
        ${rescheduleLine}
        ${
          (isCancel || isReschedule) && n.reason
            ? `<span class="reason" style="display:block">Motivo: ${escapeHtml(n.reason)}</span>`
            : ''
        }
        <span class="when" style="display:block">${timeAgo(n.createdAt)}</span>`;
      item.addEventListener('click', async () => {
        try {
          await BPDB.markNotificationRead(n.id);
        } catch (error) {
          // Mesmo sem marcar, o clique leva ao agendamento.
        }
        setNotifPanel(false);
        await renderNotifications(false);
        highlightAppointment(n.appointmentId);
      });
      list.appendChild(item);
    });
    return notifications;
  }

  // Abrir o sino marca tudo como lido e zera o selo, mas as que
  // estavam não-lidas são capturadas antes e ganham o selo "Nova"
  // nesta abertura. O dropdown sempre reabre no topo da lista.
  function setNotifPanel(open) {
    $('notifPanel').hidden = !open;
    $('bellBtn').setAttribute('aria-expanded', String(open));
    if (!open) notifSessionUnread = new Set();
  }

  $('bellBtn').addEventListener('click', async (event) => {
    event.stopPropagation();
    const opening = $('notifPanel').hidden;
    if (!opening) {
      setNotifPanel(false);
      return;
    }
    setNotifPanel(true);
    $('notifList').scrollTop = 0;
    $('notifPanel').scrollTop = 0;
    try {
      const before = await BPDB.listNotifications();
      notifSessionUnread = new Set(before.filter((n) => !n.read).map((n) => n.id));
    } catch (error) {
      notifSessionUnread = new Set();
    }
    try {
      await BPDB.markNotificationRead('all');
    } catch (error) {
      // Sem conseguir marcar, a lista ainda abre; o selo volta na
      // próxima atualização em vez de travar o clique.
    }
    await renderNotifications(false);
    $('notifList').scrollTop = 0;
    $('notifPanel').scrollTop = 0;
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.bell-wrap')) setNotifPanel(false);
  });
  $('markAllBtn').addEventListener('click', async () => {
    try {
      await BPDB.markNotificationRead('all');
    } catch (error) {
      showToast('Não foi possível marcar as notificações como lidas.', true);
    }
    notifSessionUnread = new Set();
    renderNotifications(false);
  });

  // Escape fecha o que estiver aberto por cima: modais, sino e busca.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!confirmModal.hidden) closeConfirmModal();
    else if (!newModal.hidden) closeNewModal();
    else if (!rescheduleModal.hidden) closeRescheduleModal();
    else if (!editModal.hidden) closeEditModal();
    else if (!userModal.hidden) closeUserModal();
    else if (!fichaModal.hidden) closeFichaModal();
    else if (!$('notifPanel').hidden) {
      setNotifPanel(false);
      $('bellBtn').focus();
    } else closeGlobalSearch();
  });

  // Polling leve: de 15 em 15 segundos procura agendamento novo,
  // para o dono não precisar recarregar a página. No mesmo ciclo,
  // dispara os lembretes vencidos pelo webhook (quando configurado)
  // e atualiza a lista de lembretes e o painel do dia.
  async function pollCycle() {
    // Aba oculta não gasta rede nem bateria: o ciclo pausa e roda
    // na hora em que o dono volta para a aba.
    if (document.hidden) return;
    await processRemindersSafely();
    if ($('remindersTable')) await reloadReminders();
    try {
      await renderNotifications(true);
    } catch (error) {
      // Falha passageira de rede/banco não pode quebrar o painel:
      // o próximo ciclo tenta de novo.
    }
  }
  setInterval(pollCycle, 15000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pollCycle();
  });

  // ---------- parâmetros da URL (atalhos entre páginas) ----------

  const urlParams = new URLSearchParams(window.location.search);
  if ($('apptChips')) {
    const filtro = urlParams.get('filtro');
    if (filtro && CHIP_LABELS[filtro]) activeChip = filtro;
    const busca = urlParams.get('busca');
    if (busca) {
      activeChip = 'todos';
      $('searchInput').value = busca;
    }
    if (urlParams.get('destacar')) activeChip = 'todos';
    syncChips();
  }
  if ($('usersTable')) {
    const buscaUsuario = urlParams.get('busca');
    if (buscaUsuario) {
      $('userSearchInput').value = buscaUsuario;
      $('userStatusFilter').value = '';
    }
    // Chegando pela busca global de outra página, a lista abre em
    // "Todos" para o cliente da ficha também aparecer atrás dela.
    if (urlParams.get('ficha')) $('userStatusFilter').value = '';
  }

  // Menu do celular: o item ativo entra na área visível da barra
  // rolável, para Configurações não ficar escondido fora da tela.
  const activeNavLink = document.querySelector('.sidebar nav a.active');
  if (activeNavLink && window.innerWidth <= 860) {
    activeNavLink.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  await refresh();
  await processRemindersSafely();
  if ($('remindersTable')) await reloadReminders();
  try {
    await renderSettings();
  } catch (error) {
    showToast(`Não foi possível carregar as configurações: ${error.message}`, true);
  }
  try {
    await renderPrices();
  } catch (error) {
    showToast(`Não foi possível carregar os preços: ${error.message}`, true);
  }
  try {
    await renderNotifications(false);
  } catch (error) {
    // Sino sem carregar não pode derrubar o resto do painel.
  }

  // Voltando pelo botão Voltar, o navegador pode restaurar o painel
  // do cache (bfcache) com modal/dropdown aberto, filtro restaurado
  // pelo formulário sem a lista acompanhar, ou até com a sessão já
  // trocada (saiu, entrou como cliente). No pageshow restaurado:
  // fecha qualquer overlay, revalida que quem está logado é admin
  // (senão volta ao login sem mostrar o painel) e recarrega listas,
  // configurações e notificações — o filtro aplicado passa a ser
  // sempre o que está selecionado na tela.
  window.addEventListener('pageshow', async (event) => {
    if (!event.persisted) return;
    closeEditModal();
    closeNewModal();
    closeRescheduleModal();
    closeUserModal();
    closeFichaModal();
    closeConfirmModal();
    setNotifPanel(false);
    closeGlobalSearch();
    let fresh = null;
    try {
      fresh = await BPDB.currentUser();
    } catch (error) {
      fresh = null;
    }
    if (!fresh || fresh.role !== 'admin') {
      window.location.replace('login.html');
      return;
    }
    await refresh();
    try {
      await renderSettings();
    } catch (error) {}
    try {
      await renderPrices();
    } catch (error) {}
    try {
      await renderNotifications(false);
    } catch (error) {}
  });

  const highlightId = urlParams.get('destacar');
  if (highlightId) highlightAppointment(highlightId);
  const fichaId = urlParams.get('ficha');
  if (fichaId && $('usersTable')) openUserFicha(fichaId);
})();
