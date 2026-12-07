/*
 * Estúdio Palito — motor
 * Divide o roteiro em cenas, sincroniza as cenas com a narração e calcula
 * os movimentos de câmera. Sem dependências; roda no navegador e no Node.
 */
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.Palito = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------
  // Texto
  // ---------------------------------------------------------------------

  const CONJUNCOES = new Set([
    'e', 'mas', 'porque', 'pois', 'quando', 'enquanto', 'então', 'que', 'ou',
    'se', 'como', 'porém', 'até', 'depois', 'antes', 'onde', 'quanto', 'afinal',
    'ainda', 'agora', 'só', 'nem', 'logo', 'assim', 'embora', 'caso', 'mesmo',
  ]);

  const FIM_FRASE = /[.!?…]["'”’)\]]*$/;
  const FIM_ORACAO = /[,;:]["'”’)\]]*$/;

  /** Classe da pontuação no fim de um trecho: 2 = fim de frase, 1 = vírgula etc., 0 = nada. */
  function classeFinal(texto) {
    const t = texto.trim();
    if (FIM_FRASE.test(t) || /\.\.\.["'”’)]*$/.test(t)) return 2;
    if (FIM_ORACAO.test(t) || /[—–-]$/.test(t)) return 1;
    return 0;
  }

  function normalizar(texto) {
    return String(texto || '').replace(/\r\n?/g, '\n').replace(/[ \t ]+/g, ' ');
  }

  function palavraNua(token) {
    return token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  }

  /**
   * Divide o roteiro em cenas de ~`segundos` cada, cortando de preferência
   * no fim das frases, depois em vírgulas, depois antes de conjunções.
   * Parágrafos (linha em branco) e o caractere | sempre cortam.
   */
  function dividirCenas(roteiro, opcoes) {
    const segundos = (opcoes && opcoes.segundos) || 2.5;
    const ppm = (opcoes && opcoes.ppm) || 150;
    const alvo = Math.max(2, (segundos * ppm) / 60);
    const blocos = normalizar(roteiro).split(/\n[ \t]*\n|\|/);
    const cenas = [];

    for (const bloco of blocos) {
      const linhas = bloco.split('\n');
      const tokens = [];
      const quebraDepois = [];
      for (const linha of linhas) {
        const ts = linha.trim().split(/\s+/).filter(Boolean);
        ts.forEach((t, i) => {
          tokens.push(t);
          quebraDepois.push(i === ts.length - 1);
        });
      }
      const n = tokens.length;
      if (!n) continue;

      // Custo de cortar depois do token k.
      const penal = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        const t = tokens[k];
        const prox = k + 1 < n ? tokens[k + 1] : '';
        if (FIM_FRASE.test(t) || /\.\.\.$/.test(t) || quebraDepois[k]) penal[k] = 0;
        else if (FIM_ORACAO.test(t) || /^[—–]/.test(prox) || /[—–]$/.test(t)) penal[k] = 1.5;
        else if (CONJUNCOES.has(palavraNua(prox))) penal[k] = 3.5;
        else penal[k] = 14;
      }
      // Fim de frase dentro de uma cena custa caro: cada frase quer sua imagem.
      const fimDentro = new Float64Array(n + 1);
      for (let k = 0; k < n; k++) fimDentro[k + 1] = fimDentro[k] + (penal[k] === 0 && k < n - 1 ? 1 : 0);

      const custoTam = (len) => (len < alvo ? 0.5 * (alvo - len) ** 2 : (len - alvo) ** 2);
      const maxLen = Math.ceil(alvo * 2.6);
      const melhor = new Float64Array(n + 1).fill(Infinity);
      const anterior = new Int32Array(n + 1);
      melhor[0] = 0;
      for (let j = 1; j <= n; j++) {
        for (let len = 1; len <= Math.min(maxLen, j); len++) {
          const i = j - len;
          if (melhor[i] === Infinity) continue;
          const dentro = fimDentro[j - 1] - fimDentro[i];
          const c = melhor[i] + custoTam(len) + (j < n ? penal[j - 1] : 0) + 10 * dentro;
          if (c < melhor[j]) {
            melhor[j] = c;
            anterior[j] = i;
          }
        }
      }
      const cortes = [];
      for (let j = n; j > 0; j = anterior[j]) cortes.push([anterior[j], j]);
      cortes.reverse();
      for (const [i, j] of cortes) cenas.push(tokens.slice(i, j).join(' '));
    }
    return cenas;
  }

  /** Sílabas aproximadas de um texto em português. */
  function silabas(texto) {
    let total = 0;
    const palavras = String(texto).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    for (const p of palavras) {
      if (/^\d+$/.test(p)) {
        total += Math.round(0.6 + p.length * 2.4);
        continue;
      }
      const grupos = p.match(/[aeiouáéíóúâêôãõàüy]+/g);
      total += Math.max(1, grupos ? grupos.length : 1);
    }
    return total;
  }

  /** Peso de fala de uma cena (sílabas + pausas previstas), usado para estimar tempos. */
  function pesoFala(texto) {
    const t = String(texto);
    let p = silabas(t);
    const internosFrase = (t.slice(0, -1).match(/[.!?…](\s|$)/g) || []).length;
    const internosOracao = (t.slice(0, -1).match(/[,;:—–](\s|$)/g) || []).length;
    p += internosFrase * 2.5 + internosOracao * 1.2;
    const fim = classeFinal(t);
    p += fim === 2 ? 2.5 : fim === 1 ? 1.2 : 0;
    return Math.max(1, p);
  }

  // ---------------------------------------------------------------------
  // Áudio
  // ---------------------------------------------------------------------

  /** Energia em dB a cada 10 ms. `canal` é um Float32Array mono. */
  function analisarAudio(canal, taxa) {
    const salto = Math.max(1, Math.round(taxa * 0.01));
    const janela = salto * 2;
    const n = Math.max(1, Math.floor(Math.max(0, canal.length - janela) / salto) + 1);
    const db = new Float32Array(n);
    for (let f = 0; f < n; f++) {
      let s = 0;
      const o = f * salto;
      const fimJ = Math.min(canal.length, o + janela);
      for (let i = o; i < fimJ; i++) s += canal[i] * canal[i];
      db[f] = 10 * Math.log10(s / janela + 1e-12);
    }
    return { passo: salto / taxa, db, duracao: canal.length / taxa };
  }

  /**
   * Encontra as pausas da fala. Devolve o início e o fim da fala e a lista
   * de pausas internas {ini, fim, dur} em segundos.
   */
  function detectarPausas(analise, opcoes) {
    const minPausa = (opcoes && opcoes.minPausa) || 0.09;
    const { db, passo } = analise;
    const n = db.length;
    const ord = Float32Array.from(db).sort();
    const pct = (q) => ord[Math.min(n - 1, Math.max(0, Math.floor(q * (n - 1))))];
    const alto = pct(0.95);
    const piso = Math.max(pct(0.05), -100);
    let limiar = Math.max(piso + 0.3 * (alto - piso), alto - 35);
    limiar = Math.min(limiar, alto - 10);

    const silencio = new Uint8Array(n);
    for (let i = 0; i < n; i++) silencio[i] = db[i] < limiar ? 1 : 0;
    // Remove estalos de fala muito curtos (< 30 ms) no meio do silêncio.
    for (let i = 1; i < n - 1; i++) {
      if (!silencio[i] && silencio[i - 1]) {
        let j = i;
        while (j < n && !silencio[j]) j++;
        if (j < n && j - i <= 3) for (let k = i; k < j; k++) silencio[k] = 1;
        i = j;
      }
    }
    let a = 0;
    while (a < n && silencio[a]) a++;
    let b = n - 1;
    while (b >= 0 && silencio[b]) b--;
    if (a >= n) return { falaIni: 0, falaFim: analise.duracao, pausas: [], limiar };

    const pausas = [];
    for (let i = a; i <= b; i++) {
      if (!silencio[i]) continue;
      let j = i;
      while (j <= b && silencio[j]) j++;
      const ini = i * passo + passo;
      const fim = j * passo + passo;
      if (fim - ini >= minPausa) pausas.push({ ini, fim, dur: fim - ini });
      i = j;
    }
    return { falaIni: a * passo + passo * 0.5, falaFim: Math.min(analise.duracao, (b + 1) * passo + passo * 1.5), pausas, limiar };
  }

  /** Onde cortar dentro de uma pausa: pouco antes da próxima fala começar. */
  function pontoDeCorte(p) {
    return Math.max(p.ini + 0.5 * p.dur, p.fim - 0.12);
  }

  /**
   * Sincroniza as cenas com a narração.
   * Programação dinâmica: cada fronteira entre cenas cai numa pausa da fala
   * (ou fica livre e é interpolada), minimizando o desvio entre a duração
   * real e a esperada pelo texto e premiando pausas longas no fim das frases.
   */
  function alinhar(textos, deteccao, duracao) {
    const N = textos.length;
    if (!N) return { tempos: [], encaixadas: 0 };
    if (N === 1) return { tempos: [{ ini: 0, fim: duracao }], encaixadas: 0 };

    const pesos = textos.map(pesoFala);
    const finais = textos.map(classeFinal);
    const { falaIni, falaFim, pausas } = deteccao;
    const cum = [0];
    for (let i = 0; i < N; i++) cum.push(cum[i] + pesos[i]);
    const r = Math.max(0.5, falaFim - falaIni) / cum[N];
    const esperado = (k) => falaIni + r * cum[k];

    const cands = [[{ t: falaIni, forca: 1 }]];
    for (let k = 1; k < N; k++) {
      const e = esperado(k);
      const janela = Math.min(14, 2 + 0.1 * Math.min(e - falaIni, falaFim - e));
      const lista = [];
      for (const p of pausas) {
        const c = pontoDeCorte(p);
        if (c > e - janela && c < e + janela) lista.push({ t: c, forca: Math.min(1, p.dur / 0.45) });
      }
      cands.push(lista);
    }
    cands.push([{ t: falaFim, forca: 1 }]);

    const premio = (c, fin) => 2.5 * c.forca * (fin === 2 ? 1 : fin === 1 ? 0.6 : 0.25);
    const livre = (fin) => (fin === 2 ? 2.5 : fin === 1 ? 1.2 : 0.3);
    const MAX_PULO = 6;
    const dp = cands.map((l) => new Float64Array(l.length).fill(Infinity));
    const volta = cands.map((l) => new Array(l.length).fill(null));
    dp[0][0] = 0;

    for (let k = 1; k <= N; k++) {
      for (let j = 0; j < cands[k].length; j++) {
        const cj = cands[k][j];
        const ganho = k < N ? premio(cj, finais[k - 1]) : 0;
        let melhor = Infinity;
        let arg = null;
        for (let kp = Math.max(0, k - 1 - MAX_PULO); kp < k; kp++) {
          let multa = 0;
          for (let m = kp + 1; m < k; m++) multa += livre(finais[m - 1]);
          const esp = r * (cum[k] - cum[kp]);
          const sigma = 0.3 + 0.18 * esp;
          for (let jp = 0; jp < cands[kp].length; jp++) {
            const v = dp[kp][jp];
            if (v === Infinity) continue;
            const dur = cj.t - cands[kp][jp].t;
            if (dur < 0.25 * (k - kp)) continue;
            const c = v + ((dur - esp) / sigma) ** 2 + multa - ganho;
            if (c < melhor) {
              melhor = c;
              arg = [kp, jp];
            }
          }
        }
        dp[k][j] = melhor;
        volta[k][j] = arg;
      }
    }

    const fronteiras = new Array(N + 1).fill(null);
    let encaixadas = 0;
    if (dp[N][0] === Infinity) {
      for (let k = 0; k <= N; k++) fronteiras[k] = esperado(k);
    } else {
      let k = N;
      let j = 0;
      while (k !== null && k >= 0) {
        fronteiras[k] = cands[k][j].t;
        if (k > 0 && k < N) encaixadas++;
        const a = volta[k][j];
        if (!a) break;
        k = a[0];
        j = a[1];
      }
      // Fronteiras livres (corte no meio da frase): distribui o tempo de fala
      // efetiva (sem as pausas) entre as âncoras, proporcional às sílabas.
      const cumS = [0];
      textos.forEach((t, i) => cumS.push(cumS[i] + silabas(t)));
      const ativo = (tA, tB) => {
        let s = tB - tA;
        for (const p of pausas) {
          const a = Math.max(tA, p.ini);
          const b = Math.min(tB, p.fim);
          if (b > a) s -= b - a;
        }
        return Math.max(0, s);
      };
      const inverter = (tA, tB, alvo) => {
        let t = tA;
        let soma = 0;
        for (const p of pausas) {
          if (p.fim <= tA || p.ini >= tB) continue;
          const fimTrecho = Math.max(t, Math.min(p.ini, tB));
          if (soma + (fimTrecho - t) >= alvo) return t + (alvo - soma);
          soma += fimTrecho - t;
          t = Math.max(t, Math.min(p.fim, tB));
        }
        return Math.min(tB, t + (alvo - soma));
      };
      let ultima = 0;
      for (let k2 = 1; k2 <= N; k2++) {
        if (fronteiras[k2] === null) continue;
        const tA = fronteiras[ultima];
        const tB = fronteiras[k2];
        const fala = ativo(tA, tB);
        for (let m = ultima + 1; m < k2; m++) {
          const f = (cumS[m] - cumS[ultima]) / Math.max(1, cumS[k2] - cumS[ultima]);
          fronteiras[m] = inverter(tA, tB, f * fala);
        }
        ultima = k2;
      }
    }

    const tempos = [];
    for (let i = 0; i < N; i++) {
      tempos.push({ ini: i === 0 ? 0 : fronteiras[i], fim: i === N - 1 ? duracao : fronteiras[i + 1] });
    }
    return { tempos, encaixadas };
  }

  /** Sem narração: tempos estimados pelo texto. */
  function estimarTempos(textos, silabasPorSegundo) {
    const sps = silabasPorSegundo || 5.2;
    let t = 0;
    return textos.map((tx) => {
      const d = Math.max(1, pesoFala(tx) / sps);
      const r = { ini: t, fim: t + d };
      t += d;
      return r;
    });
  }

  // ---------------------------------------------------------------------
  // Câmera (efeito Ken Burns)
  // ---------------------------------------------------------------------

  function aleatorio(semente) {
    let s = (semente >>> 0) % 2147483647 || 1;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  }

  const TIPOS = [
    ['aproximar', 0.34], ['afastar', 0.2], ['esquerda', 0.15],
    ['direita', 0.15], ['subir', 0.08], ['descer', 0.08],
  ];

  /** Lista de movimentos, um por cena, igual na prévia e na exportação. */
  function planejarMovimentos(duracoes, intensidade, semente) {
    const A = intensidade == null ? 1 : intensidade;
    const rnd = aleatorio((semente || 7) * 7919 + duracoes.length);
    let anterior = '';
    return duracoes.map((d) => {
      if (A <= 0) return { z0: 1, z1: 1, x0: 0, x1: 0, y0: 0, y1: 0, tipo: 'parado' };
      let tipo = anterior;
      for (let tent = 0; tent < 6 && tipo === anterior; tent++) {
        let x = rnd();
        tipo = TIPOS[TIPOS.length - 1][0];
        for (const [nome, p] of TIPOS) {
          if ((x -= p) < 0) {
            tipo = nome;
            break;
          }
        }
      }
      anterior = tipo;
      const zoom = Math.min(0.13, 0.036 * d) * A;
      const fx = (rnd() - 0.5) * 0.8;
      const fy = (rnd() - 0.5) * 0.6;
      const pan = Math.min(0.9, 0.16 * d * A);
      switch (tipo) {
        case 'aproximar': return { tipo, z0: 1, z1: 1 + zoom, x0: fx, x1: fx, y0: fy, y1: fy };
        case 'afastar': return { tipo, z0: 1 + zoom, z1: 1, x0: fx, x1: fx, y0: fy, y1: fy };
        case 'esquerda': return { tipo, z0: 1 + 0.07 * A, z1: 1 + 0.07 * A, x0: pan, x1: -pan, y0: fy * 0.5, y1: fy * 0.5 };
        case 'direita': return { tipo, z0: 1 + 0.07 * A, z1: 1 + 0.07 * A, x0: -pan, x1: pan, y0: fy * 0.5, y1: fy * 0.5 };
        case 'subir': return { tipo, z0: 1 + 0.08 * A, z1: 1 + 0.08 * A, x0: fx * 0.5, x1: fx * 0.5, y0: pan, y1: -pan };
        default: return { tipo, z0: 1 + 0.08 * A, z1: 1 + 0.08 * A, x0: fx * 0.5, x1: fx * 0.5, y0: -pan, y1: pan };
      }
    });
  }

  /**
   * Retângulo da imagem (em pixels da imagem) visível no quadro, no
   * progresso p (0..1) do movimento. Enquadramento "preencher".
   */
  function janelaVisivel(mov, p, iw, ih, W, H) {
    const z = mov.z0 + (mov.z1 - mov.z0) * p;
    const x = mov.x0 + (mov.x1 - mov.x0) * p;
    const y = mov.y0 + (mov.y1 - mov.y0) * p;
    const base = Math.max(W / iw, H / ih);
    const esc = base * z;
    const sw = W / esc;
    const sh = H / esc;
    const folgaX = (iw - sw) / 2;
    const folgaY = (ih - sh) / 2;
    const cx = iw / 2 + x * folgaX;
    const cy = ih / 2 + y * folgaY;
    return { sx: cx - sw / 2, sy: cy - sh / 2, sw, sh, z };
  }

  // ---------------------------------------------------------------------
  // Utilidades
  // ---------------------------------------------------------------------

  function formatarTempo(seg, comDecimo) {
    const s = Math.max(0, seg || 0);
    if (comDecimo) {
      const d = Math.floor(s * 10 + 1e-6);
      const r = d % 600;
      return Math.floor(d / 600) + ':' + String(Math.floor(r / 10)).padStart(2, '0') + ',' + (r % 10);
    }
    const t = Math.floor(s + 1e-6);
    return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  }

  function tempoSRT(seg) {
    const ms = Math.round(Math.max(0, seg) * 1000);
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    const p2 = (v) => String(v).padStart(2, '0');
    return p2(h) + ':' + p2(m) + ':' + p2(s) + ',' + String(r).padStart(3, '0');
  }

  /** Legendas SRT: uma legenda por cena, quebrada em duas linhas se for longa. */
  function gerarSRT(cenas) {
    return cenas
      .map((c, i) => {
        let t = c.texto.trim();
        if (t.length > 42) {
          const meio = t.length / 2;
          let melhor = -1;
          for (let k = 0; k < t.length; k++) if (t[k] === ' ' && (melhor < 0 || Math.abs(k - meio) < Math.abs(melhor - meio))) melhor = k;
          if (melhor > 0) t = t.slice(0, melhor) + '\n' + t.slice(melhor + 1);
        }
        return (i + 1) + '\n' + tempoSRT(c.ini) + ' --> ' + tempoSRT(c.fim) + '\n' + t + '\n';
      })
      .join('\n');
  }

  /** Número da cena no nome do arquivo (cena_012.png, SCENE 12, img12.jpg…). */
  function numeroNoNome(nome) {
    const base = String(nome).replace(/\.[a-z0-9]+$/i, '');
    const m = base.match(/(?:cena|scene|img|imagem|image|quadro|frame)[\s_-]*0*(\d{1,4})/i);
    if (m) return parseInt(m[1], 10);
    const todos = base.match(/\d{1,4}(?!\d)/g);
    return todos && todos.length ? parseInt(todos[todos.length - 1], 10) : null;
  }

  /** Ordena imagens: pelo número no nome, se todas tiverem um número único; senão, pela ordem de download. */
  function ordenarArquivos(arquivos) {
    const lista = Array.from(arquivos);
    const nums = lista.map((f) => numeroNoNome(f.name));
    const unicos = new Set(nums);
    if (nums.every((n) => n !== null) && unicos.size === lista.length) {
      return { modo: 'número no nome', lista: lista.map((f, i) => [f, nums[i]]).sort((a, b) => a[1] - b[1]).map((x) => x[0]) };
    }
    const col = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
    return {
      modo: 'ordem de download',
      lista: lista.sort((a, b) => (a.lastModified - b.lastModified) || col.compare(a.name, b.name)),
    };
  }

  return {
    dividirCenas, silabas, pesoFala, classeFinal,
    analisarAudio, detectarPausas, pontoDeCorte, alinhar, estimarTempos,
    planejarMovimentos, janelaVisivel,
    formatarTempo, gerarSRT, numeroNoNome, ordenarArquivos,
  };
});
