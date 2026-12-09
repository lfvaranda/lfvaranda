import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../.github/scripts/lib.js');
const cfg = require('../.github/itsm.config.json');

// 01/03/2027 é segunda-feira. 12:00 UTC = 09:00 em Brasília.
const SEG_09H = '2027-03-01T12:00:00Z';

test('lerFormulario lê os campos e trata "_No response_" como vazio', () => {
  const corpo = '### Prioridade\n\nP2 — Alto\n\n### Contorno disponível\n\n_No response_\n\n### O que está acontecendo\n\nLinha 1\nLinha 2';
  assert.deepEqual(L.lerFormulario(corpo), {
    Prioridade: 'P2 — Alto',
    'Contorno disponível': '',
    'O que está acontecendo': 'Linha 1\nLinha 2',
  });
  assert.deepEqual(L.lerFormulario(''), {});
});

test('slug remove acentos e gera rótulos estáveis', () => {
  assert.equal(L.slug('Estações de trabalho'), 'estacoes-de-trabalho');
  assert.equal(L.slug('Aplicações publicadas (BIG-IP)'), 'aplicacoes-publicadas-big-ip');
  assert.equal(L.slug('Segurança (Sentinel e Defender)'), 'seguranca-sentinel-e-defender');
});

test('todos os serviços dos formulários têm rótulo pré-criado', async () => {
  const fs = await import('node:fs');
  const nomes = new Set(require('../.github/labels.json').map((r) => r.name));
  const yaml = fs.readFileSync(new URL('../.github/ISSUE_TEMPLATE/1-incidente.yml', import.meta.url), 'utf8');
  const bloco = yaml.split('label: Serviço afetado')[1].split('validations')[0];
  const servicos = [...bloco.matchAll(/^\s+- (.+)$/gm)].map((m) => m[1].trim());
  assert.ok(servicos.length >= 10);
  for (const s of servicos) assert.ok(nomes.has(`servico:${L.slug(s)}`), `falta rótulo para ${s}`);
});

test('prioridade, fila, tipo de GMUD e risco', () => {
  assert.equal(L.prioridadeDe('P1 — Crítico: serviço parado'), 'P1');
  assert.equal(L.prioridadeDe('sem prioridade'), null);
  assert.equal(L.filaDe('BIG-IP', cfg), 'big');
  assert.equal(L.filaDe('Infraestrutura N3', cfg), 'infraestrutura');
  assert.equal(L.tipoGmudDe('Padrão (pré-aprovada)'), 'padrao');
  assert.equal(L.tipoGmudDe('Emergencial'), 'emergencial');
  assert.deepEqual(L.avaliarRisco(['1 — a', '1 — b', '2 — c', '1 — d', '2 — e']), { total: 7, nivel: 'baixo' });
  assert.deepEqual(L.avaliarRisco(['2', '2', '2', '1', '1']), { total: 8, nivel: 'medio' });
  assert.deepEqual(L.avaliarRisco(['3', '3', '2', '2', '2']), { total: 12, nivel: 'alto' });
  assert.equal(L.avaliarRisco(['3', '', '2', '2', '2']), null);
});

test('extrairReferencias ignora âncoras e entidades HTML', () => {
  assert.deepEqual(L.extrairReferencias('Ver #12 e #7; link https://x/y#3 e &#65;'), [12, 7]);
  assert.deepEqual(L.extrairReferencias('#5 no início'), [5]);
});

test('lerComando encontra o comando no início de uma linha', () => {
  assert.deepEqual(L.lerComando('/aprovar'), { comando: 'aprovar', argumento: '' });
  assert.deepEqual(L.lerComando('Ok, revisado.\n/rejeitar sem plano de rollback'), {
    comando: 'rejeitar',
    argumento: 'sem plano de rollback',
  });
  assert.equal(L.lerComando('use o caminho a/b/c'), null);
});

test('relógio útil ignora noite, fim de semana e feriado', () => {
  // Sexta 17:00 → segunda 09:00 = 1 h (sexta) + 1 h (segunda).
  assert.equal(L.minutosNoRelogio('2027-02-26T20:00:00Z', SEG_09H, 'util', cfg), 120);
  assert.equal(L.minutosNoRelogio('2027-02-26T20:00:00Z', '2027-03-01T13:00:00Z', 'util', cfg), 180);
  // Corrido conta tudo: 64 h.
  assert.equal(L.minutosNoRelogio('2027-02-26T20:00:00Z', SEG_09H, 'corrido', cfg), 64 * 60);
  // 21/04/2027 (quarta) é feriado: 20/04 17:00 → 22/04 09:00 = 1 h + 1 h.
  assert.equal(L.minutosNoRelogio('2027-04-20T20:00:00Z', '2027-04-22T12:00:00Z', 'util', cfg), 120);
});

test('prazoFinal é o inverso do relógio útil', () => {
  // P2 aberto segunda 17:00 → 1 h na segunda + 7 h na terça → terça 15:00.
  const fim = L.prazoFinal('2027-03-01T20:00:00Z', 480, 'util', cfg);
  assert.equal(fim.toISOString(), '2027-03-02T18:00:00.000Z');
  assert.equal(L.minutosNoRelogio('2027-03-01T20:00:00Z', fim, 'util', cfg), 480);
  // Aberto no sábado: conta a partir de segunda 08:00.
  assert.equal(L.prazoFinal('2027-02-27T15:00:00Z', 120, 'util', cfg).toISOString(), '2027-03-01T13:00:00.000Z');
  assert.equal(L.prazoFinal(SEG_09H, 240, 'corrido', cfg).toISOString(), '2027-03-01T16:00:00.000Z');
});

test('datas locais no formato dd/mm/aaaa hh:mm', () => {
  const d = L.lerDataLocal('01/03/2027 09:00', cfg);
  assert.equal(d.getTime(), Date.parse(SEG_09H));
  assert.equal(L.formatarData(d, cfg), '01/03/2027 09:00');
  assert.equal(L.lerDataLocal('amanhã', cfg), null);
});

test('descrições de prazo', () => {
  assert.equal(L.descreverPrazo(240, 'corrido', cfg), '4 h');
  assert.equal(L.descreverPrazo(480, 'util', cfg), '8 h úteis');
  assert.equal(L.descreverPrazo(1200, 'util', cfg), '2 dias úteis');
  assert.equal(L.descreverPrazo(15, 'corrido', cfg), '15 min');
});

test('situacaoSla desconta pausas e classifica o estado', () => {
  const base = { prioridade: 'P2', abertura: SEG_09H, resposta: '2027-03-01T12:10:00Z' };
  const risco = L.situacaoSla({ ...base, referencia: '2027-03-01T18:00:00Z' }, cfg); // 6 h de 8 h
  assert.equal(risco.estado, 'em-risco');
  assert.equal(risco.respostaNoPrazo, true);
  const pausado = L.situacaoSla(
    { ...base, referencia: '2027-03-01T18:00:00Z', pausas: [['2027-03-01T13:00:00Z', '2027-03-01T17:00:00Z']] },
    cfg,
  );
  assert.equal(pausado.decorrido, 120);
  assert.equal(pausado.estado, 'no-prazo');
  assert.equal(L.situacaoSla({ ...base, referencia: '2027-03-01T20:30:00Z' }, cfg).estado, 'violado');
});

test('intervalosDoRotulo e primeiraResposta', () => {
  const eventos = [
    { event: 'labeled', label: { name: 'status:aguardando-usuario' }, created_at: '2027-03-01T13:00:00Z' },
    { event: 'unlabeled', label: { name: 'status:aguardando-usuario' }, created_at: '2027-03-01T14:00:00Z' },
    { event: 'labeled', label: { name: 'status:aguardando-usuario' }, created_at: '2027-03-01T15:00:00Z' },
    { event: 'assigned', created_at: '2027-03-01T12:20:00Z' },
  ];
  assert.deepEqual(L.intervalosDoRotulo(eventos, 'status:aguardando-usuario', 'fim'), [
    ['2027-03-01T13:00:00Z', '2027-03-01T14:00:00Z'],
    ['2027-03-01T15:00:00Z', 'fim'],
  ]);
  const comentarios = [
    { user: { login: 'autor', type: 'User' }, created_at: '2027-03-01T12:01:00Z' },
    { user: { login: 'bot', type: 'Bot' }, created_at: '2027-03-01T12:02:00Z' },
    { user: { login: 'analista', type: 'User' }, created_at: '2027-03-01T12:30:00Z' },
  ];
  assert.equal(L.primeiraResposta('autor', comentarios, eventos).toISOString(), '2027-03-01T12:20:00.000Z');
});

test('apurarAprovacoes conta votos distintos do grupo e bloqueia autoaprovação', () => {
  const c = (login, body) => ({ user: { login }, body });
  const opcoes = { elegiveis: ['Ana', 'bia', 'caio'], quantidade: 2, autor: 'caio' };
  const r1 = L.apurarAprovacoes([c('ana', '/aprovar'), c('ana', '/aprovar'), c('caio', '/aprovar'), c('zé', '/aprovar')], opcoes);
  assert.deepEqual(r1, { aprovadores: ['ana'], rejeicao: null, aprovada: false });
  const r2 = L.apurarAprovacoes([c('ana', '/aprovar'), c('bia', 'ok\n/aprovar')], opcoes);
  assert.equal(r2.aprovada, true);
  const r3 = L.apurarAprovacoes([c('ana', '/aprovar'), c('bia', '/rejeitar janela conflita com o fechamento')], opcoes);
  assert.equal(r3.aprovada, false);
  assert.equal(r3.rejeicao.motivo, 'janela conflita com o fechamento');
  assert.equal(L.apurarAprovacoes([c('bia', '/rejeitar')], opcoes).rejeicao, null);
});

test('regraDeAprovacao segue o tipo e o risco', () => {
  assert.equal(L.regraDeAprovacao('padrao', 'alto', cfg), null);
  assert.deepEqual(L.regraDeAprovacao('emergencial', 'baixo', cfg), cfg.aprovacoes.emergencial);
  assert.deepEqual(L.regraDeAprovacao('normal', 'medio', cfg), cfg.aprovacoes.medio);
  assert.deepEqual(L.regraDeAprovacao('normal', undefined, cfg), cfg.aprovacoes.alto);
});
