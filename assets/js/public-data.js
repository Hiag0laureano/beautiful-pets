// Dados públicos que precisam acompanhar o painel: preços e
// horários exibidos no site vêm da mesma camada de dados usada
// pelo agendamento e pelo administrador (BPDB). Nada de valor
// fixo no HTML — se o dono mudar a tabela ou a agenda, a home,
// Serviços e Visite mostram o valor novo na próxima abertura.
(function () {
  if (!window.BPDB) return;

  const money = (value) =>
    Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  async function renderPrices() {
    const priceEls = document.querySelectorAll(
      '[data-price-from], [data-price-value], [data-price-size]',
    );
    if (!priceEls.length) return;
    const prices = await BPDB.getPrices();
    priceEls.forEach((el) => {
      if (el.dataset.priceFrom) {
        const value = prices[el.dataset.priceFrom]?.P;
        if (value !== undefined) el.textContent = `a partir de ${money(value)}`;
        return;
      }
      if (el.dataset.priceValue) {
        const value = prices[el.dataset.priceValue]?.P;
        if (value !== undefined) el.textContent = money(value);
        return;
      }
      const [service, size] = String(el.dataset.priceSize || '').split(':');
      const value = prices[service]?.[size];
      if (value !== undefined) el.textContent = money(value);
    });
  }

  const DAY_NAMES = [
    'domingo',
    'segunda-feira',
    'terça-feira',
    'quarta-feira',
    'quinta-feira',
    'sexta-feira',
    'sábado',
  ];
  const DAY_SHORT = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

  // Agrupa dias consecutivos: [1,2,3,4,5,6] vira
  // "segunda a sábado"; [1,3,5] vira "segunda, quarta e sexta".
  function formatDays(days) {
    const sorted = [...new Set((days || []).map(Number))]
      .filter((day) => day >= 0 && day <= 6)
      .sort((a, b) => a - b);
    if (!sorted.length) return '';
    const groups = [];
    let start = sorted[0];
    let previous = sorted[0];
    sorted.slice(1).forEach((day) => {
      if (day === previous + 1) {
        previous = day;
        return;
      }
      groups.push([start, previous]);
      start = day;
      previous = day;
    });
    groups.push([start, previous]);
    const labels = groups.map(([from, to]) => {
      if (from === to) return DAY_NAMES[from];
      if (to - from === 1) return `${DAY_SHORT[from]} e ${DAY_SHORT[to]}`;
      return `${DAY_SHORT[from]} a ${DAY_SHORT[to]}`;
    });
    const text =
      labels.length === 1
        ? labels[0]
        : `${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}`;
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  async function renderOpeningHours() {
    const hourEls = document.querySelectorAll('[data-opening-hours]');
    if (!hourEls.length) return;
    const settings = await BPDB.getSettings();
    const days = formatDays(settings.days);
    const text = days
      ? `${days} · primeiro horário às ${settings.openTime} · último horário às ${settings.closeTime}`
      : 'Consulte os dias e horários de atendimento ao agendar.';
    hourEls.forEach((el) => {
      el.textContent = text;
    });
  }

  // Falha de leitura não pode deixar preço velho na tela: os
  // placeholders já nascem sem valor e o texto ao redor continua
  // fazendo sentido ("valor aparece ao agendar").
  Promise.allSettled([renderPrices(), renderOpeningHours()]);
})();
