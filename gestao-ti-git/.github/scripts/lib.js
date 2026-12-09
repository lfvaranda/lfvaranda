'use strict';

// Funções puras (sem chamadas à API do GitHub): leitura dos formulários,
// relógio de SLA em horário corrido ou útil, risco de GMUD, aprovações e métricas.

const MIN = 60000;
const DIA = 86400000;
const SEM_RESPOSTA = new Set(['', '_No response_', 'None']);

// ---------- Formulários (issue forms) ----------

// O GitHub grava cada campo do formulário como "### Rótulo" seguido do valor.
function lerFormulario(corpo) {
  const campos = {};
  if (!corpo) return campos;
  const partes = String(corpo).replace(/\r\n/g, '\n').split(/^### /m);
  for (const parte of partes.slice(1)) {
    const quebra = parte.indexOf('\n');
    const titulo = (quebra === -1 ? parte : parte.slice(0, quebra)).trim();
    const valor = (quebra === -1 ? '' : parte.slice(quebra + 1)).trim();
    campos[titulo] = SEM_RESPOSTA.has(valor) ? '' : valor;
  }
  return campos;
}

function slug(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

function prioridadeDe(valor) {
  const m = /\bP([1-4])\b/i.exec(valor || '');
  return m ? `P${m[1]}` : null;
}

function filaDe(valor, cfg) {
  if (!valor) return null;
  const mapa = (cfg && cfg.filas) || {};
  return mapa[valor] || slug(valor);
}

function tipoGmudDe(valor) {
  const s = slug(valor);
  if (s.startsWith('padrao')) return 'padrao';
  if (s.startsWith('emergencial')) return 'emergencial';
  if (s.startsWith('normal')) return 'normal';
  return null;
}

const CAMPOS_RISCO = [
  'Risco: usuários afetados',
  'Risco: criticidade do serviço',
  'Risco: complexidade',
  'Risco: rollback',
  'Risco: teste em homologação',
];

function notaDe(valor) {
  const m = /^\s*([1-3])\b/.exec(valor || '');
  return m ? Number(m[1]) : null;
}

// Modelo 4: soma de 5 critérios de 1 a 3. 5–7 baixo, 8–11 médio, 12–15 alto.
function avaliarRisco(valores) {
  const notas = valores.map(notaDe);
  if (notas.length === 0 || notas.some((n) => n === null)) return null;
  const total = notas.reduce((s, n) => s + n, 0);
  const nivel = total <= 7 ? 'baixo' : total <= 11 ? 'medio' : 'alto';
  return { total, nivel };
}

// Menções a outras issues no texto: "#123" (ignora âncoras de URL e "&#123;").
function extrairReferencias(texto) {
  const numeros = new Set();
  const re = /(^|[^\w&/#])#(\d+)\b/g;
  let m;
  while ((m = re.exec(texto || ''))) numeros.add(Number(m[2]));
  return [...numeros];
}

// Comando no início de uma linha: "/aprovar", "/prioridade P2", "/rejeitar motivo".
function lerComando(texto) {
  const m = /^\/([a-z][a-z-]*)(?:[ \t]+(.*))?$/im.exec(texto || '');
  return m ? { comando: m[1].toLowerCase(), argumento: (m[2] || '').trim() } : null;
}

// ---------- Datas e relógio de SLA ----------

const deslocar = (ms, cfg) => ms + cfg.fusoHorarioMinutos * MIN;
const inicioDoDia = (ms) => ms - (((ms % DIA) + DIA) % DIA);

function hm(texto) {
  const [h, m] = String(texto).split(':').map(Number);
  return h * 60 + m;
}

// Janela de expediente de um dia (em horário local deslocado), ou null se não for dia útil.
function janelaDoDia(dia, cfg) {
  const d = new Date(dia);
  if (!cfg.expediente.dias.includes(d.getUTCDay())) return null;
  if ((cfg.feriados || []).includes(d.toISOString().slice(0, 10))) return null;
  return [dia + hm(cfg.expediente.inicio) * MIN, dia + hm(cfg.expediente.fim) * MIN];
}

function minutosPorDiaUtil(cfg) {
  return hm(cfg.expediente.fim) - hm(cfg.expediente.inicio);
}

// Minutos entre duas datas no relógio "corrido" (24x7) ou "util" (expediente, sem feriados).
function minutosNoRelogio(inicio, fim, relogio, cfg) {
  const a0 = +new Date(inicio);
  const b0 = +new Date(fim);
  if (!(b0 > a0)) return 0;
  if (relogio !== 'util') return (b0 - a0) / MIN;
  const a = deslocar(a0, cfg);
  const b = deslocar(b0, cfg);
  let total = 0;
  for (let dia = inicioDoDia(a); dia <= b; dia += DIA) {
    const j = janelaDoDia(dia, cfg);
    if (!j) continue;
    const x = Math.max(j[0], a);
    const y = Math.min(j[1], b);
    if (y > x) total += (y - x) / MIN;
  }
  return total;
}

// Data em que se completam "minutos" de relógio a partir de "inicio".
function prazoFinal(inicio, minutos, relogio, cfg) {
  const a0 = +new Date(inicio);
  if (relogio !== 'util') return new Date(a0 + minutos * MIN);
  const a = deslocar(a0, cfg);
  let restante = Math.max(0, minutos);
  for (let dia = inicioDoDia(a), i = 0; i < 3700; dia += DIA, i += 1) {
    const j = janelaDoDia(dia, cfg);
    if (!j) continue;
    const x = Math.max(j[0], a);
    if (x >= j[1]) continue;
    const livre = (j[1] - x) / MIN;
    if (restante <= livre) return new Date(x + restante * MIN - cfg.fusoHorarioMinutos * MIN);
    restante -= livre;
  }
  return null;
}

function formatarData(data, cfg) {
  const d = new Date(deslocar(+new Date(data), cfg));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

// "dd/mm/aaaa hh:mm" no fuso configurado → Date (ou null).
function lerDataLocal(texto, cfg) {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(texto || '');
  if (!m) return null;
  const [, d, mes, a, h = '0', min = '0'] = m;
  const utc = Date.UTC(Number(a), Number(mes) - 1, Number(d), Number(h), Number(min));
  return new Date(utc - cfg.fusoHorarioMinutos * MIN);
}

function formatarDuracao(minutos) {
  if (minutos === null || minutos === undefined) return '—';
  const total = Math.round(minutos);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h >= 24) return `${(total / 1440).toFixed(1).replace('.', ',')} dias`;
  if (h && m === 0) return `${h} h`;
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

// Prazo em linguagem de SLA: "4 h", "8 h úteis", "2 dias úteis".
function descreverPrazo(minutos, relogio, cfg) {
  if (relogio !== 'util') return formatarDuracao(minutos);
  const dia = minutosPorDiaUtil(cfg);
  if (minutos >= dia && minutos % dia === 0) {
    const n = minutos / dia;
    return n === 1 ? '1 dia útil' : `${n} dias úteis`;
  }
  return `${formatarDuracao(minutos)} úteis`;
}

function descreverRelogio(relogio, cfg) {
  if (relogio !== 'util') return 'corrido (24×7)';
  return `útil (${cfg.expediente.inicio}–${cfg.expediente.fim}, dias úteis, sem feriados)`;
}

// Intervalos em que um rótulo ficou aplicado, a partir dos eventos da issue.
function intervalosDoRotulo(eventos, rotulo, agora) {
  const intervalos = [];
  let aberto = null;
  const ordenados = [...(eventos || [])].sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
  for (const e of ordenados) {
    if (!e.label || e.label.name !== rotulo) continue;
    if (e.event === 'labeled' && aberto === null) aberto = e.created_at;
    if (e.event === 'unlabeled' && aberto !== null) {
      intervalos.push([aberto, e.created_at]);
      aberto = null;
    }
  }
  if (aberto !== null) intervalos.push([aberto, agora]);
  return intervalos;
}

// 1ª resposta = primeiro comentário de alguém que não é o autor, atribuição ou "em atendimento".
function primeiraResposta(autor, comentarios, eventos) {
  const tempos = [];
  for (const c of comentarios || []) {
    const login = c.user && c.user.login;
    if (!login || login === autor || c.user.type === 'Bot') continue;
    tempos.push(+new Date(c.created_at));
  }
  for (const e of eventos || []) {
    const atendimento = e.event === 'labeled' && e.label && e.label.name === 'status:em-atendimento';
    if (e.event === 'assigned' || atendimento) tempos.push(+new Date(e.created_at));
  }
  return tempos.length ? new Date(Math.min(...tempos)) : null;
}

function situacaoSla({ prioridade, abertura, referencia, pausas = [], resposta = null }, cfg) {
  const regra = cfg.sla[prioridade];
  if (!regra) return null;
  const pausado = pausas.reduce((s, [i, f]) => s + minutosNoRelogio(i, f, regra.relogio, cfg), 0);
  const decorrido = Math.max(0, minutosNoRelogio(abertura, referencia, regra.relogio, cfg) - pausado);
  const percentual = (100 * decorrido) / regra.solucaoMin;
  let estado = 'no-prazo';
  if (percentual >= 100) estado = 'violado';
  else if (percentual >= cfg.alertaRiscoPercentual) estado = 'em-risco';
  const respostaMin = resposta ? minutosNoRelogio(abertura, resposta, regra.relogio, cfg) : null;
  return {
    regra,
    decorrido,
    percentual,
    estado,
    restante: Math.max(0, regra.solucaoMin - decorrido),
    respostaMin,
    respostaNoPrazo: respostaMin === null ? null : respostaMin <= regra.respostaMin,
  };
}

// ---------- GMUD ----------

function regraDeAprovacao(tipoGmud, nivelRisco, cfg) {
  if (tipoGmud === 'padrao') return null;
  if (tipoGmud === 'emergencial') return cfg.aprovacoes.emergencial;
  return cfg.aprovacoes[nivelRisco] || cfg.aprovacoes.alto;
}

// Conta "/aprovar" de pessoas distintas do grupo exigido; o autor da GMUD não aprova a própria.
function apurarAprovacoes(comentarios, { elegiveis, quantidade, autor }) {
  const permitidos = new Set((elegiveis || []).map((l) => l.toLowerCase()));
  const dono = String(autor || '').toLowerCase();
  const aprovadores = new Set();
  let rejeicao = null;
  for (const c of comentarios || []) {
    const cmd = lerComando(c.body);
    if (!cmd) continue;
    const login = String((c.user && c.user.login) || '').toLowerCase();
    if (!permitidos.has(login) || login === dono) continue;
    if (cmd.comando === 'aprovar') aprovadores.add(login);
    else if (cmd.comando === 'rejeitar' && cmd.argumento) rejeicao = { login, motivo: cmd.argumento };
  }
  return { aprovadores: [...aprovadores], rejeicao, aprovada: !rejeicao && aprovadores.size >= quantidade };
}

// ---------- Métricas do relatório semanal ----------

function calcularMetricas(registros, inicio, fim) {
  const ini = +new Date(inicio);
  const fi = +new Date(fim);
  const noPeriodo = (d) => Boolean(d) && +new Date(d) >= ini && +new Date(d) < fi;

  const filas = {};
  for (const r of registros) {
    const f = r.fila || 'sem-fila';
    filas[f] = filas[f] || { abertos: 0, encerrados: 0, backlog: 0 };
    if (noPeriodo(r.criado)) filas[f].abertos += 1;
    if (r.estado === 'closed' && noPeriodo(r.fechado)) filas[f].encerrados += 1;
    if (r.estado === 'open') filas[f].backlog += 1;
  }

  const incidentes = registros.filter(
    (r) => r.tipo === 'incidente' && r.estado === 'closed' && !r.cancelado && noPeriodo(r.fechado) && r.sla,
  );
  const prioridades = {};
  for (const r of incidentes) {
    const p = (prioridades[r.prioridade] = prioridades[r.prioridade] || {
      quantidade: 0,
      noPrazo: 0,
      somaSolucao: 0,
      somaResposta: 0,
      comResposta: 0,
    });
    p.quantidade += 1;
    if (r.sla.estado !== 'violado') p.noPrazo += 1;
    p.somaSolucao += r.sla.decorrido;
    if (r.sla.respostaMin !== null) {
      p.somaResposta += r.sla.respostaMin;
      p.comResposta += 1;
    }
  }
  const porPrioridade = {};
  for (const [p, v] of Object.entries(prioridades)) {
    porPrioridade[p] = {
      quantidade: v.quantidade,
      percentualNoPrazo: (100 * v.noPrazo) / v.quantidade,
      solucaoMedia: v.somaSolucao / v.quantidade,
      respostaMedia: v.comResposta ? v.somaResposta / v.comResposta : null,
    };
  }

  const problemas = registros.filter((r) => r.tipo === 'problema' && r.estado === 'open');
  const problemasPorStatus = {};
  for (const r of problemas) {
    const s = r.problemaStatus || 'sem-status';
    problemasPorStatus[s] = (problemasPorStatus[s] || 0) + 1;
  }
  const idadeMedia = problemas.length
    ? problemas.reduce((s, r) => s + (fi - +new Date(r.criado)) / DIA, 0) / problemas.length
    : null;

  const gmuds = registros.filter((r) => r.tipo === 'gmud');
  const criadas = gmuds.filter((r) => noPeriodo(r.criado));
  const resultado = (r) => r.estado === 'closed' && noPeriodo(r.fechado);
  const implantadas = gmuds.filter((r) => resultado(r) && ['sucesso', 'falha', 'rollback'].includes(r.gmudStatus));
  const contar = (lista, status) => lista.filter((r) => r.gmudStatus === status).length;

  return {
    filas,
    porPrioridade,
    incidentesEncerrados: incidentes.length,
    reabertos: incidentes.filter((r) => r.reaberto).length,
    problemas: { abertos: problemas.length, idadeMedia, porStatus: problemasPorStatus },
    gmud: {
      criadas: criadas.length,
      emergenciais: criadas.filter((r) => r.gmudTipo === 'emergencial').length,
      implantadas: implantadas.length,
      sucesso: contar(implantadas, 'sucesso'),
      falha: contar(implantadas, 'falha'),
      rollback: contar(implantadas, 'rollback'),
      rejeitadas: gmuds.filter((r) => resultado(r) && r.gmudStatus === 'rejeitada').length,
    },
  };
}

function pct(valor) {
  return valor === null || valor === undefined || Number.isNaN(valor) ? '—' : `${valor.toFixed(1).replace('.', ',')}%`;
}

function montarRelatorio(m, { inicio, fim }, cfg) {
  const linhas = [];
  const dia = (d) => formatarData(d, cfg).slice(0, 10);
  linhas.push('## Relatório semanal de operação', '', `Período: ${dia(inicio)} a ${dia(fim)}`, '');

  linhas.push('### Volume por fila', '', '| Fila | Abertos | Encerrados | Backlog atual |', '|---|---|---|---|');
  const total = { abertos: 0, encerrados: 0, backlog: 0 };
  for (const [fila, v] of Object.entries(m.filas).sort(([a], [b]) => a.localeCompare(b))) {
    linhas.push(`| ${fila} | ${v.abertos} | ${v.encerrados} | ${v.backlog} |`);
    total.abertos += v.abertos;
    total.encerrados += v.encerrados;
    total.backlog += v.backlog;
  }
  linhas.push(`| **Total** | ${total.abertos} | ${total.encerrados} | ${total.backlog} |`, '');

  linhas.push(
    '### Incidentes encerrados por prioridade',
    '',
    '| Prioridade | Quantidade | 1ª resposta média | Solução média | SLA cumprido | Meta |',
    '|---|---|---|---|---|---|',
  );
  for (const p of ['P1', 'P2', 'P3', 'P4']) {
    const v = m.porPrioridade[p];
    const meta = cfg.metaSla && cfg.metaSla[p] ? `${cfg.metaSla[p]}%` : '—';
    if (!v) linhas.push(`| ${p} | 0 | — | — | — | ${meta} |`);
    else {
      linhas.push(
        `| ${p} | ${v.quantidade} | ${formatarDuracao(v.respostaMedia)} | ${formatarDuracao(v.solucaoMedia)} | ${pct(v.percentualNoPrazo)} | ${meta} |`,
      );
    }
  }
  const reabertura = m.incidentesEncerrados ? (100 * m.reabertos) / m.incidentesEncerrados : null;
  linhas.push('', `Reabertura: ${pct(reabertura)} (${m.reabertos} de ${m.incidentesEncerrados}). Tempos contados no relógio do SLA, sem as pausas.`, '');

  linhas.push('### Problemas', '');
  linhas.push(
    `Abertos: ${m.problemas.abertos}; idade média: ${
      m.problemas.idadeMedia === null ? '—' : `${m.problemas.idadeMedia.toFixed(1).replace('.', ',')} dias`
    }.`,
    '',
  );
  const status = Object.entries(m.problemas.porStatus);
  if (status.length) {
    linhas.push('| Status | Quantidade |', '|---|---|');
    for (const [s, n] of status) linhas.push(`| ${s} | ${n} |`);
    linhas.push('');
  }

  const g = m.gmud;
  const sucesso = g.implantadas ? (100 * g.sucesso) / g.implantadas : null;
  const emergenciais = g.criadas ? (100 * g.emergenciais) / g.criadas : null;
  linhas.push(
    '### GMUDs',
    '',
    '| Indicador | Valor | Meta |',
    '|---|---|---|',
    `| Abertas na semana | ${g.criadas} | — |`,
    `| Emergenciais | ${g.emergenciais} (${pct(emergenciais)}) | ≤ 10% (zero-days do GCV à parte) |`,
    `| Implantadas | ${g.implantadas} | — |`,
    `| Taxa de sucesso | ${pct(sucesso)} | ≥ 95% |`,
    `| Falha / rollback | ${g.falha} / ${g.rollback} | — |`,
    `| Rejeitadas | ${g.rejeitadas} | — |`,
    '',
    '_Gerado automaticamente pelo workflow "ITSM - relatório semanal"._',
  );
  return linhas.join('\n');
}

module.exports = {
  MIN,
  DIA,
  CAMPOS_RISCO,
  lerFormulario,
  slug,
  prioridadeDe,
  filaDe,
  tipoGmudDe,
  notaDe,
  avaliarRisco,
  extrairReferencias,
  lerComando,
  minutosPorDiaUtil,
  minutosNoRelogio,
  prazoFinal,
  formatarData,
  lerDataLocal,
  formatarDuracao,
  descreverPrazo,
  descreverRelogio,
  intervalosDoRotulo,
  primeiraResposta,
  situacaoSla,
  regraDeAprovacao,
  apurarAprovacoes,
  calcularMetricas,
  montarRelatorio,
};
