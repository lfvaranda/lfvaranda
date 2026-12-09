'use strict';

// Workflow agendado "ITSM - varredura":
// - a cada execução: marca incidentes abertos com SLA em risco ou violado e avisa os responsáveis;
// - uma vez por dia: abre problema para incidentes recorrentes e encerra problemas resolvidos
//   que passaram pelo período de observação sem recorrência.

const L = require('./lib');
const { carregarConfig, criarApi, nomesDosRotulos, valorDoPrefixo, tipoDe, definirRotuloExclusivo } = require('./api');
const { slaDoIncidente, criarProblema, mencionar } = require('./chamados');

const semPr = (lista) => lista.filter((i) => !i.pull_request);

async function verificarSla({ api, cfg, agora }) {
  const resumo = { verificados: 0, emRisco: 0, violados: 0, avisos: 0 };
  for (const issue of semPr(await api.listar({ state: 'open', labels: 'tipo:incidente' }))) {
    const rotulos = nomesDosRotulos(issue);
    const sla = await slaDoIncidente(api, cfg, issue, agora);
    if (!sla) continue;
    resumo.verificados += 1;
    const novo = sla.estado === 'no-prazo' ? null : sla.estado;
    if (novo === 'em-risco') resumo.emRisco += 1;
    if (novo === 'violado') resumo.violados += 1;
    if ((valorDoPrefixo(rotulos, 'sla:') || null) === novo) continue;
    await definirRotuloExclusivo(api, issue.number, rotulos, 'sla:', novo ? `sla:${novo}` : null);
    if (!novo) continue;

    const responsaveis = (issue.assignees || []).map((a) => a.login);
    const coordenacao = cfg.responsaveis.coordenador || [];
    const alvo = novo === 'violado' || !responsaveis.length ? [...responsaveis, ...coordenacao] : responsaveis;
    const consumido = `${Math.round(sla.percentual)}% do prazo de solução consumido`;
    const texto =
      novo === 'violado'
        ? `**SLA violado (${sla.prioridade})**: ${consumido}. ${mencionar(alvo)} registre a causa do atraso e o próximo passo; escalonamento hierárquico conforme o Modelo 2.`
        : `**SLA em risco (${sla.prioridade})**: ${consumido}. Vence em ${L.formatarData(L.prazoFinal(agora, sla.restante, sla.regra.relogio, cfg), cfg)}. ${mencionar(alvo)}`;
    await api.comentar(issue.number, texto);
    resumo.avisos += 1;
  }
  return resumo;
}

async function verificarRecorrencia({ api, cfg, agora }) {
  const desde = new Date(+agora - cfg.recorrencia.dias * L.DIA);
  const incidentes = semPr(await api.listar({ state: 'all', labels: 'tipo:incidente', since: desde.toISOString() })).filter(
    (i) => +new Date(i.created_at) >= +desde && i.state_reason !== 'not_planned',
  );
  const grupos = new Map();
  for (const i of incidentes) {
    const servico = valorDoPrefixo(nomesDosRotulos(i), 'servico:');
    if (!servico || servico === 'outro') continue;
    if (!grupos.has(servico)) grupos.set(servico, []);
    grupos.get(servico).push(i);
  }
  const abertos = semPr(await api.listar({ state: 'open', labels: 'tipo:problema' }));
  const comProblema = new Set(abertos.map((p) => valorDoPrefixo(nomesDosRotulos(p), 'servico:')).filter(Boolean));

  const criados = [];
  for (const [servico, lista] of grupos) {
    if (lista.length < cfg.recorrencia.incidentes || comProblema.has(servico)) continue;
    lista.sort((a, b) => a.number - b.number);
    const nomeServico = L.lerFormulario(lista[0].body)['Serviço afetado'] || servico;
    const problema = await criarProblema(api, cfg, {
      titulo: `[PRB] Recorrência: ${lista.length} incidentes em ${nomeServico} nos últimos ${cfg.recorrencia.dias} dias`,
      origem: 'Recorrência',
      prioridade: 'Média',
      fila: valorDoPrefixo(nomesDosRotulos(lista[0]), 'fila:'),
      servicoTexto: nomeServico,
      servicoRotulo: `servico:${servico}`,
      incidentes: lista.map((i) => i.number),
      sintomas: lista.map((i) => `- #${i.number} ${i.title}`).join('\n'),
    });
    criados.push(problema.number);
  }
  return criados;
}

async function encerrarProblemasObservados({ api, cfg, agora }) {
  const resultado = { encerrados: [], reabertos: [] };
  for (const p of semPr(await api.listar({ state: 'open', labels: 'problema:resolvido' }))) {
    const marcacoes = (await api.eventos(p.number))
      .filter((e) => e.event === 'labeled' && e.label && e.label.name === 'problema:resolvido')
      .map((e) => +new Date(e.created_at));
    if (!marcacoes.length) continue;
    const resolvidoEm = Math.max(...marcacoes);

    const recorrencias = [];
    for (const e of await api.linhaDoTempo(p.number)) {
      if (e.event !== 'cross-referenced' || !e.source || !e.source.issue || e.source.issue.pull_request) continue;
      if (+new Date(e.created_at) <= resolvidoEm) continue;
      const origem = e.source.issue.labels ? e.source.issue : await api.issue(e.source.issue.number);
      if (origem && tipoDe(nomesDosRotulos(origem)) === 'incidente') recorrencias.push(origem.number);
    }
    const rotulos = nomesDosRotulos(p);
    if (recorrencias.length) {
      await definirRotuloExclusivo(api, p.number, rotulos, 'problema:', 'problema:em-analise');
      await api.comentar(p.number, `Incidente(s) ${recorrencias.map((x) => `#${x}`).join(', ')} citaram este problema depois da solução. O problema voltou para análise.`);
      resultado.reabertos.push(p.number);
    } else if ((+agora - resolvidoEm) / L.DIA >= cfg.problema.observacaoDias) {
      await api.comentar(p.number, `${cfg.problema.observacaoDias} dias sem recorrência desde a solução. Problema encerrado.`);
      await api.atualizar(p.number, { state: 'closed', state_reason: 'completed' });
      resultado.encerrados.push(p.number);
    }
  }
  return resultado;
}

async function executar({ api, cfg, agora, diaria }) {
  const sla = await verificarSla({ api, cfg, agora });
  if (!diaria) return { sla };
  const recorrencia = await verificarRecorrencia({ api, cfg, agora });
  const problemas = await encerrarProblemasObservados({ api, cfg, agora });
  return { sla, recorrencia, problemas };
}

module.exports = async ({ github, context, core }) => {
  const resultado = await executar({
    api: criarApi(github, context),
    cfg: carregarConfig(),
    agora: new Date(),
    diaria: process.env.ITSM_DIARIA === 'true',
  });
  core.info(JSON.stringify(resultado));
};
module.exports.executar = executar;
