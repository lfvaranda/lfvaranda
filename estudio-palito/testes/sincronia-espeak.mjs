// Teste realista da sincronização: gera uma narração com espeak-ng (uma fala
// por cena, velocidades variadas, pausas naturais) e mede o erro dos cortes.
// Uso: node testes/sincronia-espeak.mjs [roteiro.txt]   (precisa do espeak-ng)
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const aqui = dirname(fileURLToPath(import.meta.url));
const P = require(join(aqui, '..', 'motor.js'));

const arquivo = process.argv[2] || join(aqui, 'roteiro-exemplo.txt');
const repetir = Number(process.env.REPETIR || 1);
const roteiro = Array(repetir).fill(readFileSync(arquivo, 'utf8')).join('\n\n');
const cenas = P.dividirCenas(roteiro, { segundos: Number(process.env.SEGUNDOS || 2.5) });
const ruido = Number(process.env.RUIDO || 0.0015);

let semente = Number(process.env.SEMENTE || 12345);
const rnd = () => (semente = (semente * 16807) % 2147483647) / 2147483647;

function lerWav(buf) {
  let o = 12, taxa = 22050, dados = null;
  while (o < buf.length - 8) {
    const id = buf.toString('ascii', o, o + 4);
    const tam = buf.readUInt32LE(o + 4);
    if (id === 'fmt ') taxa = buf.readUInt32LE(o + 12);
    if (id === 'data') { dados = buf.subarray(o + 8, o + 8 + tam); break; }
    o += 8 + tam + (tam % 2);
  }
  const n = Math.floor(dados.length / 2);
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = dados.readInt16LE(i * 2) / 32768;
  return { taxa, f };
}

function aparar(f) {
  let a = 0, b = f.length - 1;
  while (a < b && Math.abs(f[a]) < 0.004) a++;
  while (b > a && Math.abs(f[b]) < 0.004) b--;
  return f.subarray(a, b + 1);
}

const dir = mkdtempSync(join(tmpdir(), 'palito-'));
const pedacos = [];
let taxa = 22050;
cenas.forEach((t, i) => {
  const wav = join(dir, `c${i}.wav`);
  const vel = String(Math.round(150 + rnd() * 40));
  execFileSync('espeak-ng', ['-v', 'pt-br', '-s', vel, '-w', wav, t]);
  const w = lerWav(readFileSync(wav));
  taxa = w.taxa;
  pedacos.push(aparar(w.f));
});
rmSync(dir, { recursive: true, force: true });

// Monta a narração com pausas que dependem da pontuação, e um ruído de fundo leve.
const lacunas = cenas.map((t) => {
  const c = P.classeFinal(t);
  return c === 2 ? 0.3 + rnd() * 0.45 : c === 1 ? 0.1 + rnd() * 0.2 : rnd() * 0.04;
});
const inicio = 0.6, fimSilencio = 0.8;
let total = inicio + fimSilencio;
pedacos.forEach((p, i) => (total += p.length / taxa + (i < pedacos.length - 1 ? lacunas[i] : 0)));
const audio = new Float32Array(Math.ceil(total * taxa));
for (let i = 0; i < audio.length; i++) audio[i] = (rnd() - 0.5) * ruido;
const inicios = [];
let pos = Math.round(inicio * taxa);
pedacos.forEach((p, i) => {
  inicios.push(pos / taxa);
  audio.set(p, pos);
  pos += p.length + Math.round((i < pedacos.length - 1 ? lacunas[i] : 0) * taxa);
});

const analise = P.analisarAudio(audio, taxa);
const det = P.detectarPausas(analise);
const { tempos, encaixadas } = P.alinhar(cenas, det, analise.duracao);

const erros = [];
for (let k = 1; k < cenas.length; k++) erros.push(tempos[k].ini - inicios[k]);
const abs = erros.map(Math.abs);
const media = abs.reduce((a, b) => a + b, 0) / abs.length;
const ok = abs.filter((e) => e <= 0.3).length;
console.log(`cenas: ${cenas.length} · narração: ${analise.duracao.toFixed(1)} s · pausas detectadas: ${det.pausas.length}`);
console.log(`fronteiras encaixadas em pausas: ${encaixadas}/${cenas.length - 1}`);
console.log(`erro médio: ${(media * 1000).toFixed(0)} ms · dentro de ±300 ms: ${ok}/${abs.length} · pior: ${(Math.max(...abs) * 1000).toFixed(0)} ms`);
if (process.env.DETALHE) erros.forEach((e, i) => console.log(String(i + 2).padStart(3), (e * 1000).toFixed(0).padStart(6), 'ms', cenas[i + 1]));
process.exitCode = ok / abs.length >= 0.9 ? 0 : 1;
