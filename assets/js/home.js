// Animação da home: sequência de frames do golden controlada pelo scroll.
// Os frames originais (40) foram interpolados para 146, então o movimento
// fica contínuo mesmo com a troca seca de imagem no canvas.
const canvas = document.getElementById('frameCanvas');
if (canvas) {
  const ctx = canvas.getContext('2d');
  // Declarado aqui, e não reaproveitado do main.js, para a home não
  // depender da ordem em que os scripts são carregados.
  const homePrefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TOTAL = 146,
    imgs = new Array(TOTAL);
  // Celular (ou economia de dados ligada) baixa a sequência leve
  // 960×540 (~2 MB no total); desktop mantém a 1600×900 (~7,5 MB).
  // A escolha é feita na abertura: girar/redimensionar não troca a
  // sequência no meio da animação.
  const useMobileFrames =
    window.innerWidth <= 820 || Boolean(navigator.connection && navigator.connection.saveData);
  const framesDir = useMobileFrames ? 'assets/img/frames-mobile/' : 'assets/img/frames/';
  // Progresso calculado da rolagem real da seção, nos dois
  // sentidos e já na abertura: recarregar no topo nasce no frame
  // inicial (golden dormindo), recarregar no meio nasce no frame
  // daquele ponto. Nada de estado guardado de uma visita anterior.
  const heroSection = document.getElementById('homeScroll');
  function scrollProgress() {
    if (!heroSection) return 0;
    const rect = heroSection.getBoundingClientRect();
    const travel = Math.max(1, heroSection.offsetHeight - window.innerHeight);
    return Math.max(0, Math.min(1, -rect.top / travel));
  }
  let target = homePrefersReducedMotion ? 76 : scrollProgress() * (TOTAL - 1),
    current = target,
    rafId = null;
  // Os arquivos vão de frame_001 a frame_146, então o índice interno
  // (0 a TOTAL - 1, calculado do progresso do scroll) soma 1 no nome:
  // progresso 0 mostra o frame_001 e progresso 1, o frame_146.
  const src = (i) => framesDir + 'frame_' + String(i + 1).padStart(3, '0') + '.webp';
  function paint(im, alpha) {
    if (!im || !im.complete || !im.naturalWidth) return;
    const cw = canvas.width,
      ch = canvas.height;
    const scale = Math.max(cw / im.naturalWidth, ch / im.naturalHeight);
    const w = im.naturalWidth * scale,
      h = im.naturalHeight * scale;
    const fx = canvas.clientWidth < 640 ? 0.58 : 0.62;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalAlpha = alpha;
    ctx.drawImage(im, (cw - w) * fx, (ch - h) * 0.5, w, h);
    ctx.globalAlpha = 1;
  }
  function draw(f) {
    let i = Math.max(0, Math.min(TOTAL - 1, Math.round(f)));
    if (!imgs[i] || !imgs[i].complete || !imgs[i].naturalWidth) {
      let best = -1,
        bd = 1e9;
      for (let j = 0; j < TOTAL; j++) {
        const im = imgs[j];
        if (im && im.complete && im.naturalWidth && Math.abs(j - i) < bd) {
          bd = Math.abs(j - i);
          best = j;
        }
      }
      if (best < 0) return;
      i = best;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paint(imgs[i], 1);
  }
  function resize() {
    const r = canvas.getBoundingClientRect();
    // DPR limitado: acima disso o canvas só amplia o frame
    // (960/1600px de largura) e gasta GPU sem ganhar nitidez.
    const dpr = Math.min(devicePixelRatio || 1, useMobileFrames ? 1.5 : 1.75);
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    draw(current);
  }
  // Carregamento progressivo sem competir com o conteúdo: primeiro
  // os frames espaçados (a animação já responde com o mais próximo),
  // depois os intermediários em lotes ociosos, no máximo 6 por vez.
  // Quem prefere menos movimento baixa só o frame parado.
  const order = [Math.round(target)];
  if (!homePrefersReducedMotion) {
    for (const step of [16, 8, 4, 2, 1])
      for (let i = 0; i < TOTAL; i += step) if (!order.includes(i)) order.push(i);
    if (!order.includes(TOTAL - 1)) order.push(TOTAL - 1);
  }
  let nextToLoad = 0;
  let inFlight = 0;
  function loadMoreFrames() {
    while (inFlight < 6 && nextToLoad < order.length) {
      const i = order[nextToLoad++];
      const im = new Image();
      im.decoding = 'async';
      if (nextToLoad <= 10) im.fetchPriority = 'high';
      else im.fetchPriority = 'low';
      inFlight++;
      const done = () => {
        inFlight--;
        if (Math.abs(i - current) < 20) draw(current);
        // Lote seguinte só no tempo ocioso, para não disputar rede
        // nem CPU com texto, fontes e o restante da página.
        if (nextToLoad < order.length) {
          if ('requestIdleCallback' in window)
            requestIdleCallback(loadMoreFrames, { timeout: 800 });
          else setTimeout(loadMoreFrames, 60);
        }
      };
      im.onload = done;
      im.onerror = done;
      im.src = src(i);
      imgs[i] = im;
    }
  }
  loadMoreFrames();
  addEventListener('resize', resize);
  resize();
  // loop de suavização: current persegue target com lerp a 60fps
  function loop() {
    const diff = target - current;
    if (Math.abs(diff) > 0.01) {
      current += diff * 0.2;
      draw(current);
      rafId = requestAnimationFrame(loop);
    } else {
      // Chegou: crava no quadro exato do progresso (no topo, o
      // frame_001; no fim, o frame_146), sem sobra de lerp.
      current = target;
      draw(current);
      rafId = null;
    }
  }
  function kick() {
    if (!rafId) rafId = requestAnimationFrame(loop);
  }
  // Atualiza tudo que depende do progresso da animação. É chamado
  // na rolagem nos dois sentidos: voltando ao topo, o golden volta
  // a dormir, a barra esvazia e a pílula reaparece.
  function syncHero(progress) {
    target = progress * (TOTAL - 1);
    if (progress <= 0 || progress >= 1) {
      // Extremo é extremo: quadro exato já, sem perseguição.
      current = target;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
      draw(current);
    } else {
      kick();
    }
    // Saída do hero: o texto esmaece no trecho final, ainda com a
    // seção presa, e reaparece inteiro ao voltar — função pura do
    // progresso, então recarregar nunca prende subtítulo/botão
    // invisíveis.
    const heroText = document.getElementById('heroText');
    if (heroText) {
      const fade = Math.round(Math.max(0, Math.min(1, (progress - 0.78) / 0.22)) * 10000) / 10000;
      heroText.style.opacity = fade >= 1 ? '0' : fade <= 0 ? '1' : String(1 - fade);
      heroText.style.transform = `translateY(${fade * 24}px)`;
      heroText.style.pointerEvents = progress > 0.9 ? 'none' : '';
    }
    const bar = document.getElementById('scrollProgress');
    if (bar) bar.style.transform = 'scaleX(' + progress + ')';
    const track = document.getElementById('scrollTrack');
    if (track) track.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    const hint = document.getElementById('scrollHint');
    if (hint) {
      const visible = progress <= 0.04;
      hint.style.opacity = visible ? '1' : '0';
      hint.style.transform = visible ? 'translateY(0)' : 'translateY(6px)';
      hint.style.pointerEvents = visible ? '' : 'none';
    }
  }

  if (!homePrefersReducedMotion) {
    // Sincronização nativa com a rolagem (sem depender de
    // ScrollTrigger): descer acorda, subir volta a dormir, e
    // load/pageshow/resize recolocam quadro, barra, pílula e
    // texto no estado exato da posição atual.
    const syncFromScroll = () => syncHero(scrollProgress());
    addEventListener('scroll', syncFromScroll, { passive: true });
    addEventListener('resize', syncFromScroll);
    addEventListener('load', syncFromScroll);
    addEventListener('pageshow', syncFromScroll);
    syncFromScroll();
  } else if (homePrefersReducedMotion) {
    // sem movimento: golden já acordado e pílula dispensada
    const hint = document.getElementById('scrollHint');
    if (hint) hint.style.display = 'none';
    const bar = document.getElementById('scrollProgress');
    if (bar) bar.style.transform = 'scaleX(1)';
  }
}

// Comparador "antes e depois" da home: mesma mecânica da galeria
// (pages/galeria.html) — arrastar a linha move o recorte do "antes"
// e os selos ANTES/DEPOIS somem junto com o lado que sai da foto.
document.querySelectorAll('.home-compare').forEach((compare) => {
  const range = compare.querySelector('.compare-range');
  if (!range) return;
  const sync = () => {
    const antes = Number(range.value);
    const depois = 100 - antes;
    compare.style.setProperty('--pos', `${antes}%`);
    compare.style.setProperty('--badge-antes', Math.min(1, antes / 18));
    compare.style.setProperty('--badge-depois', Math.min(1, depois / 18));
    range.setAttribute('aria-valuetext', `${antes}% do antes visível`);
  };
  range.addEventListener('input', sync);
  sync();
});
