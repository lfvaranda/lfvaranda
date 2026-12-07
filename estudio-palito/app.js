/*
 * Estúdio Palito — interface
 * Roteiro → cenas → imagens + narração → prévia sincronizada → MP4.
 */
(() => {
  'use strict';
  const P = window.Palito;
  const D = window.Desenhos;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const limitar = (v, a, b) => Math.min(b, Math.max(a, v));
  const virgula = (n, d = 1) => n.toFixed(d).replace('.', ',');
  const ordemNome = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

  const EXEMPLO_TEMA = 'E se ninguém dormisse por 7 dias?';
  const EXEMPLO = `E se, de repente, ninguém no mundo conseguisse dormir por sete dias? No primeiro dia, parece até vantagem. Mais horas para trabalhar, estudar e maratonar séries. Mas, na manhã seguinte, o corpo cobra a conta.

Depois de 24 horas acordado, seus reflexos ficam tão lentos quanto os de alguém que bebeu demais. No segundo dia, o cérebro começa a apagar sozinho: são os microssonos, cochilos de poucos segundos que você nem percebe. Agora imagine isso no trânsito de uma cidade inteira.

No terceiro dia, o humor desaba e surgem as primeiras alucinações. Sombras se mexem. Vozes chamam seu nome. No quarto dia, hospitais lotam, aviões ficam no chão e as cidades desaceleram.

E no sétimo dia? O recorde mais famoso é de um estudante americano que, em 1964, ficou onze dias acordado. Mas um planeta inteiro sem dormir? Talvez o maior perigo nem fosse o cansaço… e sim o que faríamos uns com os outros.`;

  const ESTILOS = {
    classico: 'Simple hand-drawn stick figure illustration, thick black marker lines on a clean white background, round heads with simple expressive faces, a few flat color accents, generous empty space, 16:9 composition, no text, no letters.',
    explainer: 'Clean 2D stick figure explainer illustration, bold black outlines, flat pastel colors, simple background props, friendly expressive faces, YouTube explainer style, 16:9 composition, no text, no letters.',
    lousa: 'Chalk drawing of stick figures on a dark green chalkboard, white and pastel chalk lines with light texture, simple props, 16:9 composition, no text, no letters.',
  };

  const VOZ = `Leia em português do Brasil, como um narrador de documentário curioso e envolvente.
Voz natural e calorosa, sem exagero teatral. Ritmo de cerca de 150 palavras por minuto.
Tom curioso e um pouco misterioso: mais tenso no suspense, mais leve nas curiosidades.
Faça uma pausa curta nas vírgulas e uma pausa clara no fim de cada frase e antes das revelações.
Sem música, sem efeitos, sem leitura robótica.`;

  const CHAVE = 'estudio-palito:v1';

  const S = {
    tema: EXEMPLO_TEMA,
    roteiro: EXEMPLO,
    ritmo: 2.5,
    estiloPreset: 'classico',
    estilo: ESTILOS.classico,
    prompts: new Map(),
    cenas: [],
    imagens: [],
    movs: [],
    dur: 0,
    audio: null,
    atraso: 0,
    manual: new Map(),
    cfg: { resolucao: 1080, movimento: 1, ajuste: 'preencher' },
    exemplo: true,
    t: 0,
    tocando: false,
    sel: -1,
    zoom: 1,
    pxs: 1,
  };

  let sample = null;
  let downloads = null;

  // -------------------------------------------------------------------
  // Estado salvo (só texto; imagens e áudio não são guardados)
  // -------------------------------------------------------------------

  function estadoTexto() {
    return {
      tema: S.tema, roteiro: S.roteiro, ritmo: S.ritmo, estiloPreset: S.estiloPreset, estilo: S.estilo,
      prompts: Array.from(S.prompts.entries()).slice(-1500), cfg: S.cfg, exemplo: S.exemplo,
    };
  }

  function aplicarEstado(d) {
    if (!d || typeof d !== 'object') return;
    if (typeof d.tema === 'string') S.tema = d.tema;
    if (typeof d.roteiro === 'string') S.roteiro = d.roteiro;
    if (typeof d.ritmo === 'number' && d.ritmo >= 1.5 && d.ritmo <= 5) S.ritmo = d.ritmo;
    if (typeof d.estilo === 'string') S.estilo = d.estilo;
    if (typeof d.estiloPreset === 'string') S.estiloPreset = d.estiloPreset;
    if (Array.isArray(d.prompts)) S.prompts = new Map(d.prompts.filter((p) => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string'));
    if (d.cfg && typeof d.cfg === 'object') {
      if ([720, 1080].includes(d.cfg.resolucao)) S.cfg.resolucao = d.cfg.resolucao;
      if ([0, 0.6, 1, 1.5].includes(d.cfg.movimento)) S.cfg.movimento = d.cfg.movimento;
      if (['preencher', 'caber'].includes(d.cfg.ajuste)) S.cfg.ajuste = d.cfg.ajuste;
    }
    if (typeof d.exemplo === 'boolean') S.exemplo = d.exemplo;
  }

  let timerSalvar = 0;
  function salvar() {
    clearTimeout(timerSalvar);
    timerSalvar = setTimeout(() => {
      try { localStorage.setItem(CHAVE, JSON.stringify(estadoTexto())); } catch (e) { /* sem armazenamento */ }
    }, 400);
  }

  function status(id, texto, tipo) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = texto || '';
    el.classList.toggle('erro', tipo === 'erro');
    el.classList.toggle('ok', tipo === 'ok');
  }

  // -------------------------------------------------------------------
  // Cenas e tempos
  // -------------------------------------------------------------------

  function refazerCenas() {
    const textos = P.dividirCenas(S.roteiro, { segundos: S.ritmo });
    const mudou = textos.length !== S.cenas.length || textos.some((t, i) => t !== S.cenas[i].texto);
    S.cenas = textos.map((texto) => ({ texto, ini: 0, fim: 0 }));
    if (mudou) S.manual.clear();
    limparCartoes();
    recalcularTempos();
    S.t = limitar(S.t, 0, S.dur);
    renderTudo();
  }

  function recalcularTempos() {
    const N = S.cenas.length;
    if (!N) {
      S.dur = S.audio ? S.audio.dur : 0;
      S.movs = [];
      return;
    }
    const textos = S.cenas.map((c) => c.texto);
    let tempos;
    let dur;
    if (S.audio) {
      const r = P.alinhar(textos, S.audio.det, S.audio.dur);
      tempos = r.tempos;
      S.audio.encaixadas = r.encaixadas;
      dur = S.audio.dur;
    } else {
      tempos = P.estimarTempos(textos);
      dur = tempos[N - 1].fim;
    }
    const f = [0];
    for (let k = 1; k < N; k++) f.push(tempos[k].ini + (S.audio ? S.atraso : 0));
    for (const [k, t] of S.manual) if (k >= 1 && k < N) f[k] = t;
    for (let k = 1; k < N; k++) f[k] = limitar(f[k], f[k - 1] + 0.2, dur - 0.2 * (N - k));
    S.cenas.forEach((c, i) => {
      c.ini = f[i];
      c.fim = i < N - 1 ? f[i + 1] : dur;
    });
    S.dur = dur;
    planejar();
  }

  function planejar() {
    S.movs = P.planejarMovimentos(S.cenas.map((c) => c.fim - c.ini), S.cfg.movimento, 11);
  }

  function cenaEm(t) {
    const c = S.cenas;
    let a = 0;
    let b = c.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (c[m].ini <= t) a = m;
      else b = m - 1;
    }
    return a;
  }

  // -------------------------------------------------------------------
  // Imagens
  // -------------------------------------------------------------------

  async function prepararImagem(file) {
    const bmp = await createImageBitmap(file);
    const w = bmp.width;
    const h = bmp.height;
    const tw = MINI_W;
    const th = MINI_H;
    const e = Math.max(tw / w, th / h);
    const sw = Math.max(1, Math.round(tw / e));
    const sh = Math.max(1, Math.round(th / e));
    const thumb = await createImageBitmap(bmp, Math.round((w - sw) / 2), Math.round((h - sh) / 2), sw, sh, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'medium' });
    bmp.close();
    return { file, nome: file.name, thumb, w, h };
  }

  function liberarImagem(img) {
    if (!img) return;
    const e = bitmaps.get(img);
    if (e) {
      bitmaps.delete(img);
      e.p.then((b) => b && b.close());
    }
    if (img.thumb) img.thumb.close();
  }

  const MINI_W = 256;
  const MINI_H = 144;
  const ehImagem = (f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(f.name);

  async function anexarImagens(lista, inicio) {
    const arquivos = Array.from(lista).filter(ehImagem);
    if (!arquivos.length) {
      status('stImagens', 'Nenhuma imagem reconhecida nesses arquivos.', 'erro');
      return;
    }
    const { modo, lista: ordenadas } = arquivos.length > 1 ? P.ordenarArquivos(arquivos) : { modo: '', lista: arquivos };
    let ok = 0;
    let falhas = 0;
    for (let k = 0; k < ordenadas.length; k++) {
      if (k % 6 === 0) status('stImagens', `Preparando imagens… ${k}/${ordenadas.length}`);
      try {
        const img = await prepararImagem(ordenadas[k]);
        const i = inicio + ok;
        liberarImagem(S.imagens[i]);
        S.imagens[i] = img;
        ok++;
      } catch (e) {
        falhas++;
      }
    }
    S.exemplo = false;
    renderTudo();
    const N = S.cenas.length;
    const como = modo === 'número no nome' ? ', pelo número no nome' : modo ? ', pela ordem de download' : '';
    let msg = ok === 1 ? `Imagem colocada na cena ${inicio + 1}.` : `${ok} imagens colocadas a partir da cena ${inicio + 1}${como}.`;
    if (inicio + ok > N) msg += ` ${inicio + ok - N} sobraram (há só ${N} cenas).`;
    if (falhas) msg += ` ${falhas} não abriram: use PNG, JPG ou WEBP.`;
    status('stImagens', msg, falhas ? 'erro' : 'ok');
    desenhar();
  }

  // Cache de bitmaps em resolução de trabalho (até 2560 px de largura).
  const bitmaps = new Map();
  function pedirBitmap(img) {
    if (!img) return null;
    let e = bitmaps.get(img);
    if (e) {
      bitmaps.delete(img);
      bitmaps.set(img, e);
      return e;
    }
    e = { bmp: null, p: null };
    e.p = (async () => {
      let b = await createImageBitmap(img.file);
      if (b.width > 2560) {
        const nb = await createImageBitmap(b, { resizeWidth: 2560, resizeHeight: Math.round((b.height * 2560) / b.width), resizeQuality: 'high' });
        b.close();
        b = nb;
      }
      e.bmp = b;
      agendarDesenho();
      return b;
    })().catch(() => null);
    bitmaps.set(img, e);
    while (bitmaps.size > 8) {
      const [chave, velho] = bitmaps.entries().next().value;
      bitmaps.delete(chave);
      velho.p.then((b) => b && b.close());
    }
    return e;
  }

  // Cartões de rascunho desenhados (cenas sem imagem).
  const cartoes = new Map();
  function cartao(i, W, H) {
    const k = i + '|' + W + 'x' + H;
    let c = cartoes.get(k);
    if (c) {
      cartoes.delete(k);
      cartoes.set(k, c);
      return c;
    }
    c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    D.cartao(c.getContext('2d'), W, H, S.cenas[i].texto, i);
    cartoes.set(k, c);
    while (cartoes.size > 10) cartoes.delete(cartoes.keys().next().value);
    return c;
  }
  const minis = new Map();
  function miniCartao(i) {
    const k = i + '|' + S.cenas[i].texto;
    let c = minis.get(k);
    if (!c) {
      c = document.createElement('canvas');
      c.width = 192;
      c.height = 108;
      D.cartao(c.getContext('2d'), 192, 108, S.cenas[i].texto, i);
      minis.set(k, c);
    }
    return c;
  }
  function limparCartoes() {
    cartoes.clear();
    minis.clear();
  }

  // -------------------------------------------------------------------
  // Desenho de um quadro (prévia e exportação usam a mesma função)
  // -------------------------------------------------------------------

  const fundos = new WeakMap();
  function fundoDesfocado(img, fonte) {
    let f = fundos.get(img);
    if (!f) {
      f = document.createElement('canvas');
      f.width = 96;
      f.height = 54;
      const c = f.getContext('2d');
      c.filter = 'blur(3px)';
      const e = Math.max(96 / fonte.width, 54 / fonte.height) * 1.15;
      c.drawImage(fonte, (96 - fonte.width * e) / 2, (54 - fonte.height * e) / 2, fonte.width * e, fonte.height * e);
      fundos.set(img, f);
    }
    return f;
  }

  function desenharVazio(ctx, W, H) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1d1d1b';
    ctx.font = `${Math.round(H * 0.08)}px ${D.FONTE}`;
    ctx.fillText('Escreva ou cole um roteiro', W / 2, H * 0.47);
    ctx.fillStyle = '#6b6a64';
    ctx.font = `${Math.round(H * 0.05)}px ${D.FONTE}`;
    ctx.fillText('e o vídeo aparece aqui', W / 2, H * 0.6);
    ctx.textAlign = 'start';
  }

  /** Desenha o quadro do instante t. Devolve false se alguma imagem ainda está carregando. */
  function desenharQuadro(ctx, W, H, t) {
    if (!S.cenas.length) {
      desenharVazio(ctx, W, H);
      return true;
    }
    const i = cenaEm(t);
    const c = S.cenas[i];
    const p = limitar((t - c.ini) / Math.max(1e-3, c.fim - c.ini), 0, 1);
    const mov = S.movs[i] || { z0: 1, z1: 1, x0: 0, x1: 0, y0: 0, y1: 0 };
    const img = S.imagens[i];
    let fonte = null;
    let pronto = true;
    if (img) {
      const e = pedirBitmap(img);
      if (e.bmp) fonte = e.bmp;
      else {
        pronto = false;
        fonte = img.thumb;
      }
    }
    if (!fonte) fonte = cartao(i, W, H);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (img && S.cfg.ajuste === 'caber') {
      ctx.drawImage(fundoDesfocado(img, fonte), -W * 0.04, -H * 0.04, W * 1.08, H * 1.08);
      ctx.fillStyle = 'rgba(0,0,0,0.32)';
      ctx.fillRect(0, 0, W, H);
      const z = mov.z0 + (mov.z1 - mov.z0) * p;
      const e = Math.min(W / fonte.width, H / fonte.height) * Math.min(z, 1.06);
      const dw = fonte.width * e;
      const dh = fonte.height * e;
      const x = mov.x0 + (mov.x1 - mov.x0) * p;
      const y = mov.y0 + (mov.y1 - mov.y0) * p;
      ctx.drawImage(fonte, (W - dw) / 2 + x * W * 0.012, (H - dh) / 2 + y * H * 0.012, dw, dh);
    } else {
      const j = P.janelaVisivel(mov, p, fonte.width, fonte.height, W, H);
      ctx.drawImage(fonte, j.sx, j.sy, j.sw, j.sh, 0, 0, W, H);
    }
    return pronto;
  }

  // -------------------------------------------------------------------
  // Prévia e reprodução
  // -------------------------------------------------------------------

  const tela = $('#tela');
  const ctxTela = tela.getContext('2d', { alpha: false });
  let actx = null;
  let fonteAudio = null;
  let base = 0;
  let inicioSemAudio = 0;
  let ultimaCena = -2;
  let pedidoDesenho = 0;

  function ajustarTela() {
    const r = tela.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = limitar(Math.round(r.width * dpr), 320, 1600);
    const h = Math.round((w * 9) / 16);
    if (tela.width !== w || tela.height !== h) {
      tela.width = w;
      tela.height = h;
    }
    desenhar();
  }

  function agendarDesenho() {
    if (S.tocando || pedidoDesenho) return;
    pedidoDesenho = requestAnimationFrame(() => {
      pedidoDesenho = 0;
      desenhar();
    });
  }

  function agora() {
    if (!S.tocando) return S.t;
    if (fonteAudio && actx) return actx.currentTime - base;
    return inicioSemAudio + (performance.now() - base) / 1000;
  }

  async function tocar() {
    if (!S.cenas.length || exportando) return;
    if (S.t >= S.dur - 0.05) S.t = 0;
    S.tocando = true;
    if (S.audio) {
      try {
        actx = actx || new AudioContext();
        if (actx.state === 'suspended') await actx.resume();
        fonteAudio = actx.createBufferSource();
        fonteAudio.buffer = S.audio.buffer;
        fonteAudio.connect(actx.destination);
        base = actx.currentTime - S.t;
        fonteAudio.start(0, S.t);
      } catch (e) {
        fonteAudio = null;
        base = performance.now();
        inicioSemAudio = S.t;
      }
    } else {
      base = performance.now();
      inicioSemAudio = S.t;
    }
    botaoPlay();
    requestAnimationFrame(laco);
  }

  function pausar() {
    if (!S.tocando) return;
    S.t = limitar(agora(), 0, S.dur);
    S.tocando = false;
    if (fonteAudio) {
      try { fonteAudio.stop(); } catch (e) { /* já parou */ }
      fonteAudio.disconnect();
      fonteAudio = null;
    }
    botaoPlay();
    desenhar();
  }

  function laco() {
    if (!S.tocando) return;
    S.t = agora();
    if (S.t >= S.dur) {
      S.t = S.dur;
      pausar();
      return;
    }
    desenhar();
    requestAnimationFrame(laco);
  }

  function irPara(t) {
    const tocava = S.tocando;
    if (tocava) pausar();
    S.t = limitar(t, 0, S.dur);
    if (tocava) tocar();
    else desenhar();
  }

  function pularCena(d) {
    if (!S.cenas.length) return;
    const i = limitar(cenaEm(S.t) + d, 0, S.cenas.length - 1);
    irPara(S.cenas[i].ini + 0.001);
  }

  function botaoPlay() {
    const b = $('#btPlay');
    b.setAttribute('aria-label', S.tocando ? 'Pausar' : 'Reproduzir');
    $('#icPlay').innerHTML = S.tocando
      ? '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/>'
      : '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/>';
  }

  function desenhar() {
    desenharQuadro(ctxTela, tela.width, tela.height, S.t);
    $('#relogio').textContent = P.formatarTempo(S.t) + ' / ' + P.formatarTempo(S.dur);
    const i = S.cenas.length ? cenaEm(S.t) : -1;
    if (i !== ultimaCena) {
      ultimaCena = i;
      S.sel = i;
      $('#falaNum').textContent = i >= 0 ? `Cena ${i + 1}` : '';
      $('#falaTexto').textContent = i >= 0 ? S.cenas[i].texto : '';
      $$('.cena.atual').forEach((el) => el.classList.remove('atual'));
      const li = document.querySelector(`.cena[data-i="${i}"]`);
      if (li) li.classList.add('atual');
      if (i >= 0) {
        pedirBitmap(S.imagens[i + 1]);
        pedirBitmap(S.imagens[i + 2]);
      }
    }
    desenharLinhaTempo();
  }

  // -------------------------------------------------------------------
  // Linha do tempo
  // -------------------------------------------------------------------

  const ltRol = $('#ltRolagem');
  const ltTri = $('#ltTrilho');
  const ltTela = $('#ltTela');
  const ltCtx = ltTela.getContext('2d');
  const sonda = document.createElement('div');
  sonda.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden';
  ['bg', 'ink', 'muted', 'rule', 'soft', 'yellow', 'red', 'line', 'blue'].forEach((n) => {
    const s = document.createElement('span');
    s.style.color = `var(--${n})`;
    s.dataset.c = n;
    sonda.appendChild(s);
  });
  document.body.appendChild(sonda);
  const COR = {};
  function lerCores() {
    for (const s of sonda.children) COR[s.dataset.c] = getComputedStyle(s).color;
  }

  function passoRegua(pxs) {
    for (const p of [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]) if (p * pxs >= 64) return p;
    return 600;
  }

  function desenharLinhaTempo() {
    const vw = ltRol.clientWidth || 300;
    const h = ltTela.clientHeight || 136;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const dur = Math.max(S.dur, 0.001);
    S.pxs = (vw / dur) * S.zoom;
    const total = Math.max(vw, Math.ceil(dur * S.pxs));
    if (ltTri.style.width !== total + 'px') ltTri.style.width = total + 'px';
    if (ltTela.width !== Math.round(vw * dpr) || ltTela.height !== Math.round(h * dpr)) {
      ltTela.width = Math.round(vw * dpr);
      ltTela.height = Math.round(h * dpr);
      ltTela.style.width = vw + 'px';
    }
    const ctx = ltCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const x0 = ltRol.scrollLeft;
    const regua = 18;
    const cenaY = regua + 2;
    const cenaH = Math.round((h - regua) * 0.56);
    const ondaY = cenaY + cenaH + 4;
    const ondaH = h - ondaY - 4;
    ctx.fillStyle = COR.bg;
    ctx.fillRect(0, 0, vw, h);
    ctx.font = '600 11px Figtree, system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    // Régua
    const passo = passoRegua(S.pxs);
    ctx.fillStyle = COR.muted;
    ctx.strokeStyle = COR.rule;
    ctx.lineWidth = 1;
    for (let s = Math.floor(x0 / S.pxs / passo) * passo; s * S.pxs - x0 < vw; s += passo) {
      const x = Math.round(s * S.pxs - x0) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, regua - 6);
      ctx.lineTo(x, regua);
      ctx.stroke();
      ctx.fillText(P.formatarTempo(s), x + 3, 8);
    }

    // Cenas
    const N = S.cenas.length;
    for (let i = 0; i < N; i++) {
      const c = S.cenas[i];
      const xa = c.ini * S.pxs - x0;
      const xb = c.fim * S.pxs - x0;
      if (xb < 0 || xa > vw) continue;
      const w = xb - xa;
      ctx.fillStyle = i === S.sel ? COR.yellow : i % 2 ? COR.soft : COR.bg;
      ctx.fillRect(xa, cenaY, w, cenaH);
      if (w > 14) {
        // Tira de filme: a miniatura se repete ao longo da cena.
        const img = S.imagens[i];
        const fonte = img ? img.thumb : miniCartao(i);
        const th = cenaH - 8;
        const tw = (th * 16) / 9;
        ctx.save();
        ctx.beginPath();
        ctx.rect(xa + 3, cenaY + 4, w - 6, th);
        ctx.clip();
        ctx.strokeStyle = COR.line;
        ctx.lineWidth = 1;
        for (let x = xa + 3; x < xb - 3 && x < vw; x += tw + 3) {
          if (x + tw < 0) continue;
          ctx.drawImage(fonte, x, cenaY + 4, tw, th);
          ctx.strokeRect(x + 0.5, cenaY + 4.5, tw - 1, th - 1);
        }
        ctx.restore();
        if (w > 22) {
          const rot = String(i + 1);
          const lw = ctx.measureText(rot).width + 8;
          ctx.fillStyle = COR.ink;
          ctx.fillRect(xa + 3, cenaY + 4, lw, 15);
          ctx.fillStyle = COR.bg;
          ctx.fillText(rot, xa + 7, cenaY + 12);
        }
      }
    }

    // Onda da narração e pausas detectadas
    if (S.audio) {
      const { db, passo: ps } = S.audio.analise;
      const { alto, piso } = S.audio.niveis;
      ctx.fillStyle = COR.yellow;
      for (const p of S.audio.det.pausas) {
        const xa = p.ini * S.pxs - x0;
        const xb = p.fim * S.pxs - x0;
        if (xb < 0 || xa > vw) continue;
        ctx.fillRect(xa, ondaY, Math.max(1, xb - xa), ondaH);
      }
      ctx.fillStyle = COR.ink;
      const meio = ondaY + ondaH / 2;
      for (let px = 0; px < vw; px++) {
        const t0 = (x0 + px) / S.pxs;
        const t1 = (x0 + px + 1) / S.pxs;
        const f0 = Math.floor(t0 / ps);
        const f1 = Math.max(f0 + 1, Math.floor(t1 / ps));
        if (f0 >= db.length) break;
        let m = -200;
        for (let f = f0; f < f1 && f < db.length; f++) if (db[f] > m) m = db[f];
        const a = limitar((m - piso) / Math.max(1, alto - piso), 0, 1);
        const hh = Math.max(1, a * a * ondaH * 0.95);
        ctx.fillRect(px, meio - hh / 2, 1, hh);
      }
    } else {
      ctx.strokeStyle = COR.rule;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, ondaY + ondaH / 2 + 0.5);
      ctx.lineTo(vw, ondaY + ondaH / 2 + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COR.muted;
      ctx.font = '500 12px Figtree, system-ui, sans-serif';
      ctx.fillText('Sem narração: tempos estimados pelo texto', 8, ondaY + ondaH / 2);
    }

    // Divisas entre cenas (só quando há espaço para enxergá-las)
    if (N > 1 && (S.dur / N) * S.pxs >= 7) {
      ctx.strokeStyle = COR.muted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < N; i++) {
        const x = Math.round(S.cenas[i].ini * S.pxs - x0) + 0.5;
        if (x < -2 || x > vw + 2) continue;
        ctx.moveTo(x, cenaY);
        ctx.lineTo(x, S.audio ? h - 4 : cenaY + cenaH);
      }
      ctx.stroke();
    }

    // Agulha
    const xa = S.t * S.pxs - x0;
    ctx.strokeStyle = COR.red;
    ctx.fillStyle = COR.red;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(xa, 0);
    ctx.lineTo(xa, h);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(xa - 6, 0);
    ctx.lineTo(xa + 6, 0);
    ctx.lineTo(xa, 9);
    ctx.closePath();
    ctx.fill();

    if (S.tocando && (xa > vw * 0.85 || xa < 0)) ltRol.scrollLeft = Math.max(0, S.t * S.pxs - vw * 0.3);
  }

  let arrasto = null;
  let ignorarClique = false;
  function posicaoLt(e) {
    const r = ltTela.getBoundingClientRect();
    return e.clientX - r.left + ltRol.scrollLeft;
  }
  function divisaPerto(x) {
    let melhor = -1;
    let dist = 7;
    for (let k = 1; k < S.cenas.length; k++) {
      const d = Math.abs(S.cenas[k].ini * S.pxs - x);
      if (d < dist) {
        dist = d;
        melhor = k;
      }
    }
    return melhor;
  }
  ltTela.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    const k = divisaPerto(posicaoLt(e));
    if (k > 0) {
      arrasto = { k };
      ltTela.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
  });
  ltTela.addEventListener('pointermove', (e) => {
    const x = posicaoLt(e);
    if (!arrasto) {
      if (e.pointerType !== 'touch') ltTela.style.cursor = divisaPerto(x) > 0 ? 'col-resize' : 'pointer';
      return;
    }
    const k = arrasto.k;
    const t = limitar(x / S.pxs, S.cenas[k - 1].ini + 0.2, S.cenas[k].fim - 0.2);
    S.manual.set(k, t);
    S.cenas[k - 1].fim = t;
    S.cenas[k].ini = t;
    planejar();
    ignorarClique = true;
    desenhar();
  });
  const soltarArrasto = () => {
    if (!arrasto) return;
    arrasto = null;
    atualizarTemposLista();
    setTimeout(() => (ignorarClique = false), 0);
  };
  ltTela.addEventListener('pointerup', soltarArrasto);
  ltTela.addEventListener('pointercancel', soltarArrasto);
  ltTela.addEventListener('click', (e) => {
    if (ignorarClique) return;
    irPara(posicaoLt(e) / S.pxs);
  });
  ltRol.addEventListener('scroll', () => {
    if (!S.tocando) desenharLinhaTempo();
  }, { passive: true });

  function zoomLt(fator) {
    const vw = ltRol.clientWidth;
    const centro = ltRol.scrollLeft + vw / 2;
    const tCentro = centro / S.pxs;
    const maxZoom = Math.max(1, (S.dur * 240) / vw);
    S.zoom = limitar(S.zoom * fator, 1, maxZoom);
    desenharLinhaTempo();
    ltRol.scrollLeft = Math.max(0, tCentro * S.pxs - vw / 2);
    desenharLinhaTempo();
  }

  // -------------------------------------------------------------------
  // Lista de cenas
  // -------------------------------------------------------------------

  const tempoCena = (c) => `${P.formatarTempo(c.ini, true)} · ${virgula(c.fim - c.ini)} s`;

  const observadorMinis = 'IntersectionObserver' in window
    ? new IntersectionObserver((entradas) => {
      for (const en of entradas) {
        if (!en.isIntersecting) continue;
        const cv = en.target;
        observadorMinis.unobserve(cv);
        const i = Number(cv.dataset.mini);
        if (S.cenas[i] && !S.imagens[i] && cv.isConnected) D.cartao(cv.getContext('2d'), cv.width, cv.height, S.cenas[i].texto, i);
      }
    }, { rootMargin: '300px' })
    : null;

  function htmlMini(i) {
    const img = S.imagens[i];
    const rotulo = img ? `Trocar a imagem da cena ${i + 1} (${esc(img.nome)})` : `Escolher a imagem da cena ${i + 1}`;
    const arquivo = img ? ` title="${esc(img.nome)}" data-arquivo="${esc(img.nome)}"` : '';
    return `<button class="mini" data-acao="trocar" aria-label="${rotulo}"${arquivo}><canvas width="${MINI_W}" height="${MINI_H}" data-mini="${i}"></canvas><span class="troca">${img ? 'trocar' : '+ imagem'}</span></button>`
      + `<div class="cena-acoes"><button data-acao="subir"${i === 0 ? ' disabled' : ''} aria-label="Trocar a imagem com a da cena ${i}" title="Trocar com a cena anterior">↑</button>`
      + `<button data-acao="descer"${i === S.cenas.length - 1 ? ' disabled' : ''} aria-label="Trocar a imagem com a da cena ${i + 2}" title="Trocar com a próxima cena">↓</button>`
      + (img ? `<button data-acao="tirar" aria-label="Tirar a imagem da cena ${i + 1}" title="Tirar a imagem">×</button>` : '')
      + '</div>';
  }

  function pintarMini(cv) {
    const i = Number(cv.dataset.mini);
    const c = S.cenas[i];
    if (!c) return;
    const img = S.imagens[i];
    if (img) cv.getContext('2d').drawImage(img.thumb, 0, 0, cv.width, cv.height);
    else if (observadorMinis) observadorMinis.observe(cv);
    else D.cartao(cv.getContext('2d'), cv.width, cv.height, c.texto, i);
  }

  function renderLista() {
    if (observadorMinis) observadorMinis.disconnect();
    $('#listaCenas').innerHTML = S.cenas.map((c, i) => {
      const prompt = S.prompts.get(c.texto) || '';
      return `<li class="cena${i === S.sel ? ' atual' : ''}" data-i="${i}">
<div class="cena-mini">${htmlMini(i)}</div>
<div><div class="cena-topo"><b>Cena ${i + 1}</b><span data-tempo="${i}">${tempoCena(c)}</span></div>
<p class="cena-texto">${esc(c.texto)}</p>
<details><summary>Prompt de imagem${prompt ? '' : ' (vazio)'}</summary><textarea rows="3" data-prompt="${i}" aria-label="Prompt de imagem da cena ${i + 1}, em inglês" placeholder="Descreva a imagem desta cena, em inglês">${esc(prompt)}</textarea></details></div>
</li>`;
    }).join('');
    $$('#listaCenas canvas[data-mini]').forEach(pintarMini);
  }

  /** Redesenha só a miniatura e os botões de uma cena, sem perder o foco. */
  function atualizarMini(i) {
    const caixa = document.querySelector(`.cena[data-i="${i}"] .cena-mini`);
    if (!caixa) return;
    const velho = caixa.querySelector('canvas');
    if (velho && observadorMinis) observadorMinis.unobserve(velho);
    const ativo = document.activeElement;
    const foco = ativo && caixa.contains(ativo) ? ativo.dataset.acao : '';
    caixa.innerHTML = htmlMini(i);
    pintarMini(caixa.querySelector('canvas'));
    if (foco) (caixa.querySelector(`[data-acao="${foco}"]:not(:disabled)`) || caixa.querySelector('.mini')).focus();
  }

  function atualizarTemposLista() {
    $$('[data-tempo]').forEach((el) => {
      const c = S.cenas[Number(el.dataset.tempo)];
      if (c) el.textContent = tempoCena(c);
    });
  }

  const seletorUnico = document.createElement('input');
  seletorUnico.type = 'file';
  seletorUnico.accept = 'image/*';
  let alvoUnico = 0;
  seletorUnico.addEventListener('change', () => {
    if (seletorUnico.files.length) anexarImagens(seletorUnico.files, alvoUnico);
    seletorUnico.value = '';
  });

  $('#listaCenas').addEventListener('click', (e) => {
    const b = e.target.closest('[data-acao]');
    if (!b) return;
    const li = b.closest('.cena');
    const i = Number(li.dataset.i);
    const acao = b.dataset.acao;
    if (acao === 'trocar') {
      alvoUnico = i;
      seletorUnico.click();
      return;
    }
    const j = acao === 'subir' ? i - 1 : acao === 'descer' ? i + 1 : -1;
    if (acao === 'tirar') {
      liberarImagem(S.imagens[i]);
      S.imagens[i] = undefined;
      atualizarMini(i);
    } else if (j >= 0 && j < S.cenas.length) {
      [S.imagens[i], S.imagens[j]] = [S.imagens[j], S.imagens[i]];
      atualizarMini(i);
      atualizarMini(j);
    } else return;
    renderResumo();
    irPara(S.cenas[j >= 0 ? j : i].ini + 0.001);
  });

  $('#listaCenas').addEventListener('input', (e) => {
    const ta = e.target.closest('[data-prompt]');
    if (!ta) return;
    const c = S.cenas[Number(ta.dataset.prompt)];
    if (!c) return;
    const v = ta.value.trim();
    if (v) S.prompts.set(c.texto, v);
    else S.prompts.delete(c.texto);
    atualizarConjuntos();
    salvar();
  });

  $('#listaCenas').addEventListener('dragover', (e) => {
    const li = e.target.closest('.cena');
    if (!li) return;
    e.preventDefault();
    $$('.cena.sobre').forEach((x) => x !== li && x.classList.remove('sobre'));
    li.classList.add('sobre');
  });
  $('#listaCenas').addEventListener('dragleave', (e) => {
    const li = e.target.closest('.cena');
    if (li && !li.contains(e.relatedTarget)) li.classList.remove('sobre');
  });
  $('#listaCenas').addEventListener('drop', (e) => {
    const li = e.target.closest('.cena');
    if (!li) return;
    e.preventDefault();
    e.stopPropagation();
    li.classList.remove('sobre');
    if (e.dataTransfer.files.length) anexarImagens(e.dataTransfer.files, Number(li.dataset.i));
  });

  $('#listaCenas').addEventListener('focusin', (e) => {
    const li = e.target.closest('.cena');
    if (li && !S.tocando && e.target.matches('.mini')) irPara(S.cenas[Number(li.dataset.i)].ini + 0.001);
  });

  // -------------------------------------------------------------------
  // Resumo, conjuntos, checklist
  // -------------------------------------------------------------------

  function renderResumo() {
    const N = S.cenas.length;
    const comImg = S.cenas.reduce((n, _, i) => n + (S.imagens[i] ? 1 : 0), 0);
    const chips = [
      `${N} ${N === 1 ? 'cena' : 'cenas'}`,
      P.formatarTempo(S.dur),
      `${comImg}/${N} imagens`,
      S.audio ? 'com narração' : 'sem narração',
    ];
    $('#resumo').innerHTML = (S.exemplo ? '<span class="chip marca-texto">Exemplo</span>' : '') + chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('');
  }

  function textoConjunto(a, b) {
    const linhas = [];
    for (let i = a; i < b; i++) {
      const p = S.prompts.get(S.cenas[i].texto);
      if (p) linhas.push(`${i + 1}. ${S.estilo} ${p}`);
    }
    return linhas.join('\n');
  }

  function atualizarConjuntos() {
    const N = S.cenas.length;
    const tem = S.cenas.some((c) => S.prompts.has(c.texto));
    $('#rotConjuntos').hidden = !tem;
    if (!tem) {
      $('#conjuntos').innerHTML = '';
      return;
    }
    let html = '';
    for (let a = 0, k = 0; a < N; a += 24, k++) {
      const b = Math.min(N, a + 24);
      html += `<button class="bt" data-copiar="conj:${a}:${b}">${String.fromCharCode(65 + (k % 26))} · cenas ${a + 1}–${b}</button>`;
    }
    $('#conjuntos').innerHTML = html;
  }

  function renderChecklist() {
    const N = S.cenas.length;
    const comImg = S.cenas.reduce((n, _, i) => n + (S.imagens[i] ? 1 : 0), 0);
    const itens = [];
    itens.push(['', `${N} cenas, ${P.formatarTempo(S.dur)} de vídeo.`]);
    if (N && comImg === N) itens.push(['', 'Todas as cenas têm imagem.']);
    else itens.push(['aviso', `${N - comImg} ${N - comImg === 1 ? 'cena sem imagem vai' : 'cenas sem imagem vão'} usar o rascunho desenhado.`]);
    if (S.audio) itens.push(['', `Narração: ${S.audio.nome} (${P.formatarTempo(S.audio.dur)}), ${S.audio.encaixadas} de ${Math.max(0, N - 1)} cortes em pausas da fala.`]);
    else itens.push(['aviso', 'Sem narração: o vídeo sai mudo, com tempos estimados pelo texto.']);
    $('#checklist').innerHTML = itens.map(([c, t]) => `<li class="${c}">${esc(t)}</li>`).join('') + '<li id="itemFormato">Verificando o formato…</li>';
    formatoProvavel().then((f) => {
      const li = $('#itemFormato');
      if (!li) return;
      li.textContent = f ? `Formato: ${f}, ${dimensoes()[0]}×${dimensoes()[1]}, 30 quadros por segundo.` : 'Este navegador não consegue gerar vídeo. Use o Chrome ou o Edge no computador.';
      li.className = f ? '' : 'aviso';
    });
  }

  function renderTudo() {
    renderLista();
    renderResumo();
    atualizarConjuntos();
    ultimaCena = -2;
    desenhar();
    if (!$('#aba-video').hidden) renderChecklist();
  }

  // -------------------------------------------------------------------
  // Narração
  // -------------------------------------------------------------------

  function juntarBuffers(lista) {
    if (lista.length === 1) return lista[0];
    const canais = Math.max(...lista.map((b) => b.numberOfChannels));
    const taxa = lista[0].sampleRate;
    const total = lista.reduce((n, b) => n + b.length, 0);
    const out = new AudioBuffer({ length: total, numberOfChannels: canais, sampleRate: taxa });
    let pos = 0;
    for (const b of lista) {
      for (let c = 0; c < canais; c++) out.copyToChannel(b.getChannelData(Math.min(c, b.numberOfChannels - 1)), c, pos);
      pos += b.length;
    }
    return out;
  }

  function mono(buffer) {
    if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
    const out = new Float32Array(buffer.length);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < d.length; i++) out[i] += d[i] / buffer.numberOfChannels;
    }
    return out;
  }

  function niveis(analise) {
    const ord = Float32Array.from(analise.db).sort();
    const pct = (q) => ord[Math.min(ord.length - 1, Math.floor(q * (ord.length - 1)))];
    return { alto: pct(0.98), piso: Math.max(pct(0.05), pct(0.98) - 60) };
  }

  const ehAudio = (f) => /^audio\//.test(f.type) || /\.(mp3|wav|m4a|ogg|oga|aac|flac|opus|webm)$/i.test(f.name);

  async function carregarAudio(lista) {
    const arquivos = Array.from(lista).filter(ehAudio).sort((a, b) => ordemNome.compare(a.name, b.name));
    if (!arquivos.length) {
      status('stAudio', 'Escolha um arquivo de áudio (MP3, WAV, M4A ou OGG).', 'erro');
      return;
    }
    status('stAudio', 'Lendo o áudio…');
    try {
      actx = actx || new AudioContext();
      const buffers = [];
      for (const f of arquivos) buffers.push(await actx.decodeAudioData(await f.arrayBuffer()));
      const buffer = juntarBuffers(buffers);
      const analise = P.analisarAudio(mono(buffer), buffer.sampleRate);
      const det = P.detectarPausas(analise);
      pausar();
      S.audio = {
        buffer, analise, det, niveis: niveis(analise), encaixadas: 0, dur: buffer.duration,
        nome: arquivos.length > 1 ? `${arquivos.length} partes` : arquivos[0].name,
      };
      S.manual.clear();
      S.atraso = 0;
      $('#atraso').value = '0';
      rotuloAtraso();
      S.exemplo = false;
      recalcularTempos();
      S.t = 0;
      renderTudo();
      $('#grupoAjuste').hidden = false;
      const N = S.cenas.length;
      status('stAudio', `${S.audio.nome}: ${P.formatarTempo(S.audio.dur)}. ${S.audio.encaixadas} de ${Math.max(0, N - 1)} cortes caíram em pausas da fala; os outros foram calculados pelo texto.`, 'ok');
    } catch (e) {
      status('stAudio', 'Não consegui ler esse áudio. Tente um MP3 ou WAV.', 'erro');
    }
  }

  function rotuloAtraso() {
    const v = S.atraso;
    $('#atrasoVal').textContent = Math.abs(v) < 0.001 ? 'no ponto' : `${virgula(Math.abs(v), 2)} s ${v < 0 ? 'antes' : 'depois'}`;
  }

  // -------------------------------------------------------------------
  // Claude (quando a página está aberta no Claude)
  // -------------------------------------------------------------------

  function pedidoTemas(nicho, paraChat) {
    return `Você é roteirista de um canal brasileiro de vídeos narrados com animação de bonequinho palito, no formato "E se…?".
Sugira 12 temas originais${nicho ? ` ligados a: ${nicho}` : ''}.
Regras:
- Títulos curtos, em português do Brasil, que despertem curiosidade sem prometer o que o vídeo não entrega.
- Varie os assuntos: corpo humano, ciência, história, Brasil, dinheiro, natureza, tecnologia, sociedade.
- Cada tema precisa render de 3 a 10 minutos de narração com fatos reais.
- Evite os temas mais batidos (último humano na Terra, ficar invisível, ganhar na loteria).
${paraChat ? 'Responda com uma lista numerada de 12 títulos, sem explicações.' : 'Responda apenas com um array JSON de 12 strings.'}`;
  }

  function pedidoRoteiro(tema, minutos) {
    const palavras = Math.round(minutos * 150);
    return `Você é roteirista de vídeos narrados para o YouTube no formato "E se…?", ilustrados com bonequinhos palito.
Tema: ${tema}
Escreva a narração completa em português do Brasil, com cerca de ${palavras} palavras (uns ${minutos} ${minutos === 1 ? 'minuto' : 'minutos'} de fala).
Regras:
- Gancho forte nas duas primeiras frases.
- Fale direto com o espectador, em segunda pessoa ("você").
- Linguagem simples e natural, frases curtas ou médias, fáceis de narrar.
- Avance numa linha do tempo quando fizer sentido (primeira hora, primeiro dia, uma semana…), com consequências e reviravoltas.
- Use fatos reais e conhecidos. Não invente estatísticas, estudos, nomes ou datas; se não tiver certeza, fale de forma aproximada.
- Cada frase deve virar uma cena fácil de desenhar: ações, lugares e objetos concretos.
- Termine com uma conclusão surpreendente ou que faça pensar.
- Parágrafos curtos, separados por uma linha em branco.
Responda só com o texto da narração: sem título, sem marcações de cena, sem tempos, sem comentários.`;
  }

  function pedidoPrompts(lista, paraChat) {
    return `Você escreve prompts para um gerador de imagens. O vídeo é narrado em português e ilustrado com bonequinhos palito.
${paraChat ? `Estilo de todas as imagens (comece cada prompt com este texto, igual): ${S.estilo}` : `Estilo de todas as imagens (será colocado antes de cada prompt; não o repita): ${S.estilo}`}
Roteiro completo, para manter a história e os personagens consistentes:
"""
${S.roteiro.replace(/\|/g, ' ').slice(0, 30000)}
"""
Para cada cena numerada abaixo, escreva um prompt em inglês, com até 40 palavras, descrevendo uma única ilustração horizontal que mostre exatamente o que a narração diz naquele momento: personagens, ação, expressão, objetos e cenário. O personagem principal é sempre o mesmo bonequinho. Nunca peça texto, letras ou números escritos na imagem.
Cenas:
${lista.map((c) => c.n + '. ' + c.texto).join('\n')}
${paraChat ? `Responda com os prompts numerados, um por linha, agrupados em conjuntos de 24 (Conjunto A: 1–24, Conjunto B: 25–48…), sem comentários. Se não couber tudo numa resposta, pare no fim de um conjunto; eu peço para continuar.` : `Responda apenas com um array JSON de ${lista.length} strings, na mesma ordem das cenas.`}`;
  }

  function erroClaude(e) {
    const c = e && e.code;
    if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(c)) {
      document.body.classList.remove('com-claude');
      return 'Claude não está liberado nesta página. Use os pedidos para copiar em outra IA.';
    }
    if (c === 'rate_limited') return e.reason === 'usage_limit' ? 'Seu limite de uso do Claude acabou por enquanto.' : 'Muitas chamadas agora. Tente de novo em instantes.';
    if (c === 'refused') return 'Claude preferiu não escrever isso. Tente outro tema.';
    if (c === 'invalid_json') return 'A resposta veio fora do formato. Tente de novo.';
    if (c === 'session_expired') return 'Sua sessão expirou. Entre de novo no Claude.';
    if (c === 'prompt_too_large') return 'O roteiro está grande demais para um pedido só.';
    return 'Não deu certo agora. Tente de novo.';
  }

  const limparTextoIA = (t) => t.replace(/^\s*#+\s.*$/gm, '').replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim();

  let controleRoteiro = null;
  let controlePrompts = null;

  $('#btTemas').addEventListener('click', async () => {
    if (!sample) return;
    const b = $('#btTemas');
    b.disabled = true;
    status('stRoteiro', 'Pensando em temas…');
    try {
      const temas = await sample.json(pedidoTemas($('#tema').value.trim(), false), { modelTier: 'quick', cache: false });
      const lista = (Array.isArray(temas) ? temas : []).filter((t) => typeof t === 'string').slice(0, 12);
      $('#temas').innerHTML = lista.map((t) => `<button type="button">${esc(t)}</button>`).join('');
      status('stRoteiro', lista.length ? 'Escolha um tema ou escreva o seu.' : 'Não vieram temas. Tente de novo.', lista.length ? '' : 'erro');
    } catch (e) {
      if (e && e.code !== 'cancelled') status('stRoteiro', erroClaude(e), 'erro');
    } finally {
      b.disabled = false;
    }
  });

  $('#temas').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    $('#tema').value = b.textContent;
    S.tema = b.textContent;
    salvar();
  });

  $('#btEscrever').addEventListener('click', async () => {
    if (!sample) return;
    const tema = $('#tema').value.trim();
    if (!tema) {
      status('stRoteiro', 'Escreva ou escolha um tema primeiro.', 'erro');
      return;
    }
    const minutos = Number($('#duracao').value);
    const anterior = S.roteiro;
    controleRoteiro = new AbortController();
    $('#btEscrever').disabled = true;
    $('#btParar').hidden = false;
    status('stRoteiro', 'Pensando… pode levar até um minuto.');
    try {
      const { text, truncated } = await sample(pedidoRoteiro(tema, minutos), {
        signal: controleRoteiro.signal,
        cache: false,
        onText: ({ text: parcial }) => {
          $('#roteiro').value = parcial;
          status('stRoteiro', 'Escrevendo…');
        },
      });
      S.roteiro = limparTextoIA(text);
      S.tema = tema;
      S.exemplo = false;
      $('#roteiro').value = S.roteiro;
      refazerCenas();
      salvar();
      const palavras = S.roteiro.split(/\s+/).filter(Boolean).length;
      status('stRoteiro', truncated ? 'O texto foi cortado no limite de tamanho; revise o final.' : `Pronto: ${palavras} palavras em ${S.cenas.length} cenas. Revise e dê o seu toque.`, truncated ? 'erro' : 'ok');
    } catch (e) {
      const parcial = e && e.text ? limparTextoIA(e.text) : '';
      if (parcial) {
        S.roteiro = parcial;
        refazerCenas();
        salvar();
      } else {
        S.roteiro = anterior;
      }
      $('#roteiro').value = S.roteiro;
      const parado = e && e.code === 'cancelled';
      status('stRoteiro', parado ? 'Parado. O que já foi escrito ficou no roteiro.' : parcial ? 'A resposta parou no meio; o texto parcial ficou no roteiro. Tente de novo se quiser.' : erroClaude(e), parado ? '' : 'erro');
    } finally {
      $('#btEscrever').disabled = false;
      $('#btParar').hidden = true;
      controleRoteiro = null;
    }
  });

  $('#btParar').addEventListener('click', () => controleRoteiro && controleRoteiro.abort());
  $('#btPararPrompts').addEventListener('click', () => controlePrompts && controlePrompts.abort());

  $('#btPrompts').addEventListener('click', async () => {
    if (!sample || !S.cenas.length) return;
    // Só as cenas sem prompt; se todas já têm, refaz todas.
    let alvo = S.cenas.map((c, i) => ({ n: i + 1, texto: c.texto })).filter((c) => !S.prompts.has(c.texto));
    const refazer = !alvo.length;
    if (refazer) alvo = S.cenas.map((c, i) => ({ n: i + 1, texto: c.texto }));
    const LOTE = 30;
    const lotes = [];
    for (let a = 0; a < alvo.length; a += LOTE) lotes.push(alvo.slice(a, a + LOTE));
    const ctl = new AbortController();
    controlePrompts = ctl;
    $('#btPrompts').disabled = true;
    $('#btPararPrompts').hidden = false;
    let feitos = 0;
    let proximo = 0;
    status('stPrompts', `${refazer ? 'Refazendo' : 'Criando'} ${alvo.length} prompts…`);
    // Dois pedidos por vez: o Claude atende alguns em paralelo.
    const trabalhar = async () => {
      while (proximo < lotes.length && !ctl.signal.aborted) {
        const lote = lotes[proximo++];
        const r = await sample.json(pedidoPrompts(lote, false), { signal: ctl.signal });
        if (!Array.isArray(r)) throw { code: 'invalid_json' };
        lote.forEach((c, k) => {
          if (typeof r[k] === 'string' && r[k].trim()) S.prompts.set(c.texto, r[k].trim());
        });
        feitos += lote.length;
        status('stPrompts', `${refazer ? 'Refazendo' : 'Criando'} prompts… ${feitos} de ${alvo.length}`);
        renderLista();
        atualizarConjuntos();
        salvar();
      }
    };
    try {
      await Promise.all([trabalhar(), trabalhar()].map((p) => p.catch((e) => {
        ctl.abort();
        throw e;
      })));
      status('stPrompts', `${alvo.length} prompts prontos. Copie por conjunto abaixo e gere as imagens na ordem das cenas.`, 'ok');
    } catch (e) {
      const parado = e && e.code === 'cancelled';
      status('stPrompts', parado ? `Parado. ${feitos ? `Os ${feitos} prompts já criados ficaram salvos.` : ''}` : erroClaude(e), parado ? '' : 'erro');
    } finally {
      $('#btPrompts').disabled = false;
      $('#btPararPrompts').hidden = true;
      if (controlePrompts === ctl) controlePrompts = null;
    }
  });

  // -------------------------------------------------------------------
  // Copiar
  // -------------------------------------------------------------------

  function textoNarracao() {
    return normalizarRoteiro(S.roteiro).replace(/\s*\|\s*/g, ' ');
  }
  function normalizarRoteiro(t) {
    return t.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  function textoParaCopiar(tipo) {
    if (tipo === 'temas') return pedidoTemas($('#tema').value.trim(), true);
    if (tipo === 'roteiro') return pedidoRoteiro($('#tema').value.trim() || EXEMPLO_TEMA, Number($('#duracao').value));
    if (tipo === 'pedidoPrompts') return pedidoPrompts(S.cenas.map((c, i) => ({ n: i + 1, texto: c.texto })), true);
    if (tipo === 'voz') return VOZ;
    if (tipo === 'narracao') return textoNarracao();
    if (tipo === 'srt') return P.gerarSRT(S.cenas);
    if (tipo.startsWith('conj:')) {
      const [, a, b] = tipo.split(':').map(Number);
      return textoConjunto(a, b);
    }
    return '';
  }

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copiar]');
    if (!b) return;
    const texto = textoParaCopiar(b.dataset.copiar);
    if (!texto) return;
    try {
      await navigator.clipboard.writeText(texto);
      const original = b.textContent;
      b.textContent = 'Copiado!';
      setTimeout(() => (b.textContent = original), 1400);
    } catch (err) {
      $('#manualTexto').value = texto;
      $('#manual').hidden = false;
      $('#manualTexto').focus();
      $('#manualTexto').select();
    }
  });
  $('#btFecharManual').addEventListener('click', () => ($('#manual').hidden = true));

  // -------------------------------------------------------------------
  // Exportação
  // -------------------------------------------------------------------

  let exportando = false;
  let cancelar = false;
  let video = null;

  const dimensoes = () => (S.cfg.resolucao === 720 ? [1280, 720] : [1920, 1080]);
  const NOME_CODEC = { avc: 'H.264', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', aac: 'AAC', opus: 'Opus', vorbis: 'Vorbis' };

  async function formatoProvavel() {
    if (!('VideoEncoder' in window)) return null;
    const [w, h] = dimensoes();
    const suporta = (cfg, Enc) => Enc.isConfigSupported(cfg).then((r) => r.supported).catch(() => false);
    const avc = await suporta({ codec: 'avc1.640028', width: w, height: h, bitrate: 8e6, framerate: 30 }, VideoEncoder);
    const temAE = 'AudioEncoder' in window;
    if (avc) {
      const aac = temAE && (await suporta({ codec: 'mp4a.40.2', numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 }, AudioEncoder));
      return aac ? 'MP4 (H.264 + AAC)' : 'MP4 (H.264 + Opus)';
    }
    const vp9 = await suporta({ codec: 'vp09.00.40.08', width: w, height: h, bitrate: 8e6, framerate: 30 }, VideoEncoder);
    return vp9 ? 'WebM (VP9 + Opus)' : 'WebM';
  }

  // Mediabunny (MPL-2.0) grava o MP4. Versão fixa, carregada só quando for usada.
  const URL_MEDIABUNNY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.2/dist/bundles/mediabunny.min.mjs';
  let promessaMB = null;
  function carregarMediabunny() {
    if (!promessaMB) {
      promessaMB = import(URL_MEDIABUNNY).catch(() => {
        promessaMB = null;
        throw new Error('sem-biblioteca');
      });
    }
    return promessaMB;
  }

  /** Recebe os pedaços do arquivo (inclusive reescritas do cabeçalho) e monta um Blob sem guardar tudo em memória. */
  function criarDestino() {
    const partes = [];
    let fim = 0;
    const stream = new WritableStream({
      write(ch) {
        const dados = ch.data;
        const pos = ch.position;
        const n = dados.byteLength;
        if (pos === fim) {
          partes.push({ pos, tam: n, blob: new Blob([dados]) });
          fim += n;
          return;
        }
        if (pos > fim) {
          partes.push({ pos: fim, tam: pos - fim, blob: new Blob([new Uint8Array(pos - fim)]) });
          partes.push({ pos, tam: n, blob: new Blob([dados]) });
          fim = pos + n;
          return;
        }
        const fimEscrita = pos + n;
        for (const p of partes) {
          const pf = p.pos + p.tam;
          if (pf <= pos || p.pos >= fimEscrita) continue;
          const a = Math.max(pos, p.pos);
          const b = Math.min(fimEscrita, pf);
          p.blob = new Blob([p.blob.slice(0, a - p.pos), dados.subarray(a - pos, b - pos), p.blob.slice(b - p.pos)]);
        }
        if (fimEscrita > fim) {
          const resto = dados.subarray(fim - pos);
          partes.push({ pos: fim, tam: resto.byteLength, blob: new Blob([resto]) });
          fim = fimEscrita;
        }
      },
    });
    return { stream, blob: (tipo) => new Blob(partes.map((p) => p.blob), { type: tipo }) };
  }

  function fatiaAudio(buffer, i0, i1) {
    const out = new AudioBuffer({ length: i1 - i0, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
    for (let c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c).subarray(i0, i1), c);
    return out;
  }

  async function reamostrar(buffer, taxa) {
    const oac = new OfflineAudioContext(buffer.numberOfChannels, Math.ceil(buffer.duration * taxa), taxa);
    const src = oac.createBufferSource();
    src.buffer = buffer;
    src.connect(oac.destination);
    src.start();
    return oac.startRendering();
  }

  function fimExportacao() {
    exportando = false;
    $('#btGerar').disabled = false;
    $('#btCancelar').hidden = true;
    $('#btPlay').disabled = false;
  }

  async function gerarVideo() {
    if (exportando || !S.cenas.length) return;
    if (!('VideoEncoder' in window)) {
      status('stVideo', 'Este navegador não consegue gerar vídeo. Use o Chrome ou o Edge no computador.', 'erro');
      return;
    }
    pausar();
    exportando = true;
    cancelar = false;
    video = null;
    $('#saida').hidden = true;
    $('#btGerar').disabled = true;
    $('#btCancelar').hidden = false;
    $('#btPlay').disabled = true;
    $('#barra').hidden = false;
    $('#barraFill').style.width = '0%';
    status('stVideo', 'Preparando…');
    let saida = null;
    try {
      const MB = await carregarMediabunny();
      await document.fonts.load(`40px "Gochi Hand"`).catch(() => {});
      const [W, H] = dimensoes();
      const fps = 30;
      const dur = S.dur;
      const vcodec = await MB.getFirstEncodableVideoCodec(['avc', 'vp9', 'av1', 'vp8'], { width: W, height: H, frameRate: fps });
      if (!vcodec) throw new Error('sem-codec');
      const mp4 = vcodec === 'avc' || vcodec === 'av1';
      let audio = S.audio ? S.audio.buffer : null;
      let acodec = null;
      if (audio) {
        const opcoes = { numberOfChannels: audio.numberOfChannels, sampleRate: 48000 };
        acodec = await MB.getFirstEncodableAudioCodec(mp4 ? ['aac', 'opus'] : ['opus', 'vorbis'], opcoes);
        if (!acodec) throw new Error('sem-codec-audio');
        if (audio.sampleRate !== 48000 && (acodec !== 'aac' || audio.sampleRate !== 44100)) audio = await reamostrar(audio, 48000);
      }
      const destino = criarDestino();
      saida = new MB.Output({
        format: mp4 ? new MB.Mp4OutputFormat({ fastStart: false }) : new MB.WebMOutputFormat(),
        target: new MB.StreamTarget(destino.stream, { chunked: true, chunkSize: 8 * 1024 * 1024 }),
      });
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d', { alpha: false });
      const fonteVideo = new MB.CanvasSource(canvas, { codec: vcodec, quality: MB.QUALITY_HIGH, keyFrameInterval: 2 });
      saida.addVideoTrack(fonteVideo, { frameRate: fps });
      let fonteSom = null;
      if (audio) {
        fonteSom = new MB.AudioBufferSource({ codec: acodec, quality: MB.QUALITY_HIGH });
        saida.addAudioTrack(fonteSom);
      }
      await saida.start();

      const total = Math.max(1, Math.ceil(dur * fps - 1e-6));
      let amostra = 0;
      const t0 = performance.now();
      for (let f = 0; f < total; f++) {
        if (cancelar) throw new Error('cancelado');
        const t = f / fps;
        if (fonteSom) {
          const alvo = Math.min(audio.length, Math.round((t + 2) * audio.sampleRate));
          while (amostra < alvo) {
            const prox = Math.min(alvo, amostra + audio.sampleRate);
            await fonteSom.add(fatiaAudio(audio, amostra, prox));
            amostra = prox;
          }
        }
        const i = cenaEm(t);
        for (const j of [i, i + 1]) {
          const e = pedirBitmap(S.imagens[j]);
          if (e && j === i) await e.p;
        }
        desenharQuadro(ctx, W, H, t);
        await fonteVideo.add(t, Math.min(1 / fps, dur - t));
        if (f % 15 === 0) {
          const pct = (f / total) * 100;
          const passou = (performance.now() - t0) / 1000;
          const falta = f > 30 ? (passou / f) * (total - f) : 0;
          $('#barraFill').style.width = pct.toFixed(1) + '%';
          status('stVideo', `Gerando… ${Math.floor(pct)}%${falta ? ` · falta cerca de ${P.formatarTempo(falta)}` : ''}. Mantenha esta aba aberta.`);
        }
      }
      if (fonteSom) {
        while (amostra < audio.length) {
          const prox = Math.min(audio.length, amostra + audio.sampleRate);
          await fonteSom.add(fatiaAudio(audio, amostra, prox));
          amostra = prox;
        }
      }
      status('stVideo', 'Finalizando o arquivo…');
      await saida.finalize();
      const tipo = mp4 ? 'video/mp4' : 'video/webm';
      const blob = destino.blob(tipo);
      const nomeBase = (S.tema || 'video').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'video';
      video = { blob, nome: `palito-${nomeBase}.${mp4 ? 'mp4' : 'webm'}` };
      $('#barraFill').style.width = '100%';
      const seg = (performance.now() - t0) / 1000;
      const formato = `${mp4 ? 'MP4' : 'WebM'} (${NOME_CODEC[vcodec] || vcodec}${acodec ? ' + ' + (NOME_CODEC[acodec] || acodec) : ''})`;
      status('stVideo', `Pronto: ${formato}, ${W}×${H}, ${P.formatarTempo(dur)}, ${virgula(blob.size / 1048576)} MB, gerado em ${P.formatarTempo(seg)}.`, 'ok');
      $('#saida').hidden = false;
    } catch (e) {
      if (saida && saida.state !== 'finalized' && saida.state !== 'canceled') {
        try { await saida.cancel(); } catch (err) { /* nada */ }
      }
      const msg = e && e.message === 'cancelado' ? 'Cancelado.'
        : e && e.message === 'sem-codec' ? 'Este navegador não tem um codificador de vídeo disponível. Use o Chrome ou o Edge no computador.'
          : e && e.message === 'sem-codec-audio' ? 'Este navegador não consegue codificar o áudio. Use o Chrome ou o Edge no computador.'
            : e && e.message === 'sem-biblioteca' ? 'Não consegui carregar o gravador de vídeo. Confira a internet e tente de novo.'
            : 'Não deu para gerar o vídeo: ' + (e && e.message ? e.message : 'erro desconhecido') + '.';
      status('stVideo', msg, e && e.message === 'cancelado' ? '' : 'erro');
      $('#barra').hidden = true;
    } finally {
      fimExportacao();
    }
  }

  async function salvarVideo() {
    if (!video) return;
    if (downloads) {
      try {
        await downloads.save({ filename: video.nome, data: video.blob });
        status('stVideo', 'Vídeo salvo. Agora é revisar e publicar.', 'ok');
      } catch (e) {
        const c = e && e.code;
        const msg = c === 'declined' ? 'Download cancelado.'
          : c === 'too_large' ? 'O arquivo passou do limite deste app. Gere em 720p ou abra esta página no navegador do computador.'
            : c === 'host_unavailable' ? 'Este app não salva arquivos. Abra esta página no navegador do computador.'
              : c === 'rate_limited' ? 'Aguarde um instante e tente de novo.'
                : 'Não foi possível salvar aqui.';
        status('stVideo', msg, c === 'declined' ? '' : 'erro');
      }
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(video.blob);
    a.download = video.nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // -------------------------------------------------------------------
  // Eventos dos controles
  // -------------------------------------------------------------------

  function abrirAba(nome) {
    $$('.aba-bt').forEach((b) => b.setAttribute('aria-selected', String(b.id === 't-' + nome)));
    $$('.aba').forEach((a) => (a.hidden = a.id !== 'aba-' + nome));
    if (nome === 'video') {
      renderChecklist();
      carregarMediabunny().catch(() => {});
    }
    try { localStorage.setItem(CHAVE + ':aba', nome); } catch (e) { /* nada */ }
  }
  $$('.aba-bt').forEach((b) => b.addEventListener('click', () => abrirAba(b.id.slice(2))));
  $('.abas').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const abas = $$('.aba-bt');
    const i = abas.indexOf(document.activeElement);
    if (i < 0) return;
    const j = (i + (e.key === 'ArrowRight' ? 1 : abas.length - 1)) % abas.length;
    abas[j].focus();
    abrirAba(abas[j].id.slice(2));
  });

  let timerRoteiro = 0;
  $('#roteiro').addEventListener('input', () => {
    clearTimeout(timerRoteiro);
    timerRoteiro = setTimeout(() => {
      S.roteiro = $('#roteiro').value;
      S.exemplo = S.roteiro.trim() === EXEMPLO.trim();
      refazerCenas();
      salvar();
    }, 350);
  });
  $('#tema').addEventListener('input', () => {
    S.tema = $('#tema').value;
    salvar();
  });
  $('#ritmo').addEventListener('input', () => {
    S.ritmo = Number($('#ritmo').value);
    $('#ritmoVal').textContent = virgula(S.ritmo) + ' s';
    refazerCenas();
    salvar();
  });
  $('#estiloPreset').addEventListener('change', () => {
    S.estiloPreset = $('#estiloPreset').value;
    if (ESTILOS[S.estiloPreset]) {
      S.estilo = ESTILOS[S.estiloPreset];
      $('#estilo').value = S.estilo;
    } else $('#estilo').focus();
    salvar();
  });
  $('#estilo').addEventListener('input', () => {
    S.estilo = $('#estilo').value;
    S.estiloPreset = 'meu';
    $('#estiloPreset').value = 'meu';
    salvar();
  });

  function ligarSoltar(rotulo, input, aoReceber) {
    input.addEventListener('change', () => {
      if (input.files.length) aoReceber(input.files);
      input.value = '';
    });
    rotulo.addEventListener('dragover', (e) => {
      e.preventDefault();
      rotulo.classList.add('sobre');
    });
    rotulo.addEventListener('dragleave', () => rotulo.classList.remove('sobre'));
    rotulo.addEventListener('drop', (e) => {
      e.preventDefault();
      rotulo.classList.remove('sobre');
      if (e.dataTransfer.files.length) aoReceber(e.dataTransfer.files);
    });
  }
  ligarSoltar($('#soltarImagens'), $('#arqImagens'), (f) => anexarImagens(f, 0));
  ligarSoltar($('#soltarAudio'), $('#arqAudio'), carregarAudio);

  $('#atraso').addEventListener('input', () => {
    S.atraso = Number($('#atraso').value);
    rotuloAtraso();
    recalcularTempos();
    atualizarTemposLista();
    desenhar();
  });
  $('#btRessincronizar').addEventListener('click', () => {
    S.manual.clear();
    S.atraso = 0;
    $('#atraso').value = '0';
    rotuloAtraso();
    recalcularTempos();
    renderTudo();
    status('stAudio', 'Sincronizado de novo.', 'ok');
  });
  $('#btTirarAudio').addEventListener('click', () => {
    pausar();
    S.audio = null;
    S.manual.clear();
    recalcularTempos();
    S.t = limitar(S.t, 0, S.dur);
    renderTudo();
    $('#grupoAjuste').hidden = true;
    status('stAudio', 'Narração removida.');
  });

  $('#resolucao').addEventListener('change', () => {
    S.cfg.resolucao = Number($('#resolucao').value);
    renderChecklist();
    salvar();
  });
  $('#movimento').addEventListener('change', () => {
    S.cfg.movimento = Number($('#movimento').value);
    planejar();
    desenhar();
    salvar();
  });
  $('#ajuste').addEventListener('change', () => {
    S.cfg.ajuste = $('#ajuste').value;
    desenhar();
    salvar();
  });

  $('#btGerar').addEventListener('click', gerarVideo);
  $('#btCancelar').addEventListener('click', () => (cancelar = true));
  $('#btSalvar').addEventListener('click', salvarVideo);

  $('#btPlay').addEventListener('click', () => (S.tocando ? pausar() : tocar()));
  $('#btAnterior').addEventListener('click', () => pularCena(-1));
  $('#btProxima').addEventListener('click', () => pularCena(1));
  $('#btMaisZoom').addEventListener('click', () => zoomLt(2));
  $('#btMenosZoom').addEventListener('click', () => zoomLt(0.5));

  function liberarTudo() {
    pausar();
    S.imagens.forEach(liberarImagem);
    S.imagens = [];
    S.audio = null;
    S.manual.clear();
    S.prompts.clear();
    $('#grupoAjuste').hidden = true;
    status('stAudio', '');
    status('stImagens', '');
    status('stPrompts', '');
  }

  let timerLimpar = 0;
  $('#btLimpar').addEventListener('click', () => {
    const b = $('#btLimpar');
    if (!b.dataset.confirmar) {
      b.dataset.confirmar = '1';
      b.textContent = 'Toque de novo para apagar tudo';
      timerLimpar = setTimeout(() => {
        delete b.dataset.confirmar;
        b.textContent = 'Começar do zero';
      }, 4000);
      return;
    }
    clearTimeout(timerLimpar);
    delete b.dataset.confirmar;
    b.textContent = 'Começar do zero';
    liberarTudo();
    S.roteiro = '';
    S.tema = '';
    S.exemplo = false;
    $('#roteiro').value = '';
    $('#tema').value = '';
    S.t = 0;
    refazerCenas();
    salvar();
    $('#roteiro').focus();
  });
  $('#btExemplo').addEventListener('click', () => {
    liberarTudo();
    S.roteiro = EXEMPLO;
    S.tema = EXEMPLO_TEMA;
    S.exemplo = true;
    $('#roteiro').value = EXEMPLO;
    $('#tema').value = EXEMPLO_TEMA;
    S.t = 0;
    refazerCenas();
    salvar();
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select, button, a, summary, [contenteditable]')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (S.tocando) pausar();
      else tocar();
    } else if (e.key === 'ArrowRight') pularCena(1);
    else if (e.key === 'ArrowLeft') pularCena(-1);
  });

  // -------------------------------------------------------------------
  // Início
  // -------------------------------------------------------------------

  async function iniciarCapacidades() {
    const usar = window.claude && typeof window.claude.use === 'function' ? (n) => window.claude.use(n).catch(() => null) : async () => null;
    const [s, d] = await Promise.all([usar('sample'), usar('downloads')]);
    sample = s;
    downloads = d;
    document.body.classList.toggle('com-claude', !!sample);
  }

  function preencherCampos() {
    $('#roteiro').value = S.roteiro;
    $('#tema').value = S.tema;
    $('#ritmo').value = String(S.ritmo);
    $('#ritmoVal').textContent = virgula(S.ritmo) + ' s';
    $('#estiloPreset').value = ESTILOS[S.estiloPreset] || S.estiloPreset === 'meu' ? S.estiloPreset : 'classico';
    $('#estilo').value = S.estilo;
    $('#resolucao').value = String(S.cfg.resolucao);
    $('#movimento').value = String(S.cfg.movimento);
    $('#ajuste').value = S.cfg.ajuste;
    rotuloAtraso();
  }

  function iniciar() {
    let salvo = null;
    try { salvo = JSON.parse(localStorage.getItem(CHAVE) || 'null'); } catch (e) { salvo = null; }
    aplicarEstado(salvo);
    lerCores();
    preencherCampos();
    refazerCenas();
    let aba = 'roteiro';
    try { aba = localStorage.getItem(CHAVE + ':aba') || 'roteiro'; } catch (e) { /* nada */ }
    abrirAba(['roteiro', 'cenas', 'narracao', 'video'].includes(aba) ? aba : 'roteiro');
    new ResizeObserver(ajustarTela).observe(tela);
    new ResizeObserver(() => desenharLinhaTempo()).observe(ltRol);
    const tema = window.matchMedia('(prefers-color-scheme: dark)');
    const recolorir = () => {
      lerCores();
      desenharLinhaTempo();
    };
    if (tema.addEventListener) tema.addEventListener('change', recolorir);
    new MutationObserver(recolorir).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    if (document.fonts && document.fonts.load) {
      document.fonts.load(`40px "Gochi Hand"`).then(() => {
        limparCartoes();
        renderLista();
        ultimaCena = -2;
        desenhar();
      }).catch(() => {});
    }
    iniciarCapacidades();
  }

  iniciar();
})();
