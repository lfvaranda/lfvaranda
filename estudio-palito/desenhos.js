/*
 * Estúdio Palito — rascunhos
 * Desenha um cartão de storyboard (bonequinho palito + objeto + texto da
 * cena) para as cenas que ainda não têm imagem. Usado na prévia e no vídeo.
 */
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.Desenhos = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TINTA = '#1d1d1b';
  const AMARELO = '#ffd43b';
  const VERMELHO = '#e3392b';
  const AZUL = '#2457e6';
  const ROSA = '#f4a7b9';
  const FONTE = '"Gochi Hand", "Comic Sans MS", "Chalkboard SE", cursive';

  function aleatorio(semente) {
    let s = (semente >>> 0) % 2147483647 || 1;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  }

  const sem = (t) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  /** Escolhe pose e objeto a partir de palavras do texto. */
  function interpretar(texto, indice) {
    const t = sem(texto);
    const regras = [
      [/dorm|cama|cochil|deita|microsson/, 'deitado', 'cama'],
      [/cerebr|mente|pensa|memoria|neuron|imagin/, 'pensando', 'cerebro'],
      [/transit|carro|dirig|estrada|rua\b/, 'apontando', 'carro'],
      [/aviao|avioes|voo|aeroporto/, 'apontando', 'aviao'],
      [/hospita|medic|doen|saude|remedio/, 'parado', 'hospital'],
      [/alucina|sombra|medo|perigo|grito|voz|vozes/, 'assustado', 'interrogacao'],
      [/sono|acordad|cansa|noite|madrugada/, 'parado', 'lua'],
      [/hora|minuto|segundo|dia\b|dias\b|semana|tempo|relogio|record/, 'apontando', 'relogio'],
      [/dinheiro|reais|dolar|rico|salario|pagar|preco/, 'comemorando', 'dinheiro'],
      [/corr|fug|pressa|rapid/, 'correndo', null],
      [/!|incrivel|chocante|uau|surpre/, 'comemorando', null],
    ];
    for (const [re, pose, objeto] of regras) if (re.test(t)) return { pose, objeto };
    if (/\?\s*$/.test(texto) || /^e se\b/.test(t)) return { pose: 'pensando', objeto: 'interrogacao' };
    const ciclo = ['parado', 'acenando', 'apontando', 'pensando'];
    return { pose: ciclo[indice % ciclo.length], objeto: null };
  }

  // Ângulos dos membros: 0 = para baixo, 90 = para a direita, 180 = para cima.
  // Cada membro: [segmento de cima, segmento de baixo].
  const POSES = {
    parado: { ae: [-18, -12], ad: [18, 12], pe: [-10, -8], pd: [10, 8], incl: 0 },
    acenando: { ae: [-18, -10], ad: [125, 165], pe: [-10, -8], pd: [10, 8], incl: 0 },
    apontando: { ae: [-20, -12], ad: [88, 92], pe: [-12, -8], pd: [12, 8], incl: 0 },
    pensando: { ae: [-25, 40], ad: [35, 160], pe: [-8, -6], pd: [8, 6], incl: -3 },
    assustado: { ae: [-140, -170], ad: [140, 170], pe: [-20, -14], pd: [20, 14], incl: 0 },
    comemorando: { ae: [-150, -165], ad: [150, 165], pe: [-16, -10], pd: [16, 10], incl: 0 },
    correndo: { ae: [55, 120], ad: [-50, 10], pe: [38, -5], pd: [-35, -10], incl: 14 },
    deitado: { ae: [-20, -12], ad: [18, 12], pe: [-6, -4], pd: [6, 4], incl: 0 },
  };

  function dir(graus) {
    const r = (graus * Math.PI) / 180;
    return [Math.sin(r), Math.cos(r)];
  }

  /** Linha com um leve tremor, como feita à mão. */
  function traco(ctx, x1, y1, x2, y2, rnd, amp) {
    const mx = (x1 + x2) / 2 + (rnd() - 0.5) * amp;
    const my = (y1 + y2) / 2 + (rnd() - 0.5) * amp;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(mx, my, x2, y2);
    ctx.stroke();
  }

  function circulo(ctx, x, y, r, rnd, preencher) {
    ctx.beginPath();
    const ini = rnd() * Math.PI * 2;
    const passos = 28;
    for (let i = 0; i <= passos + 2; i++) {
      const a = ini + (i / passos) * Math.PI * 2;
      const rr = r * (1 + (rnd() - 0.5) * 0.06);
      const px = x + Math.cos(a) * rr;
      const py = y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    if (preencher) {
      ctx.fillStyle = preencher;
      ctx.fill();
    }
    ctx.stroke();
  }

  /** Bonequinho palito com os pés em (x, chao) e altura h. */
  function palito(ctx, x, chao, h, nomePose, rnd, olhando) {
    const pose = POSES[nomePose] || POSES.parado;
    const lado = olhando || 1;
    ctx.save();
    ctx.strokeStyle = TINTA;
    ctx.lineWidth = Math.max(2, h * 0.042);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const tremor = h * 0.02;
    if (nomePose === 'deitado') {
      // Gira em volta dos pés: a cabeça vai para a esquerda e o rosto olha para cima.
      ctx.translate(x, chao);
      ctx.rotate(-Math.PI / 2);
      ctx.translate(-x, -chao);
    }
    const cabeca = h * 0.13;
    const quadril = [x, chao - h * 0.42];
    const incl = dir(180 + pose.incl * lado);
    const tronco = h * 0.34;
    const pescoco = [quadril[0] + incl[0] * tronco, quadril[1] + incl[1] * tronco];
    const ombro = [quadril[0] + incl[0] * tronco * 0.82, quadril[1] + incl[1] * tronco * 0.82];

    const membro = (base, [a1, a2], comp) => {
      const d1 = dir(a1 * lado);
      const meio = [base[0] + d1[0] * comp * 0.5, base[1] + d1[1] * comp * 0.5];
      const d2 = dir(a2 * lado);
      const fim = [meio[0] + d2[0] * comp * 0.5, meio[1] + d2[1] * comp * 0.5];
      traco(ctx, base[0], base[1], meio[0], meio[1], rnd, tremor);
      traco(ctx, meio[0], meio[1], fim[0], fim[1], rnd, tremor);
    };
    traco(ctx, quadril[0], quadril[1], pescoco[0], pescoco[1], rnd, tremor);
    membro(quadril, pose.pe, h * 0.44);
    membro(quadril, pose.pd, h * 0.44);
    membro(ombro, pose.ae, h * 0.34);
    membro(ombro, pose.ad, h * 0.34);
    const cc = [pescoco[0] + incl[0] * cabeca, pescoco[1] + incl[1] * cabeca];
    circulo(ctx, cc[0], cc[1], cabeca, rnd, '#ffffff');
    // Rosto: dois pontos e uma boca que muda com a pose.
    ctx.fillStyle = TINTA;
    const olho = cabeca * 0.12;
    const ox = cc[0] + cabeca * 0.22 * lado;
    for (const dx of [-cabeca * 0.22, cabeca * 0.22]) {
      ctx.beginPath();
      if (nomePose === 'deitado') {
        ctx.lineWidth = Math.max(1.5, h * 0.02);
        ctx.moveTo(ox + dx - olho * 1.4, cc[1] - cabeca * 0.12);
        ctx.lineTo(ox + dx + olho * 1.4, cc[1] - cabeca * 0.12);
        ctx.stroke();
      } else {
        ctx.arc(ox + dx, cc[1] - cabeca * 0.12, olho, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.lineWidth = Math.max(1.5, h * 0.022);
    ctx.beginPath();
    if (nomePose === 'assustado') ctx.arc(ox, cc[1] + cabeca * 0.38, cabeca * 0.16, 0, Math.PI * 2);
    else if (nomePose === 'deitado') {
      ctx.moveTo(ox - cabeca * 0.2, cc[1] + cabeca * 0.35);
      ctx.lineTo(ox + cabeca * 0.2, cc[1] + cabeca * 0.35);
    } else ctx.arc(ox, cc[1] + cabeca * 0.18, cabeca * 0.3, 0.2 * Math.PI, 0.8 * Math.PI);
    ctx.stroke();
    ctx.restore();
  }

  function objeto(ctx, tipo, x, chao, h, rnd) {
    ctx.save();
    ctx.strokeStyle = TINTA;
    ctx.lineWidth = Math.max(2, h * 0.032);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const tr = h * 0.015;
    switch (tipo) {
      case 'cama': {
        const w = h * 1.1;
        const x0 = x - w / 2;
        const topo = chao - h * 0.28;
        ctx.fillStyle = '#dbe6ff';
        ctx.fillRect(x0, topo, w, h * 0.16);
        ctx.strokeRect(x0, topo, w, h * 0.16);
        traco(ctx, x0, chao - h * 0.5, x0, chao, rnd, tr);
        traco(ctx, x0 + w, topo, x0 + w, chao, rnd, tr);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(x0 + w * 0.13, topo - h * 0.04, w * 0.1, h * 0.06, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = AZUL;
        ctx.font = `${Math.round(h * 0.16)}px ${FONTE}`;
        ctx.fillText('z z Z', x0 + w * 0.12, topo - h * 0.36);
        break;
      }
      case 'relogio': {
        const r = h * 0.26;
        const cy = chao - h * 0.62;
        circulo(ctx, x, cy, r, rnd, '#ffffff');
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          traco(ctx, x + Math.cos(a) * r * 0.82, cy + Math.sin(a) * r * 0.82, x + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92, rnd, 0);
        }
        ctx.strokeStyle = VERMELHO;
        traco(ctx, x, cy, x + r * 0.5, cy - r * 0.25, rnd, 0);
        ctx.strokeStyle = TINTA;
        traco(ctx, x, cy, x - r * 0.1, cy - r * 0.68, rnd, 0);
        break;
      }
      case 'cerebro': {
        const cy = chao - h * 0.95;
        const r = h * 0.14;
        ctx.fillStyle = ROSA;
        ctx.beginPath();
        for (let i = 0; i < 7; i++) {
          const a = Math.PI + (i / 6) * Math.PI;
          ctx.moveTo(x + Math.cos(a) * r * 1.4 + r * 0.5, cy + Math.sin(a) * r * 0.9);
          ctx.arc(x + Math.cos(a) * r * 1.4, cy + Math.sin(a) * r * 0.9, r * 0.5, 0, Math.PI * 2);
        }
        ctx.ellipse(x, cy + r * 0.1, r * 1.5, r * 0.75, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        traco(ctx, x, cy - r * 1.1, x, cy + r * 0.7, rnd, r * 0.4);
        break;
      }
      case 'carro': {
        const w = h * 0.95;
        const x0 = x - w / 2;
        const base = chao - h * 0.1;
        ctx.fillStyle = VERMELHO;
        ctx.beginPath();
        ctx.moveTo(x0, base);
        ctx.lineTo(x0, base - h * 0.2);
        ctx.lineTo(x0 + w * 0.25, base - h * 0.22);
        ctx.lineTo(x0 + w * 0.38, base - h * 0.4);
        ctx.lineTo(x0 + w * 0.72, base - h * 0.4);
        ctx.lineTo(x0 + w * 0.85, base - h * 0.22);
        ctx.lineTo(x0 + w, base - h * 0.18);
        ctx.lineTo(x0 + w, base);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        circulo(ctx, x0 + w * 0.24, base, h * 0.09, rnd, TINTA);
        circulo(ctx, x0 + w * 0.76, base, h * 0.09, rnd, TINTA);
        break;
      }
      case 'aviao': {
        const cy = chao - h * 0.85;
        const w = h * 0.9;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(x, cy, w / 2, h * 0.08, -0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = AZUL;
        ctx.beginPath();
        ctx.moveTo(x - w * 0.05, cy);
        ctx.lineTo(x - w * 0.25, cy + h * 0.28);
        ctx.lineTo(x + w * 0.05, cy + h * 0.02);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        traco(ctx, x - w * 0.42, cy + h * 0.04, x - w * 0.52, cy - h * 0.18, rnd, 0);
        break;
      }
      case 'hospital': {
        const w = h * 0.8;
        const x0 = x - w / 2;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x0, chao - h * 0.8, w, h * 0.8);
        ctx.strokeRect(x0, chao - h * 0.8, w, h * 0.8);
        ctx.fillStyle = VERMELHO;
        const c = h * 0.07;
        ctx.fillRect(x - c * 0.5, chao - h * 0.7, c, c * 3);
        ctx.fillRect(x - c * 1.5, chao - h * 0.7 + c, c * 3, c);
        for (let i = 0; i < 3; i++) ctx.strokeRect(x0 + w * (0.12 + i * 0.3), chao - h * 0.32, w * 0.16, h * 0.14);
        break;
      }
      case 'lua': {
        const cy = chao - h * 0.95;
        const r = h * 0.17;
        ctx.fillStyle = AMARELO;
        ctx.beginPath();
        ctx.arc(x, cy, r, 0.35 * Math.PI, 1.65 * Math.PI, false);
        ctx.arc(x + r * 0.45, cy - r * 0.1, r * 0.8, 1.55 * Math.PI, 0.45 * Math.PI, true);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      }
      case 'dinheiro': {
        const w = h * 0.55;
        for (let i = 0; i < 3; i++) {
          const y = chao - h * (0.12 + i * 0.09);
          ctx.fillStyle = '#9bd38f';
          ctx.fillRect(x - w / 2 + i * 4, y - h * 0.08, w, h * 0.08);
          ctx.strokeRect(x - w / 2 + i * 4, y - h * 0.08, w, h * 0.08);
        }
        ctx.fillStyle = TINTA;
        ctx.font = `${Math.round(h * 0.2)}px ${FONTE}`;
        ctx.fillText('R$', x - h * 0.12, chao - h * 0.45);
        break;
      }
      case 'interrogacao': {
        ctx.fillStyle = VERMELHO;
        ctx.font = `${Math.round(h * 0.55)}px ${FONTE}`;
        ctx.textAlign = 'center';
        ctx.fillText('?', x, chao - h * 0.5);
        break;
      }
      default:
        break;
    }
    ctx.restore();
  }

  function quebrarLinhas(ctx, texto, largura) {
    const palavras = texto.split(/\s+/).filter(Boolean);
    const linhas = [];
    let atual = '';
    for (const p of palavras) {
      const teste = atual ? atual + ' ' + p : p;
      if (ctx.measureText(teste).width <= largura || !atual) atual = teste;
      else {
        linhas.push(atual);
        atual = p;
      }
    }
    if (atual) linhas.push(atual);
    return linhas;
  }

  /** Desenha o cartão de rascunho de uma cena em um contexto W×H. */
  function cartao(ctx, W, H, texto, indice) {
    const rnd = aleatorio(indice * 7919 + 13);
    const { pose, objeto: obj } = interpretar(texto, indice);
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // Moldura de storyboard desenhada à mão, só nas miniaturas: em tela
    // cheia o movimento de câmera cortaria a moldura nas bordas.
    const m = H * 0.05;
    if (W < 640) {
      ctx.strokeStyle = '#d7d4ca';
      ctx.lineWidth = Math.max(1, H * 0.004);
      traco(ctx, m, m, W - m, m, rnd, H * 0.004);
      traco(ctx, W - m, m, W - m, H - m, rnd, H * 0.004);
      traco(ctx, W - m, H - m, m, H - m, rnd, H * 0.004);
      traco(ctx, m, H - m, m, m, rnd, H * 0.004);
    }

    // Etiqueta da cena com marca-texto.
    const tag = H * 0.055;
    ctx.font = `${Math.round(tag)}px ${FONTE}`;
    const rotulo = 'CENA ' + String(indice + 1).padStart(2, '0');
    const lw = ctx.measureText(rotulo).width;
    ctx.fillStyle = AMARELO;
    ctx.fillRect(m * 1.6, m * 1.5, lw + tag * 0.8, tag * 1.3);
    ctx.fillStyle = TINTA;
    ctx.textBaseline = 'middle';
    ctx.fillText(rotulo, m * 1.6 + tag * 0.4, m * 1.5 + tag * 0.68);

    // Chão, bonequinho e objeto no terço esquerdo.
    const chao = H * 0.8;
    ctx.strokeStyle = TINTA;
    ctx.lineWidth = Math.max(2, H * 0.006);
    ctx.lineCap = 'round';
    traco(ctx, W * 0.08, chao, W * 0.44, chao, rnd, H * 0.01);
    const h = H * 0.5;
    if (pose === 'deitado') {
      const hf = h * 0.74;
      objeto(ctx, 'cama', W * 0.26, chao, h, rnd);
      palito(ctx, W * 0.26 + h * 0.5, chao - h * 0.28 - hf * 0.1, hf, 'deitado', rnd, 1);
    } else {
      palito(ctx, W * (obj ? 0.18 : 0.26), chao, h, pose, rnd, obj ? 1 : 1);
      if (obj) objeto(ctx, obj, W * 0.36, chao, h * 0.8, rnd);
    }

    // Texto da narração à direita, no maior tamanho que couber.
    const caixa = { x: W * 0.48, y: H * 0.2, w: W * 0.45, h: H * 0.62 };
    let tam = H * 0.095;
    let linhas = [];
    for (; tam > H * 0.04; tam *= 0.92) {
      ctx.font = `${Math.round(tam)}px ${FONTE}`;
      linhas = quebrarLinhas(ctx, texto, caixa.w);
      if (linhas.length * tam * 1.18 <= caixa.h) break;
    }
    ctx.fillStyle = TINTA;
    ctx.textBaseline = 'alphabetic';
    const altura = linhas.length * tam * 1.18;
    let y = caixa.y + (caixa.h - altura) / 2 + tam;
    for (const l of linhas) {
      ctx.fillText(l, caixa.x, y);
      y += tam * 1.18;
    }
    ctx.restore();
  }

  return { cartao, interpretar, FONTE };
});
