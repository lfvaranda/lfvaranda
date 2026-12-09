'use strict';

// Workflow semanal "ITSM - relatório semanal": calcula as métricas dos últimos 7 dias
// e publica o resultado no resumo da execução e em uma issue com o rótulo tipo:relatorio.

const L = require('./lib');
const { carregarConfig, criarApi, nomesDosRotulos, valorDoPrefixo, tipoDe } = require('./api');

async function coletar({ api, cfg, inicio, fim }) {
  const mapa = new Map();
  for (const i of await api.listar({ state: 'all', since: inicio.toISOString() })) mapa.set(i.number, i);
  for (const i of await api.listar({ state: 'open' })) mapa.set(i.number, i);

  const registros = [];
  for (const issue of mapa.values()) {
    if (issue.pull_request) continue;
    const rotulos = nomesDosRotulos(issue);
    const tipo = tipoDe(rotulos);
    if (!['incidente', 'problema', 'gmud'].includes(tipo)) continue;
    const r = {
      numero: issue.number,
      tipo,
      fila: valorDoPrefixo(rotulos, 'fila:'),
      prioridade: valorDoPrefixo(rotulos, 'prioridade:'),
      estado: issue.state,
      criado: issue.created_at,
      fechado: issue.closed_at,
      cancelado: issue.state_reason === 'not_planned' && tipo !== 'gmud',
      gmudTipo: valorDoPrefixo(rotulos, 'gmud-tipo:'),
      gmudStatus: valorDoPrefixo(rotulos, 'gmud:'),
      problemaStatus: valorDoPrefixo(rotulos, 'problema:'),
    };
    const fechadoNoPeriodo = issue.closed_at && +new Date(issue.closed_at) >= +inicio && +new Date(issue.closed_at) < +fim;
    if (tipo === 'incidente' && issue.state === 'closed' && !r.cancelado && fechadoNoPeriodo && cfg.sla[r.prioridade]) {
      const [comentarios, eventos] = await Promise.all([api.comentarios(issue.number), api.eventos(issue.number)]);
      r.reaberto = eventos.some((e) => e.event === 'reopened');
      r.sla = L.situacaoSla(
        {
          prioridade: r.prioridade,
          abertura: issue.created_at,
          referencia: issue.closed_at,
          pausas: L.intervalosDoRotulo(eventos, 'status:aguardando-usuario', issue.closed_at),
          resposta: L.primeiraResposta(issue.user.login, comentarios, eventos),
        },
        cfg,
      );
    }
    registros.push(r);
  }
  return registros;
}

async function gerar({ api, cfg, fim = new Date() }) {
  const inicio = new Date(+fim - 7 * L.DIA);
  const registros = await coletar({ api, cfg, inicio, fim });
  const metricas = L.calcularMetricas(registros, inicio, fim);
  const corpo = L.montarRelatorio(metricas, { inicio, fim }, cfg);
  const dia = (d) => L.formatarData(d, cfg).slice(0, 5);
  const issue = await api.criar({
    title: `Relatório semanal de operação — ${dia(inicio)} a ${dia(fim)}`,
    body: corpo,
    labels: ['tipo:relatorio'],
  });
  return { corpo, metricas, issue };
}

module.exports = async ({ github, context, core }) => {
  const { corpo, issue } = await gerar({ api: criarApi(github, context), cfg: carregarConfig() });
  await core.summary.addRaw(corpo).write();
  core.info(`Relatório publicado na issue #${issue.number}.`);
};
module.exports.gerar = gerar;
