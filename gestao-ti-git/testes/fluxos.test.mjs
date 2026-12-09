// Testes de ponta a ponta das regras de chamados, usando a API do GitHub em memória.
// Datas de referência: 01/03/2027 é uma segunda-feira; 09:00 em Brasília = 12:00Z.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { criarFake, rotulosDe, comentariosDe, ultimoComentario, corpoDeFormulario } from './fake-github.mjs';

const require = createRequire(import.meta.url);
const cfg = require('../.github/itsm.config.json');
const L = require('../.github/scripts/lib.js');
const { triagem, comandos, aoFechar, aoReabrir, MARCA_REINICIO } = require('../.github/scripts/chamados.js');
const { executar } = require('../.github/scripts/varredura.js');
const { gerar } = require('../.github/scripts/relatorio.js');
const { verificar } = require('../.github/scripts/gmud-pr.js');

const SEG_09H = '2027-03-01T12:00:00Z';
const usuario = (login) => ({ login, type: 'User' });

const PRIORIDADES = {
  P1: 'P1 — Crítico: serviço crítico parado para muitos usuários, sem contorno',
  P2: 'P2 — Alto: serviço degradado ou parado para um setor',
  P3: 'P3 — Médio: um usuário afetado, com contorno possível',
  P4: 'P4 — Baixo: dúvida ou ajuste sem impacto no trabalho',
};

function corpoIncidente(o = {}) {
  return corpoDeFormulario({
    Prioridade: PRIORIDADES[o.prioridade || 'P3'],
    Fila: o.fila || 'Service Desk N1',
    'Serviço afetado': o.servico || 'ERP',
    Origem: o.origem || 'Portal',
    'Nº do incidente no Sentinel': o.sentinel || '',
    'Usuários afetados': '',
    'Início do impacto': '',
    'O que está acontecendo': o.descricao || 'Erro ao acessar o sistema',
    'Contorno disponível': '',
    'Chamado pai': o.pai || '',
    Evidências: '',
  });
}

function corpoGmud(o = {}) {
  const notas = o.notas || [2, 2, 2, 1, 1]; // 8 pontos = risco médio
  const campos = {
    'Tipo de mudança': o.tipo || 'Normal',
    Fila: o.fila || 'Firewall',
    'Chamado de origem': o.origem || '',
    'Serviços afetados': o.servicos || 'VPN, Internet e links',
    'Usuários afetados durante a janela': '',
    'Início da janela': o.inicio || '15/03/2027 22:00',
    'Fim da janela': o.fim || '15/03/2027 23:30',
    'O que será alterado': o.descricao || 'Nova regra de saída no firewall de borda',
    'Motivo e benefício': 'Liberar integração com parceiro',
    'Risco de não fazer': 'Integração parada',
  };
  L.CAMPOS_RISCO.forEach((c, k) => {
    campos[c] = `${notas[k]} — nível ${notas[k]}`;
  });
  Object.assign(campos, {
    'Plano de implantação': '1. Aplicar a regra',
    Validação: 'Teste de conexão',
    'Plano de rollback': 'Remover a regra',
    Comunicação: 'E-mail aos usuários',
    Confirmações: o.confirmacoes ?? '- [X] Backup\n- [X] Comunicação\n- [X] Service Desk',
  });
  return corpoDeFormulario(campos);
}

async function abrirIncidente(gh, o = {}) {
  const issue = gh.novaIssue({
    titulo: `[INC] ${o.titulo || 'Falha no serviço'}`,
    corpo: corpoIncidente(o),
    rotulos: ['tipo:incidente', 'status:triagem'],
    autor: o.autor || 'usuario-final',
  });
  await triagem({ api: gh.api, cfg, issue, acao: 'opened', agora: gh.agora() });
  return issue;
}

async function abrirGmud(gh, o = {}) {
  const issue = gh.novaIssue({
    titulo: `[GMUD] ${o.titulo || 'Regra de firewall'}`,
    corpo: corpoGmud(o),
    rotulos: ['tipo:gmud'],
    autor: o.autor || 'usuario-infra',
  });
  await triagem({ api: gh.api, cfg, issue, acao: 'opened', agora: gh.agora() });
  return issue;
}

async function abrirProblema(gh, o = {}) {
  const issue = gh.novaIssue({
    titulo: `[PRB] ${o.titulo || 'Lentidão recorrente'}`,
    corpo: corpoDeFormulario({
      'Origem do problema': o.origem || 'Análise de tendência',
      'Prioridade do problema': o.prioridade || 'Média',
      Fila: 'Infraestrutura N3',
      'Serviço afetado': o.servico || 'Servidores',
      'Incidentes vinculados': '',
      'Sintomas observados': 'Lentidão',
      'Causa raiz confirmada': o.causa || '',
    }),
    rotulos: ['tipo:problema'],
    autor: 'usuario-infra',
  });
  await triagem({ api: gh.api, cfg, issue, acao: 'opened', agora: gh.agora() });
  return issue;
}

async function comando(gh, issue, login, texto, associacao = 'MEMBER') {
  const c = gh.comentarComo(issue.number, usuario(login), texto, associacao);
  await comandos({ api: gh.api, cfg, issue, comentario: c });
  return c;
}

async function fechar(gh, issue, motivo = 'completed') {
  gh.fecharComoHumano(issue.number, motivo);
  await aoFechar({ api: gh.api, cfg, issue });
}

// ---------- Incidentes ----------

test('incidente P1: rótulos da triagem, prazos de 4 h e aviso à coordenação', async () => {
  const gh = criarFake(SEG_09H);
  const inc = await abrirIncidente(gh, { prioridade: 'P1', fila: 'BIG-IP', servico: 'Aplicações publicadas (BIG-IP)', origem: 'Monitoramento' });

  assert.deepEqual(rotulosDe(inc), [
    'fila:big',
    'origem:monitoramento',
    'prioridade:P1',
    'servico:aplicacoes-publicadas-big-ip',
    'status:triagem',
    'tipo:incidente',
  ]);
  const msg = ultimoComentario(inc);
  assert.match(msg, /incidente P1/);
  assert.match(msg, /\| 1ª resposta \| 15 min \| 01\/03\/2027 09:15 \|/);
  assert.match(msg, /\| Solução ou contorno \| 4 h \| 01\/03\/2027 13:00 \|/);
  assert.match(msg, /@usuario-coordenador/);
});

test('incidente do Sentinel sem número e chamado de GCV recebem avisos na triagem', async () => {
  const gh = criarFake(SEG_09H);
  const soc = await abrirIncidente(gh, { fila: 'SOC', origem: 'Sentinel', servico: 'Segurança (Sentinel e Defender)' });
  assert.match(ultimoComentario(soc), /nº do incidente no Sentinel/);

  const gcv = await abrirIncidente(gh, { fila: 'GCV', origem: 'Defender', servico: 'Estações de trabalho' });
  assert.match(ultimoComentario(gcv), /fila GCV exige GMUD vinculada/);
});

test('/assumir atribui e marca em atendimento; comando de quem não tem acesso é recusado', async () => {
  const gh = criarFake(SEG_09H);
  const inc = await abrirIncidente(gh);

  await comando(gh, inc, 'curioso', '/assumir', 'NONE');
  assert.match(ultimoComentario(inc), /@curioso os comandos são aceitos só de membros da organização e colaboradores/);
  assert.deepEqual(inc.assignees, []);

  await comando(gh, inc, 'analista-n1', '/assumir', 'COLLABORATOR');
  assert.deepEqual(inc.assignees.map((a) => a.login), ['analista-n1']);
  assert.ok(rotulosDe(inc).includes('status:em-atendimento'));
  assert.ok(!rotulosDe(inc).includes('status:triagem'));

  // Comentários de bots e textos que não são comandos são ignorados.
  const antes = inc._comentarios.length;
  await comandos({ api: gh.api, cfg, issue: inc, comentario: { body: '/assumir', user: { login: 'outro[bot]', type: 'Bot' }, author_association: 'NONE' } });
  await comando(gh, inc, 'analista-n1', 'Verificando o /assumir no log');
  assert.equal(inc._comentarios.length, antes + 1);
});

test('mudança de prioridade por comando e por edição do formulário recalcula os prazos', async () => {
  const gh = criarFake(SEG_09H);
  const inc = await abrirIncidente(gh, { prioridade: 'P3' });

  await comando(gh, inc, 'analista-n1', '/prioridade P1');
  assert.ok(rotulosDe(inc).includes('prioridade:P1'));
  assert.ok(!rotulosDe(inc).includes('prioridade:P3'));
  const textos = comentariosDe(inc);
  assert.match(textos.at(-2), /Prioridade alterada de P3 para P1/);
  assert.match(textos.at(-1), /@usuario-coordenador incidente elevado para P1/);

  gh.editarCorpo(inc.number, corpoIncidente({ prioridade: 'P2' }));
  await triagem({ api: gh.api, cfg, issue: inc, acao: 'edited', mudancas: { body: { from: '' } }, agora: gh.agora() });
  assert.deepEqual(rotulosDe(inc).filter((r) => r.startsWith('prioridade:')), ['prioridade:P2']);
  assert.match(ultimoComentario(inc), /Prioridade alterada de P1 para P2/);

  await comando(gh, inc, 'analista-n1', '/prioridade urgente');
  assert.match(ultimoComentario(inc), /Use `\/prioridade P1`/);
});

test('varredura de SLA: P2 entra em risco, viola e a pausa por usuário é descontada', async () => {
  const gh = criarFake(SEG_09H);
  const inc = await abrirIncidente(gh, { prioridade: 'P2', titulo: 'ERP lento no financeiro' });

  // 15:10 → 370 de 480 min úteis (77%).
  gh.definirAgora('2027-03-01T18:10:00Z');
  let r = await executar({ api: gh.api, cfg, agora: gh.agora(), diaria: false });
  assert.deepEqual(r.sla, { verificados: 1, emRisco: 1, violados: 0, avisos: 1 });
  assert.ok(rotulosDe(inc).includes('sla:em-risco'));
  assert.match(ultimoComentario(inc), /SLA em risco \(P2\)/);
  assert.match(ultimoComentario(inc), /@usuario-coordenador/); // sem responsável, avisa a coordenação

  // Nova varredura sem mudança de estado não repete o aviso.
  const qtd = inc._comentarios.length;
  r = await executar({ api: gh.api, cfg, agora: new Date('2027-03-01T18:40:00Z'), diaria: false });
  assert.equal(r.sla.avisos, 0);
  assert.equal(inc._comentarios.length, qtd);

  // 17:30 → 510 min: violado.
  gh.definirAgora('2027-03-01T20:30:00Z');
  r = await executar({ api: gh.api, cfg, agora: gh.agora(), diaria: false });
  assert.equal(r.sla.violados, 1);
  assert.deepEqual(rotulosDe(inc).filter((x) => x.startsWith('sla:')), ['sla:violado']);
  assert.match(ultimoComentario(inc), /SLA violado \(P2\)/);

  // Mesmo cenário com 4 h aguardando o usuário (10:00–14:00): continua no prazo às 15:10.
  const gh2 = criarFake(SEG_09H);
  const inc2 = await abrirIncidente(gh2, { prioridade: 'P2' });
  gh2.definirAgora('2027-03-01T13:00:00Z');
  await comando(gh2, inc2, 'analista-n2', '/aguardando-usuario');
  assert.match(ultimoComentario(inc2), /Relógio do SLA pausado/);
  gh2.definirAgora('2027-03-01T17:00:00Z');
  await comando(gh2, inc2, 'analista-n2', '/retomar');
  gh2.definirAgora('2027-03-01T18:10:00Z');
  r = await executar({ api: gh2.api, cfg, agora: gh2.agora(), diaria: false });
  assert.deepEqual(r.sla, { verificados: 1, emRisco: 0, violados: 0, avisos: 0 });
  assert.ok(!rotulosDe(inc2).some((x) => x.startsWith('sla:')));
});

test('incidente P1 encerrado: SLA final registrado e problema aberto automaticamente, sem duplicar', async () => {
  const gh = criarFake(SEG_09H);
  const inc = await abrirIncidente(gh, { prioridade: 'P1', fila: 'Firewall', servico: 'VPN', descricao: 'VPN caiu para todos' });
  gh.definirAgora('2027-03-01T12:10:00Z');
  await comando(gh, inc, 'analista-n3', '/assumir');
  gh.definirAgora('2027-03-01T14:00:00Z');
  await fechar(gh, inc);

  assert.ok(rotulosDe(inc).includes('sla:cumprido'));
  const sla = comentariosDe(inc).find((t) => t.startsWith('**SLA no encerramento (P1)**'));
  assert.ok(sla, 'comentário de SLA ausente');
  assert.match(sla, /\| 1ª resposta \| 10 min — no prazo \| 15 min \|/);
  assert.match(sla, /\| Solução \| 2 h — no prazo \| 4 h \|/);

  const problemas = [...gh.issues.values()].filter((i) => rotulosDe(i).includes('tipo:problema'));
  assert.equal(problemas.length, 1);
  const prb = problemas[0];
  assert.match(prb.title, /Causa raiz do incidente #1: Falha no serviço/);
  assert.deepEqual(rotulosDe(prb), ['fila:firewall', 'prioridade-problema:alta', 'problema:aberto', 'servico:vpn', 'tipo:problema']);
  assert.equal(L.lerFormulario(prb.body)['Incidentes vinculados'], '#1');
  assert.match(ultimoComentario(prb), /5 dias úteis/);
  assert.match(ultimoComentario(inc), new RegExp(`Problema #${prb.number} aberto automaticamente`));

  // Reaberto e encerrado de novo: perde o rótulo de SLA na reabertura e não gera outro problema.
  gh.issues.get(inc.number).state = 'open';
  await aoReabrir({ api: gh.api, cfg, issue: inc });
  assert.ok(!rotulosDe(inc).some((x) => x.startsWith('sla:')));
  await fechar(gh, inc);
  assert.equal([...gh.issues.values()].filter((i) => rotulosDe(i).includes('tipo:problema')).length, 1);
});

test('chamado de GCV encerrado sem GMUD é reaberto; com GMUD citada fica encerrado', async () => {
  const gh = criarFake(SEG_09H);
  const gcv = await abrirIncidente(gh, { prioridade: 'P3', fila: 'GCV', origem: 'Defender', servico: 'Estações de trabalho', titulo: 'CVE-2027-1234 no Chrome' });
  await fechar(gh, gcv);
  assert.equal(gcv.state, 'open');
  assert.match(ultimoComentario(gcv), /fila GCV exige GMUD vinculada/);

  const gmud = await abrirGmud(gh, { fila: 'GCV', tipo: 'Padrão (pré-aprovada)', origem: `#${gcv.number}` });
  await fechar(gh, gcv); // a GMUD cita o chamado: a referência cruzada basta
  assert.equal(gcv.state, 'closed');
  assert.ok(rotulosDe(gcv).includes('sla:cumprido'));
  assert.ok(gmud.number > gcv.number);

  // Cancelado ("not planned") não passa pelas regras.
  const outro = await abrirIncidente(gh, { fila: 'GCV' });
  await fechar(gh, outro, 'not_planned');
  assert.equal(outro.state, 'closed');
});

// ---------- GMUD ----------

test('GMUD normal de risco médio: dois votos do CAB, sem autoaprovação, reaprovação após edição', async () => {
  const gh = criarFake(SEG_09H);
  const gmud = await abrirGmud(gh, { autor: 'usuario-infra' });
  assert.deepEqual(rotulosDe(gmud), [
    'fila:firewall',
    'gmud-tipo:normal',
    'gmud:em-aprovacao',
    'risco:medio',
    'servico:internet-e-links',
    'servico:vpn',
    'tipo:gmud',
  ]);
  const triagemMsg = ultimoComentario(gmud);
  assert.match(triagemMsg, /Nota de risco: 8 de 15 \(médio\)/);
  assert.match(triagemMsg, /2 voto\(s\) do grupo \*\*cab\*\*/);
  assert.match(triagemMsg, /Janela: 15\/03\/2027 22:00 a 15\/03\/2027 23:30/);
  assert.doesNotMatch(triagemMsg, /antecedência/); // 10 dias úteis antes da janela

  await comando(gh, gmud, 'usuario-infra', '/aprovar');
  assert.match(ultimoComentario(gmud), /o autor não aprova a própria GMUD/);
  await comando(gh, gmud, 'analista-n1', '/aprovar');
  assert.match(ultimoComentario(gmud), /não faz parte do grupo \*\*cab\*\*/);
  await comando(gh, gmud, 'usuario-sistemas', '/aprovar');
  assert.match(ultimoComentario(gmud), /Aprovações: 1 de 2/);
  await comando(gh, gmud, 'usuario-seguranca', '/aprovar');
  assert.match(ultimoComentario(gmud), /GMUD aprovada/);
  assert.ok(rotulosDe(gmud).includes('gmud:aprovada'));

  // Edição do conteúdo depois de aprovada: volta para aprovação e os votos antigos não contam.
  gh.editarCorpo(gmud.number, corpoGmud({ descricao: 'Duas regras novas' }));
  await triagem({ api: gh.api, cfg, issue: gmud, acao: 'edited', mudancas: { body: { from: 'x' } }, agora: gh.agora() });
  assert.ok(rotulosDe(gmud).includes('gmud:em-aprovacao'));
  assert.ok(ultimoComentario(gmud).startsWith(MARCA_REINICIO));
  await comando(gh, gmud, 'usuario-sistemas', '/aprovar');
  assert.match(ultimoComentario(gmud), /Aprovações: 1 de 2/);

  // Edição só do título não reinicia nada.
  const qtd = gmud._comentarios.length;
  await triagem({ api: gh.api, cfg, issue: gmud, acao: 'edited', mudancas: { title: { from: 'x' } }, agora: gh.agora() });
  assert.equal(gmud._comentarios.length, qtd);

  await comando(gh, gmud, 'usuario-seguranca', '/aprovar');
  assert.ok(rotulosDe(gmud).includes('gmud:aprovada'));

  await comando(gh, gmud, 'usuario-infra', '/implantada talvez');
  assert.match(ultimoComentario(gmud), /Use `\/implantada sucesso`/);
  await comando(gh, gmud, 'usuario-infra', '/implantada sucesso');
  assert.equal(gmud.state, 'closed');
  assert.ok(rotulosDe(gmud).includes('gmud:sucesso'));
  assert.ok(!rotulosDe(gmud).includes('gmud:aprovada'));
});

test('GMUD: padrão já nasce aprovada; rejeição exige motivo e encerra; emergencial usa o ECAB', async () => {
  const gh = criarFake(SEG_09H);
  const padrao = await abrirGmud(gh, { tipo: 'Padrão (pré-aprovada)' });
  assert.ok(rotulosDe(padrao).includes('gmud:aprovada'));
  assert.match(ultimoComentario(padrao), /pré-aprovada/);
  await comando(gh, padrao, 'usuario-sistemas', '/aprovar');
  assert.match(ultimoComentario(padrao), /já é pré-aprovada/);

  const alta = await abrirGmud(gh, { notas: [3, 3, 2, 2, 2], autor: 'analista' });
  assert.ok(rotulosDe(alta).includes('risco:alto'));
  await comando(gh, alta, 'usuario-infra', '/rejeitar');
  assert.match(ultimoComentario(alta), /Informe o motivo/);
  assert.equal(alta.state, 'open');
  await comando(gh, alta, 'usuario-infra', '/rejeitar Sem plano de rollback testado');
  assert.equal(alta.state, 'closed');
  assert.equal(alta.state_reason, 'not_planned');
  assert.ok(rotulosDe(alta).includes('gmud:rejeitada'));
  assert.match(ultimoComentario(alta), /GMUD rejeitada\*\* por @usuario-infra: Sem plano de rollback testado/);

  const emerg = await abrirGmud(gh, { tipo: 'Emergencial', fila: 'GCV', inicio: '01/03/2027 08:00', fim: '01/03/2027 10:00', autor: 'analista' });
  assert.match(ultimoComentario(emerg), /1 voto\(s\) do grupo \*\*ecab\*\*/);
  assert.doesNotMatch(ultimoComentario(emerg), /começa no passado/);
  await comando(gh, emerg, 'usuario-coordenador', '/aprovar');
  assert.ok(rotulosDe(emerg).includes('gmud:aprovada'));
});

test('GMUD: avisos de janela, antecedência e confirmações pendentes', async () => {
  const gh = criarFake(SEG_09H);
  const g = await abrirGmud(gh, { inicio: '02/03/2027 22:00', fim: '02/03/2027 21:00', confirmacoes: '- [X] Backup\n- [ ] Comunicação aos usuários afetados prevista' });
  const msg = ultimoComentario(g);
  assert.match(msg, /fim da janela é anterior ao início/);
  assert.match(msg, /5 dias úteis de antecedência/);
  assert.match(msg, /Confirmações pendentes: Comunicação aos usuários afetados prevista/);

  const semData = await abrirGmud(gh, { inicio: 'amanhã cedo' });
  assert.match(ultimoComentario(semData), /Janela sem data válida/);

  const incompleta = await abrirGmud(gh, { notas: [2, 2, 2, 2, 'x'] });
  assert.ok(!rotulosDe(incompleta).some((r) => r.startsWith('risco:')));
  assert.match(ultimoComentario(incompleta), /Avaliação de risco incompleta/);
  assert.match(ultimoComentario(incompleta), /3 voto\(s\) do grupo \*\*cab\*\*/);
});

test('GMUD fechada sem resultado é reaberta; cancelada como "not planned" fica fechada', async () => {
  const gh = criarFake(SEG_09H);
  const g = await abrirGmud(gh);
  await fechar(gh, g);
  assert.equal(g.state, 'open');
  assert.match(ultimoComentario(g), /GMUD reaberta/);

  await fechar(gh, g, 'not_planned');
  assert.equal(g.state, 'closed');

  const inc = await abrirIncidente(gh);
  await comando(gh, inc, 'analista-n1', '/aprovar');
  assert.match(ultimoComentario(inc), /vale só para GMUD/);
});

// ---------- Problemas ----------

test('ciclo do problema por comandos, com pendências de causa raiz e GMUD', async () => {
  const gh = criarFake(SEG_09H);
  const prb = await abrirProblema(gh, { prioridade: 'Alta' });
  assert.ok(rotulosDe(prb).includes('problema:aberto'));
  assert.ok(rotulosDe(prb).includes('prioridade-problema:alta'));
  assert.match(ultimoComentario(prb), /Prazo para a análise de causa raiz: 08\/03\/2027 09:00 \(5 dias úteis\)/);

  await comando(gh, prb, 'usuario-infra', '/status analise');
  assert.deepEqual(rotulosDe(prb).filter((r) => r.startsWith('problema:')), ['problema:em-analise']);
  await comando(gh, prb, 'usuario-infra', '/status erro-conhecido');
  assert.match(ultimoComentario(prb), /Pendências: preencha "Causa raiz confirmada".*artigo da base de conhecimento/);
  await comando(gh, prb, 'usuario-infra', '/status resolvido');
  assert.match(ultimoComentario(prb), /cite a GMUD/);
  assert.match(ultimoComentario(prb), /30 dias de observação/);
  await comando(gh, prb, 'usuario-infra', '/status cancelado');
  assert.match(ultimoComentario(prb), /Use `\/status analise`/);

  const inc = await abrirIncidente(gh);
  await comando(gh, inc, 'analista-n1', '/status resolvido');
  assert.match(ultimoComentario(inc), /vale só para problema/);
});

test('varredura diária: três incidentes do mesmo serviço em 30 dias abrem um problema, sem duplicar', async () => {
  const gh = criarFake('2027-03-01T12:00:00Z');
  await abrirIncidente(gh, { servico: 'VPN', fila: 'Firewall', titulo: 'VPN desconecta' });
  gh.definirAgora('2027-03-08T12:00:00Z');
  await abrirIncidente(gh, { servico: 'VPN', fila: 'Firewall', titulo: 'VPN lenta' });
  await abrirIncidente(gh, { servico: 'ERP', titulo: 'ERP fora' });
  await abrirIncidente(gh, { servico: 'Outro', titulo: 'Outro 1' });
  await abrirIncidente(gh, { servico: 'Outro', titulo: 'Outro 2' });
  await abrirIncidente(gh, { servico: 'Outro', titulo: 'Outro 3' });
  gh.definirAgora('2027-03-15T12:00:00Z');
  const cancelado = await abrirIncidente(gh, { servico: 'ERP', titulo: 'Duplicado' });
  await fechar(gh, cancelado, 'not_planned');
  await abrirIncidente(gh, { servico: 'VPN', fila: 'Firewall', titulo: 'VPN sem DNS' });

  const r = await executar({ api: gh.api, cfg, agora: new Date('2027-03-16T13:07:00Z'), diaria: true });
  assert.equal(r.recorrencia.length, 1);
  const prb = gh.issues.get(r.recorrencia[0]);
  assert.match(prb.title, /Recorrência: 3 incidentes em VPN nos últimos 30 dias/);
  assert.deepEqual(rotulosDe(prb), ['fila:firewall', 'prioridade-problema:media', 'problema:aberto', 'servico:vpn', 'tipo:problema']);
  assert.equal(L.lerFormulario(prb.body)['Incidentes vinculados'], '#1 #2 #8');

  const r2 = await executar({ api: gh.api, cfg, agora: new Date('2027-03-17T13:07:00Z'), diaria: true });
  assert.deepEqual(r2.recorrencia, []);

  // Fora da janela de 30 dias o primeiro incidente deixa de contar.
  const gh3 = criarFake('2027-01-04T12:00:00Z');
  await abrirIncidente(gh3, { servico: 'VPN' });
  gh3.definirAgora('2027-03-08T12:00:00Z');
  await abrirIncidente(gh3, { servico: 'VPN' });
  await abrirIncidente(gh3, { servico: 'VPN' });
  const r3 = await executar({ api: gh3.api, cfg, agora: new Date('2027-03-09T13:07:00Z'), diaria: true });
  assert.deepEqual(r3.recorrencia, []);
});

test('varredura diária: problema resolvido encerra após 30 dias ou volta para análise se houver recorrência', async () => {
  const gh = criarFake(SEG_09H);
  const quieto = await abrirProblema(gh, { titulo: 'Disco cheio no servidor de arquivos', causa: 'Rotação de logs desativada' });
  const recorrente = await abrirProblema(gh, { titulo: 'Queda do link secundário', causa: 'Firmware do roteador' });
  await comando(gh, quieto, 'usuario-infra', '/status resolvido');
  await comando(gh, recorrente, 'usuario-infra', '/status resolvido');

  // 10 dias depois: um incidente novo cita o problema "recorrente".
  gh.definirAgora('2027-03-11T12:00:00Z');
  await abrirIncidente(gh, { servico: 'Internet e links', pai: `#${recorrente.number}` });
  let r = await executar({ api: gh.api, cfg, agora: gh.agora(), diaria: true });
  assert.deepEqual(r.problemas, { encerrados: [], reabertos: [recorrente.number] });
  assert.ok(rotulosDe(recorrente).includes('problema:em-analise'));
  assert.equal(quieto.state, 'open'); // ainda dentro dos 30 dias

  gh.definirAgora('2027-04-01T12:00:00Z');
  r = await executar({ api: gh.api, cfg, agora: gh.agora(), diaria: true });
  assert.deepEqual(r.problemas, { encerrados: [quieto.number], reabertos: [] });
  assert.equal(quieto.state, 'closed');
  assert.match(ultimoComentario(quieto), /30 dias sem recorrência/);
});

// ---------- Relatório e PR ----------

test('relatório semanal: SLA por prioridade, GMUDs e issue publicada', async () => {
  const gh = criarFake(SEG_09H);
  // P2 respondido em 10 min e resolvido em 2 h.
  const p2 = await abrirIncidente(gh, { prioridade: 'P2', fila: 'Suporte N2' });
  gh.definirAgora('2027-03-01T12:10:00Z');
  await comando(gh, p2, 'analista-n2', '/assumir');
  gh.definirAgora('2027-03-01T14:00:00Z');
  await fechar(gh, p2);
  // P3 aberto terça 09:00 e resolvido sexta 09:00: 30 h úteis > 20 h.
  gh.definirAgora('2027-03-02T12:00:00Z');
  const p3 = await abrirIncidente(gh, { prioridade: 'P3' });
  gh.definirAgora('2027-03-05T12:00:00Z');
  await fechar(gh, p3);
  // Uma GMUD implantada com sucesso e uma rejeitada; um incidente segue aberto.
  const ok = await abrirGmud(gh, { tipo: 'Padrão (pré-aprovada)' });
  await comando(gh, ok, 'usuario-infra', '/implantada sucesso');
  const ruim = await abrirGmud(gh, { autor: 'analista' });
  await comando(gh, ruim, 'usuario-sistemas', '/rejeitar Janela conflita com o fechamento contábil');
  await abrirIncidente(gh, { prioridade: 'P4' });

  const { metricas, corpo, issue } = await gerar({ api: gh.api, cfg, fim: new Date('2027-03-08T11:07:00Z') });
  assert.equal(metricas.incidentesEncerrados, 2);
  assert.equal(metricas.porPrioridade.P2.quantidade, 1);
  assert.equal(metricas.porPrioridade.P2.percentualNoPrazo, 100);
  assert.ok(Math.abs(metricas.porPrioridade.P2.respostaMedia - 10) < 0.1);
  assert.equal(metricas.porPrioridade.P3.percentualNoPrazo, 0);
  assert.deepEqual(metricas.gmud, { criadas: 2, emergenciais: 0, implantadas: 1, sucesso: 1, falha: 0, rollback: 0, rejeitadas: 1 });
  assert.equal(metricas.filas['service-desk'].backlog, 1);

  assert.match(corpo, /Período: 01\/03\/2027 a 08\/03\/2027/);
  assert.match(corpo, /\| P2 \| 1 \| 10 min \| 2 h \| 100,0% \| 98% \|/);
  assert.match(corpo, /\| P3 \| 1 \|.*\| 0,0% \| 95% \|/);
  assert.match(corpo, /\| Taxa de sucesso \| 100,0% \|/);
  assert.deepEqual(rotulosDe(issue), ['tipo:relatorio']);
  assert.match(issue.title, /Relatório semanal de operação — 01\/03 a 08\/03/);
});

test('verificação de PR exige GMUD aprovada e, se configurado, dentro da janela', async () => {
  const gh = criarFake(SEG_09H);
  const inc = await abrirIncidente(gh);
  const pendente = await abrirGmud(gh);
  const aprovada = await abrirGmud(gh, { tipo: 'Padrão (pré-aprovada)' });

  const v = (corpoPr, c = cfg, agora) => verificar({ api: gh.api, cfg: c, corpoPr, agora });
  assert.equal((await v('Ajuste de regra')).ok, false);
  assert.match((await v(`GMUD: #${inc.number}`)).motivo, /não é uma GMUD/);
  assert.match((await v('GMUD: #999')).motivo, /não é uma issue/);
  assert.match((await v(`GMUD: #${pendente.number}`)).motivo, /não está aprovada \(status: em-aprovacao\)/);
  assert.deepEqual(await v(`Regra nova\n\ngmud: #${aprovada.number}`), { ok: true, motivo: `GMUD #${aprovada.number} aprovada.` });

  const comJanela = { ...cfg, gmud: { ...cfg.gmud, exigirJanelaNoMerge: true } };
  assert.match((await v(`GMUD: #${aprovada.number}`, comJanela, new Date('2027-03-15T12:00:00Z'))).motivo, /Fora da janela/);
  assert.equal((await v(`GMUD: #${aprovada.number}`, comJanela, new Date('2027-03-16T01:30:00Z'))).ok, true);
});
