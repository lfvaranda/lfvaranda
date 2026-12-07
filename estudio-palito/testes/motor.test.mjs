// Testes do motor (sem dependências): node --test testes/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../motor.js');
const roteiro = readFileSync(new URL('./roteiro-exemplo.txt', import.meta.url), 'utf8');
const junta = (s) => s.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();

test('as cenas cobrem o roteiro inteiro, na ordem', () => {
  for (const segundos of [2, 2.5, 3.5, 5]) {
    const cenas = P.dividirCenas(roteiro, { segundos });
    assert.equal(junta(cenas.join(' ')), junta(roteiro));
  }
});

test('corta no fim das frases e respeita | e parágrafos', () => {
  const cenas = P.dividirCenas('Primeira frase curta aqui. Segunda frase também curta.|Forçada.\n\nNovo parágrafo começa aqui.');
  assert.deepEqual(cenas, ['Primeira frase curta aqui.', 'Segunda frase também curta.', 'Forçada.', 'Novo parágrafo começa aqui.']);
});

test('frases longas são divididas em vírgulas ou conjunções', () => {
  const cenas = P.dividirCenas('Depois de vinte e quatro horas acordado, seus reflexos ficam lentos quanto os de alguém que bebeu demais.');
  assert.ok(cenas.length >= 2);
  assert.ok(cenas[0].endsWith(','));
});

test('pontuação final', () => {
  assert.equal(P.classeFinal('Fim.'), 2);
  assert.equal(P.classeFinal('Será?'), 2);
  assert.equal(P.classeFinal('Pausa,'), 1);
  assert.equal(P.classeFinal('sem nada'), 0);
});

test('número da cena no nome do arquivo', () => {
  assert.equal(P.numeroNoNome('cena_012.png'), 12);
  assert.equal(P.numeroNoNome('SET A SCENE 7.jpg'), 7);
  assert.equal(P.numeroNoNome('img-3 (1).webp'), 3);
  assert.equal(P.numeroNoNome('Gemini_Generated_Image_abc.png'), null);
});

test('ordena pelo número no nome quando todos têm um número único', () => {
  const f = (name, lastModified) => ({ name, lastModified });
  const r = P.ordenarArquivos([f('cena 10.png', 1), f('cena 2.png', 3), f('cena 1.png', 2)]);
  assert.equal(r.modo, 'número no nome');
  assert.deepEqual(r.lista.map((x) => x.name), ['cena 1.png', 'cena 2.png', 'cena 10.png']);
  const s = P.ordenarArquivos([f('b.png', 2), f('a.png', 1), f('c.png', 3)]);
  assert.equal(s.modo, 'ordem de download');
  assert.deepEqual(s.lista.map((x) => x.name), ['a.png', 'b.png', 'c.png']);
});

test('janela visível nunca sai da imagem', () => {
  const movs = P.planejarMovimentos([1, 2.5, 4, 8, 3, 2, 6, 1.5], 1.5, 3);
  for (const mov of movs) {
    for (const [iw, ih] of [[1920, 1080], [1024, 1024], [1344, 768], [800, 1200]]) {
      for (const p of [0, 0.25, 0.5, 1]) {
        const j = P.janelaVisivel(mov, p, iw, ih, 1920, 1080);
        assert.ok(j.sx >= -1e-6 && j.sy >= -1e-6, 'canto dentro');
        assert.ok(j.sx + j.sw <= iw + 1e-6 && j.sy + j.sh <= ih + 1e-6, 'borda dentro');
        assert.ok(Math.abs(j.sw / j.sh - 1920 / 1080) < 1e-6, 'proporção 16:9');
      }
    }
  }
});

test('movimentos são determinísticos e não repetem em seguida', () => {
  const a = P.planejarMovimentos([2, 3, 2, 3, 2, 3, 2, 3], 1, 5);
  const b = P.planejarMovimentos([2, 3, 2, 3, 2, 3, 2, 3], 1, 5);
  assert.deepEqual(a, b);
  for (let i = 1; i < a.length; i++) assert.notEqual(a[i].tipo, a[i - 1].tipo);
});

test('sincroniza com uma narração sintética (rajadas de ruído e pausas)', () => {
  const cenas = P.dividirCenas(roteiro, { segundos: 2.5 });
  const taxa = 16000;
  let s = 99;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const partes = [];
  const inicios = [];
  let t = 0.5;
  for (const tx of cenas) {
    inicios.push(t);
    const fala = (P.silabas(tx) / 5.4) * (0.8 + rnd() * 0.4);
    partes.push([t, t + fala]);
    const c = P.classeFinal(tx);
    t += fala + (c === 2 ? 0.35 + rnd() * 0.4 : c === 1 ? 0.12 + rnd() * 0.15 : 0.02);
  }
  const audio = new Float32Array(Math.ceil((t + 0.6) * taxa));
  for (const [a, b] of partes) {
    for (let i = Math.floor(a * taxa); i < b * taxa; i++) {
      // Fala com micro-pausas entre palavras a cada ~0,3 s.
      const local = i / taxa - a;
      const pausinha = local % 0.3 > 0.27;
      audio[i] = pausinha ? 0 : (rnd() - 0.5) * 0.6;
    }
  }
  const analise = P.analisarAudio(audio, taxa);
  const det = P.detectarPausas(analise);
  const { tempos } = P.alinhar(cenas, det, analise.duracao);
  assert.equal(tempos.length, cenas.length);
  assert.equal(tempos[0].ini, 0);
  assert.ok(Math.abs(tempos.at(-1).fim - analise.duracao) < 1e-9);
  let bons = 0;
  for (let k = 1; k < cenas.length; k++) {
    assert.ok(tempos[k].ini >= tempos[k - 1].ini, 'em ordem');
    if (Math.abs(tempos[k].ini - inicios[k]) <= 0.35) bons++;
  }
  assert.ok(bons / (cenas.length - 1) >= 0.9, `acertos: ${bons}/${cenas.length - 1}`);
});

test('legendas SRT', () => {
  const srt = P.gerarSRT([{ texto: 'Olá.', ini: 0, fim: 1.5 }, { texto: 'Uma frase bem mais comprida que precisa quebrar em duas linhas.', ini: 1.5, fim: 62.25 }]);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:01,500\nOlá\.\n/);
  assert.match(srt, /2\n00:00:01,500 --> 00:01:02,250\n.+\n.+\n/);
});
