// Teste de ponta a ponta no navegador: abre o estúdio, envia imagens e uma
// narração gerada com espeak-ng, confere a sincronia, gera o vídeo e verifica
// o arquivo com o ffprobe.
// Uso: node testes/ponta-a-ponta.cjs
// Precisa de: Playwright com Chromium, espeak-ng e ffmpeg/ffprobe.
// Variáveis: SAIDA=pasta para capturas e vídeo, RESOLUCAO=720|1080, IMAGENS=20,
// MEDIABUNNY=caminho de uma cópia local de mediabunny.min.mjs (sem acesso ao jsDelivr).
'use strict';
const { chromium, devices } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const raiz = path.join(__dirname, '..');
const P = require(path.join(raiz, 'motor.js'));
const saida = process.env.SAIDA || fs.mkdtempSync(path.join(os.tmpdir(), 'palito-e2e-'));
const resolucao = process.env.RESOLUCAO || '720';
const nImagens = Number(process.env.IMAGENS || 20);
const mediabunnyLocal = process.env.MEDIABUNNY || '';
fs.mkdirSync(saida, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'palito-arq-'));

// ---------------------------------------------------------------------------
// Arquivos de teste
// ---------------------------------------------------------------------------

function lerWav(buf) {
  let o = 12;
  let taxa = 22050;
  let dados = null;
  while (o < buf.length - 8) {
    const id = buf.toString('ascii', o, o + 4);
    const tam = buf.readUInt32LE(o + 4);
    if (id === 'fmt ') taxa = buf.readUInt32LE(o + 12);
    if (id === 'data') {
      dados = buf.subarray(o + 8, o + 8 + tam);
      break;
    }
    o += 8 + tam + (tam % 2);
  }
  const n = Math.floor(dados.length / 2);
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = dados.readInt16LE(i * 2) / 32768;
  return { taxa, f };
}

function escreverWav(arquivo, f, taxa) {
  const buf = Buffer.alloc(44 + f.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + f.length * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(taxa, 24);
  buf.writeUInt32LE(taxa * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(f.length * 2, 40);
  for (let i = 0; i < f.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(arquivo, buf);
}

function aparar(f) {
  let a = 0;
  let b = f.length - 1;
  while (a < b && Math.abs(f[a]) < 0.004) a++;
  while (b > a && Math.abs(f[b]) < 0.004) b--;
  return f.subarray(a, b + 1);
}

/** Uma fala por cena, com pausas que dependem da pontuação. Devolve o início real de cada cena. */
function gerarNarracao(cenas, arquivo) {
  let semente = 777;
  const rnd = () => (semente = (semente * 16807) % 2147483647) / 2147483647;
  const pedacos = [];
  let taxa = 22050;
  cenas.forEach((t, i) => {
    const wav = path.join(tmp, `fala${i}.wav`);
    execFileSync('espeak-ng', ['-v', 'pt-br', '-s', String(Math.round(150 + rnd() * 35)), '-w', wav, t]);
    const w = lerWav(fs.readFileSync(wav));
    taxa = w.taxa;
    pedacos.push(aparar(w.f));
  });
  const lacunas = cenas.map((t) => {
    const c = P.classeFinal(t);
    return c === 2 ? 0.3 + rnd() * 0.4 : c === 1 ? 0.12 + rnd() * 0.18 : rnd() * 0.04;
  });
  const inicio = 0.5;
  let total = inicio + 0.7;
  pedacos.forEach((p, i) => (total += p.length / taxa + (i < pedacos.length - 1 ? lacunas[i] : 0)));
  const audio = new Float32Array(Math.ceil(total * taxa));
  for (let i = 0; i < audio.length; i++) audio[i] = (rnd() - 0.5) * 0.002;
  const inicios = [];
  let pos = Math.round(inicio * taxa);
  pedacos.forEach((p, i) => {
    inicios.push(pos / taxa);
    audio.set(p, pos);
    pos += p.length + Math.round((i < pedacos.length - 1 ? lacunas[i] : 0) * taxa);
  });
  escreverWav(arquivo, audio, taxa);
  return { inicios, duracao: audio.length / taxa };
}

function gerarImagens(n) {
  const tamanhos = ['1344x768', '1024x1024', '1920x1080', '1280x720'];
  const arquivos = [];
  for (let i = 0; i < n; i++) {
    const nome = path.join(tmp, `cena-${String(i + 1).padStart(2, '0')}.png`);
    const fonte = i % 3 === 2 ? `mandelbrot=size=${tamanhos[i % 4]}` : `testsrc2=size=${tamanhos[i % 4]}`;
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', fonte, '-frames:v', '1', '-vf', `hue=h=${(i * 47) % 360}`, nome]);
    // Datas embaralhadas: a ordem tem de vir do número no nome.
    const quando = new Date(Date.now() - ((i * 7919) % n) * 60000);
    fs.utimesSync(nome, quando, quando);
    arquivos.push(nome);
  }
  return arquivos;
}

// ---------------------------------------------------------------------------
// Servidor: entrega index.html dentro do mesmo esqueleto que o Artifact usa
// ---------------------------------------------------------------------------

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.wav': 'audio/wav' };
function servidor() {
  return new Promise((ok) => {
    const s = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      const rel = url === '/' ? '/index.html' : url;
      const arquivo = path.join(raiz, path.normalize(rel).replace(/^([/\\])+/, ''));
      if (!arquivo.startsWith(raiz) || !fs.existsSync(arquivo) || fs.statSync(arquivo).isDirectory()) {
        res.writeHead(404);
        res.end();
        return;
      }
      let corpo = fs.readFileSync(arquivo);
      if (rel === '/index.html') {
        corpo = '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>*,*::before,*::after{box-sizing:border-box}body{margin:0}</style></head><body>' + corpo + '</body></html>';
      }
      res.writeHead(200, { 'content-type': TIPOS[path.extname(arquivo)] || 'application/octet-stream' });
      res.end(corpo);
    });
    s.listen(0, '127.0.0.1', () => ok(s));
  });
}

// ---------------------------------------------------------------------------

const lerTempo = (txt) => {
  const m = /(\d+):(\d\d),(\d)/.exec(txt);
  return m ? Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 10 : NaN;
};

(async () => {
  const roteiro = fs.readFileSync(path.join(__dirname, 'roteiro-exemplo.txt'), 'utf8');
  const cenas = P.dividirCenas(roteiro, { segundos: 2.5 });
  console.log(`roteiro: ${cenas.length} cenas`);
  const wav = path.join(tmp, 'narracao.wav');
  const verdade = gerarNarracao(cenas, wav);
  console.log(`narração: ${verdade.duracao.toFixed(1)} s`);
  const imagens = gerarImagens(nImagens);

  const srv = await servidor();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const nav = await chromium.launch();
  const novoContexto = async (opcoes) => {
    const c = await nav.newContext(opcoes);
    if (mediabunnyLocal) {
      await c.route('https://cdn.jsdelivr.net/npm/mediabunny@*/**', (r) => r.fulfill({
        path: mediabunnyLocal,
        contentType: 'text/javascript',
        headers: { 'access-control-allow-origin': '*' },
      }));
    }
    return c;
  };
  const erros = [];
  const vigiar = (pg) => {
    pg.on('pageerror', (e) => erros.push('pageerror: ' + e.message));
    pg.on('console', (m) => {
      if (m.type() === 'error' && !/fonts\.g(oogleapis|static)\.com|ERR_|Failed to load resource/.test(m.text())) erros.push('console: ' + m.text());
    });
  };

  try {
    // ---- Computador -------------------------------------------------------
    const ctx = await novoContexto({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    const pg = await ctx.newPage();
    vigiar(pg);
    await pg.goto(base);
    await pg.waitForSelector('#listaCenas li', { state: 'attached' });
    assert.equal(await pg.title(), 'Estúdio Palito');
    assert.equal(await pg.locator('#listaCenas li').count(), cenas.length, 'mesmo número de cenas do motor');
    const resumo = await pg.locator('#resumo').innerText();
    assert.match(resumo, new RegExp(`${cenas.length} cenas`));
    await pg.waitForTimeout(300);
    await pg.screenshot({ path: path.join(saida, '01-inicio.png') });

    // Reprodução sem narração
    await pg.click('#btPlay');
    await pg.waitForTimeout(1200);
    await pg.click('#btPlay');
    const relogio = await pg.locator('#relogio').innerText();
    assert.ok(!relogio.startsWith('0:00 /'), 'o relógio andou: ' + relogio);
    await pg.click('#btProxima');
    await pg.click('#btProxima');
    assert.match(await pg.locator('#falaNum').innerText(), /Cena \d+/);

    // Imagens
    await pg.click('#t-cenas');
    await pg.setInputFiles('#arqImagens', imagens);
    await pg.waitForFunction(() => /imagens colocadas/.test(document.querySelector('#stImagens').textContent), null, { timeout: 30000 });
    const stImg = await pg.locator('#stImagens').innerText();
    console.log('imagens:', stImg);
    assert.match(stImg, new RegExp(`${nImagens} imagens colocadas a partir da cena 1, pelo número no nome`));
    // A ordem segue o número do nome (as datas dos arquivos estão embaralhadas).
    const arquivos = () => pg.evaluate(() => Array.from(document.querySelectorAll('#listaCenas .mini')).map((b) => b.dataset.arquivo || ''));
    const esperado = cenas.map((_, i) => (i < nImagens ? `cena-${String(i + 1).padStart(2, '0')}.png` : ''));
    assert.deepEqual(await arquivos(), esperado, 'cada imagem na cena do seu número');
    // Trocar a imagem de lugar e voltar; o foco fica no botão usado
    await pg.locator('#listaCenas li').nth(1).locator('[data-acao="descer"]').click();
    const trocadas = await arquivos();
    assert.deepEqual([trocadas[1], trocadas[2]], ['cena-03.png', 'cena-02.png']);
    await pg.locator('#listaCenas li').nth(2).locator('[data-acao="subir"]').click();
    assert.deepEqual(await arquivos(), esperado, 'descer e subir voltam ao mesmo lugar');
    assert.equal(await pg.evaluate(() => document.activeElement && document.activeElement.dataset.acao), 'subir');
    assert.ok(await pg.locator('#listaCenas li').first().locator('[data-acao="subir"]').isDisabled());
    await pg.screenshot({ path: path.join(saida, '02-imagens.png') });

    // Narração
    await pg.click('#t-narracao');
    await pg.setInputFiles('#arqAudio', wav);
    await pg.waitForFunction(() => /cortes caíram/.test(document.querySelector('#stAudio').textContent), null, { timeout: 30000 });
    console.log('narração:', await pg.locator('#stAudio').innerText());
    const tempos = await pg.evaluate(() => Array.from(document.querySelectorAll('[data-tempo]')).map((e) => e.textContent));
    const erro = [];
    for (let k = 1; k < cenas.length; k++) erro.push(Math.abs(lerTempo(tempos[k]) - verdade.inicios[k]));
    const dentro = erro.filter((e) => e <= 0.4).length;
    const medio = erro.reduce((a, b) => a + b, 0) / erro.length;
    console.log(`sincronia na página: ${dentro}/${erro.length} cortes a até 0,4 s · erro médio ${(medio * 1000).toFixed(0)} ms`);
    assert.ok(dentro / erro.length >= 0.88, 'sincronia boa o bastante');
    assert.match(await pg.locator('#resumo').innerText(), /com narração/);
    await pg.screenshot({ path: path.join(saida, '03-narracao.png') });

    // Ajuste fino e zoom da linha do tempo não quebram nada
    await pg.locator('#atraso').fill('0.2');
    await pg.click('#btMaisZoom');
    await pg.click('#btMaisZoom');
    await pg.evaluate(() => (document.querySelector('#ltRolagem').scrollLeft = 300));
    await pg.screenshot({ path: path.join(saida, '04-zoom.png') });
    await pg.click('#btMenosZoom');
    await pg.click('#btMenosZoom');
    await pg.click('#btRessincronizar');

    // Vídeo
    await pg.click('#t-video');
    await pg.selectOption('#resolucao', resolucao);
    await pg.waitForFunction(() => /Formato:|não consegue/.test(document.querySelector('#itemFormato')?.textContent || ''));
    console.log('checklist:', (await pg.locator('#checklist').innerText()).replace(/\n/g, ' | '));
    const t0 = Date.now();
    await pg.click('#btGerar');
    await pg.waitForSelector('#saida:not([hidden])', { timeout: 15 * 60000 });
    const st = await pg.locator('#stVideo').innerText();
    console.log(`${st} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    assert.match(st, /^Pronto/);
    await pg.screenshot({ path: path.join(saida, '05-video.png') });
    const [baixado] = await Promise.all([pg.waitForEvent('download'), pg.click('#btSalvar')]);
    const arquivo = path.join(saida, baixado.suggestedFilename());
    await baixado.saveAs(arquivo);

    const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', arquivo]).toString());
    const v = info.streams.find((s) => s.codec_type === 'video');
    const a = info.streams.find((s) => s.codec_type === 'audio');
    const dur = Number(info.format.duration);
    console.log(`arquivo: ${path.basename(arquivo)} · ${info.format.format_name} · ${v.codec_name} ${v.width}x${v.height} ${v.avg_frame_rate || v.r_frame_rate} · ${a ? a.codec_name + ' ' + a.sample_rate + ' Hz' : 'sem áudio'} · ${dur.toFixed(2)} s · ${(Number(info.format.size) / 1048576).toFixed(1)} MB`);
    assert.equal(v.height, Number(resolucao));
    assert.ok(a, 'tem áudio');
    assert.ok(Math.abs(dur - verdade.duracao) < 0.25, `duração ${dur} ≈ ${verdade.duracao}`);
    // Decodifica o arquivo inteiro: falha se houver quadros corrompidos.
    execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', arquivo, '-f', 'null', '-']);
    // Folha de contato com um quadro a cada ~6 s
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', arquivo, '-vf', 'fps=1/6,scale=480:-1,tile=4x3', '-frames:v', '1', path.join(saida, '06-quadros.png')]);
    // Quadros consecutivos mudam (movimento de câmera)
    const q = (t) => execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', arquivo, '-frames:v', '1', '-vf', 'scale=160:90', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
    const q1 = q(1.0);
    const q2 = q(1.6);
    let dif = 0;
    for (let i = 0; i < q1.length; i++) dif += Math.abs(q1[i] - q2[i]);
    console.log(`diferença média entre 1,0 s e 1,6 s: ${(dif / q1.length).toFixed(2)}`);
    assert.ok(dif / q1.length > 0.3, 'a câmera se move');
    await ctx.close();

    // ---- Celular ----------------------------------------------------------
    const cel = await novoContexto({ ...devices['iPhone 13'] });
    const pc = await cel.newPage();
    vigiar(pc);
    await pc.goto(base);
    await pc.waitForSelector('#listaCenas li', { state: 'attached' });
    await pc.waitForTimeout(300);
    const larguras = await pc.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert.ok(larguras[0] <= larguras[1], 'sem rolagem horizontal no celular: ' + larguras);
    const play = await pc.locator('#btPlay').boundingBox();
    const zoom = await pc.locator('#btMaisZoom').boundingBox();
    assert.ok(zoom.y < play.y + play.height, 'controles numa linha só no celular');
    await pc.screenshot({ path: path.join(saida, '07-celular.png'), fullPage: true });
    for (const aba of ['cenas', 'video']) {
      await pc.click('#t-' + aba);
      await pc.locator('.abas').evaluate((el) => el.scrollIntoView());
      await pc.waitForTimeout(250);
      await pc.screenshot({ path: path.join(saida, `07-celular-${aba}.png`) });
    }
    await cel.close();

    // ---- Tema escuro ------------------------------------------------------
    const esc = await novoContexto({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
    const pe = await esc.newPage();
    vigiar(pe);
    await pe.goto(base);
    await pe.waitForSelector('#listaCenas li', { state: 'attached' });
    await pe.click('#t-cenas');
    await pe.waitForTimeout(400);
    await pe.screenshot({ path: path.join(saida, '08-escuro.png') });
    await esc.close();

    // ---- Com Claude (simulado) ---------------------------------------------
    const cc = await novoContexto({ viewport: { width: 1440, height: 1000 } });
    await cc.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.replace(/\/$/, '') });
    await cc.addInitScript(() => {
      const ROTEIRO = 'E se a Lua sumisse amanhã? Na primeira noite, o céu fica estranhamente escuro.\n\nAs marés quase param, e os oceanos ficam calmos. Animais que caçam pelo luar se perdem. Mas o pior ainda viria: sem a Lua, o eixo da Terra começaria a balançar.';
      const registro = { chamadas: [], salvos: [] };
      window.__registro = registro;
      const esperar = (ms, signal) => new Promise((ok, falha) => {
        const t = setTimeout(ok, ms);
        if (signal) signal.addEventListener('abort', () => {
          clearTimeout(t);
          falha({ code: 'cancelled', message: 'cancelled' });
        });
      });
      async function sample(input, opts = {}) {
        registro.chamadas.push({ tipo: 'texto', input, tier: opts.modelTier });
        let texto = '';
        for (const pedaco of ROTEIRO.match(/[^]{1,40}/g)) {
          await esperar(15, opts.signal);
          texto += pedaco;
          if (opts.onText) opts.onText({ text: texto, delta: pedaco });
        }
        return { text: texto, truncated: false };
      }
      sample.json = async (input, opts = {}) => {
        registro.chamadas.push({ tipo: 'json', input, tier: opts.modelTier });
        await esperar(20, opts.signal);
        if (/12 temas/.test(input)) return Array.from({ length: 12 }, (_, i) => `E se o tema ${i + 1} acontecesse?`);
        const linhas = input.split('Cenas:\n')[1].split('\n').filter((l) => /^\d+\. /.test(l));
        return linhas.map((l) => `Stick figure scene ${l.split('.')[0]}: a person looking at the sky.`);
      };
      const downloads = {
        save: async ({ filename, data }) => {
          registro.salvos.push({ filename, size: data.size, blob: data instanceof Blob });
          return { status: 'saved' };
        },
      };
      Object.defineProperty(window, 'claude', { value: { use: async (n) => (n === 'sample' ? sample : n === 'downloads' ? downloads : null) } });
    });
    const pk = await cc.newPage();
    vigiar(pk);
    await pk.goto(base);
    await pk.waitForFunction(() => document.body.classList.contains('com-claude'));
    assert.ok(await pk.locator('#btEscrever').isVisible());
    assert.ok(!(await pk.locator('[data-copiar="roteiro"]').isVisible()), 'com Claude, os pedidos para copiar somem');
    await pk.click('#btTemas');
    await pk.waitForSelector('#temas button');
    assert.equal(await pk.locator('#temas button').count(), 12);
    await pk.locator('#temas button').nth(2).click();
    assert.equal(await pk.inputValue('#tema'), 'E se o tema 3 acontecesse?');
    await pk.selectOption('#duracao', '1');
    await pk.click('#btEscrever');
    await pk.waitForFunction(() => /Pronto:/.test(document.querySelector('#stRoteiro').textContent));
    console.log('com Claude:', await pk.locator('#stRoteiro').innerText());
    assert.match(await pk.inputValue('#roteiro'), /^E se a Lua sumisse amanhã\?/);
    const nIA = await pk.locator('#listaCenas li').count();
    const reg = await pk.evaluate(() => window.__registro);
    assert.match(reg.chamadas.find((c) => c.tipo === 'texto').input, /cerca de 150 palavras/);
    assert.equal(reg.chamadas.find((c) => c.tipo === 'json').tier, 'quick');
    await pk.click('#t-cenas');
    await pk.click('#btPrompts');
    await pk.waitForFunction(() => /prompts prontos/.test(document.querySelector('#stPrompts').textContent));
    const prompts = await pk.evaluate(() => Array.from(document.querySelectorAll('[data-prompt]')).map((t) => t.value));
    assert.equal(prompts.length, nIA);
    prompts.forEach((p, i) => assert.equal(p, `Stick figure scene ${i + 1}: a person looking at the sky.`));
    await pk.click('#conjuntos .bt');
    const copiado = await pk.evaluate(() => navigator.clipboard.readText());
    assert.match(copiado, /^1\. Simple hand-drawn stick figure/);
    assert.equal(copiado.split('\n').length, nIA);
    await pk.screenshot({ path: path.join(saida, '09-claude.png') });
    await pk.click('#t-video');
    await pk.selectOption('#resolucao', '720');
    await pk.click('#btGerar');
    await pk.waitForSelector('#saida:not([hidden])', { timeout: 5 * 60000 });
    await pk.click('#btSalvar');
    await pk.waitForFunction(() => window.__registro.salvos.length === 1);
    const salvo = (await pk.evaluate(() => window.__registro.salvos))[0];
    console.log('salvo pelo Claude:', salvo.filename, (salvo.size / 1024).toFixed(0), 'KB');
    assert.match(salvo.filename, /^palito-e-se-o-tema-3-acontecesse\.(mp4|webm)$/);
    assert.ok(salvo.blob && salvo.size > 10000);
    await cc.close();

    assert.deepEqual(erros, [], 'sem erros no console');
    console.log(`\nTudo certo. Capturas e vídeo em ${saida}`);
  } catch (e) {
    console.error('\nFALHOU:', e.message);
    if (erros.length) console.error('Erros da página:\n' + erros.join('\n'));
    process.exitCode = 1;
  } finally {
    await nav.close();
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
