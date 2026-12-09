'use strict';

// Regras de incidente, problema e GMUD disparadas por eventos de issue:
// triagem (abertura/edição), comandos em comentários e verificações no fechamento.

const L = require('./lib');
const { nomesDosRotulos, valorDoPrefixo, tipoDe, definirRotuloExclusivo } = require('./api');

const TIPOS = ['incidente', 'problema', 'gmud'];
const MARCA_REINICIO = '<!-- itsm:aprovacoes-reiniciadas -->';
const RESULTADOS_GMUD = ['sucesso', 'falha', 'rollback'];
const STATUS_PROBLEMA = {
  analise: 'em-analise',
  'em-analise': 'em-analise',
  'erro-conhecido': 'erro-conhecido',
  'aguardando-mudanca': 'aguardando-mudanca',
  resolvido: 'resolvido',
};
const COMANDOS = [
  'ajuda',
  'assumir',
  'aguardando-usuario',
  'aguardando-fornecedor',
  'retomar',
  'prioridade',
  'status',
  'aprovar',
  'rejeitar',
  'implantada',
];

const mencionar = (logins) => [...new Set(logins || [])].map((l) => `@${l}`).join(' ');

function nomeDaFila(slugFila, cfg) {
  const par = Object.entries(cfg.filas || {}).find(([, v]) => v === slugFila);
  return par ? par[0] : slugFila;
}

// ---------- Apoio ----------

async function slaDoIncidente(api, cfg, issue, referencia) {
  const prioridade = valorDoPrefixo(nomesDosRotulos(issue), 'prioridade:');
  if (!prioridade || !cfg.sla[prioridade]) return null;
  const [comentarios, eventos] = await Promise.all([api.comentarios(issue.number), api.eventos(issue.number)]);
  const ref = referencia || new Date();
  const pausas = L.intervalosDoRotulo(eventos, 'status:aguardando-usuario', ref);
  const situacao = L.situacaoSla(
    {
      prioridade,
      abertura: issue.created_at,
      referencia: ref,
      pausas,
      resposta: L.primeiraResposta(issue.user.login, comentarios, eventos),
    },
    cfg,
  );
  return { prioridade, pausas, ...situacao };
}

// Issues de um tipo citadas no corpo/comentários ou que citaram esta issue.
async function vinculados(api, issue, tipoAlvo) {
  const comentarios = await api.comentarios(issue.number);
  const numeros = new Set(
    [issue.body || '', ...comentarios.map((c) => c.body || '')].flatMap((t) => L.extrairReferencias(t)),
  );
  for (const e of await api.linhaDoTempo(issue.number)) {
    if (e.event === 'cross-referenced' && e.source && e.source.issue && !e.source.issue.pull_request) {
      numeros.add(e.source.issue.number);
    }
  }
  numeros.delete(issue.number);
  const achados = [];
  for (const n of numeros) {
    const alvo = await api.issue(n);
    if (alvo && !alvo.pull_request && tipoDe(nomesDosRotulos(alvo)) === tipoAlvo) achados.push(alvo);
  }
  return achados;
}

function tabelaPrazos(abertura, prioridade, cfg) {
  const regra = cfg.sla[prioridade];
  const resposta = L.prazoFinal(abertura, regra.respostaMin, regra.relogio, cfg);
  const solucao = L.prazoFinal(abertura, regra.solucaoMin, regra.relogio, cfg);
  return [
    '| Etapa | Prazo | Vence em |',
    '|---|---|---|',
    `| 1ª resposta | ${L.descreverPrazo(regra.respostaMin, regra.relogio, cfg)} | ${L.formatarData(resposta, cfg)} |`,
    `| Solução ou contorno | ${L.descreverPrazo(regra.solucaoMin, regra.relogio, cfg)} | ${L.formatarData(solucao, cfg)} |`,
    '',
    `Relógio ${L.descreverRelogio(regra.relogio, cfg)}. O status \`status:aguardando-usuario\` pausa o relógio.`,
  ].join('\n');
}

function textoAjuda() {
  return [
    '**Comandos disponíveis** (no início de um comentário):',
    '',
    '| Comando | Onde | Efeito |',
    '|---|---|---|',
    '| `/assumir` | Todos | Atribui a você e marca "em atendimento" |',
    '| `/aguardando-usuario` | Todos | Pausa o relógio do SLA |',
    '| `/aguardando-fornecedor` | Todos | Marca a espera; o relógio continua |',
    '| `/retomar` | Todos | Volta para "em atendimento" |',
    '| `/prioridade P1` a `P4` | Incidente | Muda a prioridade e recalcula os prazos |',
    '| `/status analise`, `erro-conhecido`, `aguardando-mudanca`, `resolvido` | Problema | Avança o ciclo do problema |',
    '| `/aprovar` · `/rejeitar <motivo>` | GMUD | Voto do aprovador do grupo exigido |',
    '| `/implantada sucesso`, `falha` ou `rollback` | GMUD | Registra o resultado e encerra |',
  ].join('\n');
}

function mensagemIncidente(issue, campos, prioridade, fila, cfg) {
  const linhas = [`**Triagem automática — incidente ${prioridade || 'sem prioridade'}**`, ''];
  if (prioridade) linhas.push(tabelaPrazos(issue.created_at, prioridade, cfg), '');
  else linhas.push('Prioridade não identificada. Use `/prioridade P1` a `P4`.', '');
  if (prioridade === 'P1') {
    linhas.push(
      `${mencionar(cfg.responsaveis.coordenador)} incidente crítico aberto. Siga o Modelo 5: comunicação inicial em até 30 min e atualização a cada 30 min. Ao encerrar, um problema é aberto automaticamente.`,
      '',
    );
  }
  if (L.slug(campos.Origem) === 'sentinel' && !campos['Nº do incidente no Sentinel']) {
    linhas.push('Informe o nº do incidente no Sentinel para não contar o mesmo incidente duas vezes.', '');
  }
  if ((cfg.filasExigemGmud || []).includes(fila)) {
    linhas.push(`A fila ${nomeDaFila(fila, cfg)} exige GMUD vinculada: cite a GMUD (#nº) antes de encerrar.`, '');
  }
  linhas.push('Comandos: `/assumir` · `/aguardando-usuario` · `/aguardando-fornecedor` · `/retomar` · `/prioridade P2` · `/ajuda`');
  return linhas.join('\n');
}

function prazoDaAnalise(abertura, campos, cfg) {
  const prioritario = /p1/i.test(campos['Origem do problema'] || '') || L.slug(campos['Prioridade do problema']) === 'alta';
  const dias = prioritario ? cfg.problema.rcaDiasUteisPrioritario : cfg.problema.rcaDiasUteisDemais;
  return { dias, data: L.prazoFinal(abertura, dias * L.minutosPorDiaUtil(cfg), 'util', cfg) };
}

function mensagemProblema(issue, campos, cfg) {
  const prazo = prazoDaAnalise(issue.created_at, campos, cfg);
  return [
    '**Triagem automática — problema**',
    '',
    `Prazo para a análise de causa raiz: ${L.formatarData(prazo.data, cfg)} (${prazo.dias} dias úteis).`,
    '',
    `Ciclo: aberto → em análise → erro conhecido → aguardando mudança → resolvido → encerrado após ${cfg.problema.observacaoDias} dias sem recorrência.`,
    '',
    'Comandos: `/status analise` · `/status erro-conhecido` · `/status aguardando-mudanca` · `/status resolvido`',
  ].join('\n');
}

function confirmacoesPendentes(texto) {
  return String(texto || '')
    .split('\n')
    .map((l) => /^\s*-\s*\[\s\]\s*(.+)$/.exec(l))
    .filter(Boolean)
    .map((m) => m[1].trim());
}

function mensagemGmud(issue, campos, tipoGmud, risco, cfg, agora) {
  const linhas = [`**Triagem automática — GMUD ${tipoGmud || 'sem tipo'}**`, ''];
  if (risco) linhas.push(`Nota de risco: ${risco.total} de 15 (${risco.nivel === 'medio' ? 'médio' : risco.nivel}).`);
  else linhas.push('Avaliação de risco incompleta: preencha os 5 critérios. Até lá, vale a regra de risco alto.');
  linhas.push('');

  const regra = L.regraDeAprovacao(tipoGmud, risco ? risco.nivel : 'alto', cfg);
  if (!regra) linhas.push('Aprovação: mudança padrão, pré-aprovada. Pode executar dentro da janela.');
  else {
    const grupo = cfg.responsaveis[regra.grupo] || [];
    linhas.push(
      `Aprovação: ${regra.quantidade} voto(s) do grupo **${regra.grupo}** (${mencionar(grupo) || 'grupo vazio na configuração'}). Comente \`/aprovar\` ou \`/rejeitar <motivo>\`. O autor não aprova a própria GMUD.`,
    );
  }
  linhas.push('');

  const inicio = L.lerDataLocal(campos['Início da janela'], cfg);
  const fim = L.lerDataLocal(campos['Fim da janela'], cfg);
  const avisos = [];
  if (!inicio || !fim) avisos.push('Janela sem data válida: use o formato dd/mm/aaaa hh:mm.');
  else {
    linhas.push(`Janela: ${L.formatarData(inicio, cfg)} a ${L.formatarData(fim, cfg)}.`, '');
    if (+fim <= +inicio) avisos.push('O fim da janela é anterior ao início.');
    if (tipoGmud !== 'emergencial' && +inicio < +agora) avisos.push('A janela começa no passado.');
    const antecedencia = cfg.gmud.antecedenciaDiasUteis * L.minutosPorDiaUtil(cfg);
    if (tipoGmud === 'normal' && L.minutosNoRelogio(agora, inicio, 'util', cfg) < antecedencia) {
      avisos.push(`GMUD normal pede ${cfg.gmud.antecedenciaDiasUteis} dias úteis de antecedência (Modelo 4).`);
    }
  }
  const pendentes = confirmacoesPendentes(campos['Confirmações']);
  if (pendentes.length) avisos.push(`Confirmações pendentes: ${pendentes.join('; ')}.`);
  if (avisos.length) linhas.push('**Atenção**', '', ...avisos.map((a) => `- ${a}`), '');

  linhas.push('Depois de executar: `/implantada sucesso`, `/implantada falha` ou `/implantada rollback`.');
  return linhas.join('\n');
}

async function criarProblema(api, cfg, dados) {
  const corpo = [
    '### Origem do problema',
    '',
    dados.origem,
    '',
    '### Prioridade do problema',
    '',
    dados.prioridade,
    '',
    '### Fila',
    '',
    dados.fila ? nomeDaFila(dados.fila, cfg) : '_No response_',
    '',
    '### Serviço afetado',
    '',
    dados.servicoTexto || '_No response_',
    '',
    '### Incidentes vinculados',
    '',
    dados.incidentes.map((n) => `#${n}`).join(' '),
    '',
    '### Sintomas observados',
    '',
    dados.sintomas || '_No response_',
  ].join('\n');
  const rotulos = ['tipo:problema', 'problema:aberto', `prioridade-problema:${L.slug(dados.prioridade)}`];
  if (dados.fila) rotulos.push(`fila:${dados.fila}`);
  if (dados.servicoRotulo) rotulos.push(dados.servicoRotulo);
  const problema = await api.criar({ title: dados.titulo, body: corpo, labels: rotulos });
  await api.comentar(problema.number, mensagemProblema(problema, L.lerFormulario(corpo), cfg));
  return problema;
}

// ---------- Triagem: abertura e edição ----------

async function triagem({ api, cfg, issue, acao, mudancas = {}, agora = new Date() }) {
  const rotulos = nomesDosRotulos(issue);
  const tipo = tipoDe(rotulos);
  if (!TIPOS.includes(tipo)) return;
  const n = issue.number;
  const campos = L.lerFormulario(issue.body);
  const exclusivos = [];

  const fila = L.filaDe(campos.Fila, cfg);
  if (fila) exclusivos.push(['fila:', `fila:${fila}`]);
  if (campos['Serviço afetado']) exclusivos.push(['servico:', `servico:${L.slug(campos['Serviço afetado'])}`]);
  if (campos.Origem) exclusivos.push(['origem:', `origem:${L.slug(campos.Origem)}`]);

  const prioridadeAnterior = valorDoPrefixo(rotulos, 'prioridade:');
  let prioridade = null;
  let tipoGmud = null;
  let risco = null;
  if (tipo === 'incidente') {
    prioridade = L.prioridadeDe(campos.Prioridade);
    if (prioridade) exclusivos.push(['prioridade:', `prioridade:${prioridade}`]);
  }
  if (tipo === 'problema') {
    if (campos['Prioridade do problema']) {
      exclusivos.push(['prioridade-problema:', `prioridade-problema:${L.slug(campos['Prioridade do problema'])}`]);
    }
    if (!valorDoPrefixo(rotulos, 'problema:')) exclusivos.push(['problema:', 'problema:aberto']);
  }
  const statusGmud = valorDoPrefixo(rotulos, 'gmud:');
  if (tipo === 'gmud') {
    tipoGmud = L.tipoGmudDe(campos['Tipo de mudança']);
    if (tipoGmud) exclusivos.push(['gmud-tipo:', `gmud-tipo:${tipoGmud}`]);
    risco = L.avaliarRisco(L.CAMPOS_RISCO.map((c) => campos[c]));
    exclusivos.push(['risco:', risco ? `risco:${risco.nivel}` : null]);
    if (!statusGmud) exclusivos.push(['gmud:', tipoGmud === 'padrao' ? 'gmud:aprovada' : 'gmud:em-aprovacao']);
  }

  for (const [prefixo, rotulo] of exclusivos) await definirRotuloExclusivo(api, n, rotulos, prefixo, rotulo);
  if (tipo === 'gmud' && campos['Serviços afetados']) {
    const servicos = campos['Serviços afetados']
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => `servico:${L.slug(s)}`)
      .filter((r) => !rotulos.includes(r));
    await api.adicionarRotulos(n, [...new Set(servicos)]);
  }

  if (acao === 'opened') {
    if (tipo === 'incidente') await api.comentar(n, mensagemIncidente(issue, campos, prioridade, fila, cfg));
    if (tipo === 'problema') await api.comentar(n, mensagemProblema(issue, campos, cfg));
    if (tipo === 'gmud') await api.comentar(n, mensagemGmud(issue, campos, tipoGmud, risco, cfg, agora));
    return;
  }

  if (acao === 'edited' && tipo === 'incidente' && prioridade && prioridadeAnterior && prioridade !== prioridadeAnterior) {
    await api.comentar(n, `**Prioridade alterada de ${prioridadeAnterior} para ${prioridade}.** Novos prazos, contados da abertura:\n\n${tabelaPrazos(issue.created_at, prioridade, cfg)}`);
  }
  // Conteúdo da GMUD mudou depois de aprovada: as aprovações precisam ser renovadas.
  if (acao === 'edited' && tipo === 'gmud' && mudancas.body && statusGmud === 'aprovada' && tipoGmud !== 'padrao') {
    await definirRotuloExclusivo(api, n, rotulos, 'gmud:', 'gmud:em-aprovacao');
    await api.comentar(
      n,
      `${MARCA_REINICIO}\n**GMUD alterada depois da aprovação.** As aprovações anteriores deixam de valer; o grupo aprovador precisa votar de novo.\n\n${mensagemGmud(issue, campos, tipoGmud, risco, cfg, agora)}`,
    );
  }
}

// ---------- Comandos em comentários ----------

async function votarGmud({ api, cfg, issue, rotulos, login, cmd }) {
  const n = issue.number;
  const tipoGmud = valorDoPrefixo(rotulos, 'gmud-tipo:');
  const status = valorDoPrefixo(rotulos, 'gmud:');
  const regra = L.regraDeAprovacao(tipoGmud, valorDoPrefixo(rotulos, 'risco:') || 'alto', cfg);
  if (!regra) return api.comentar(n, 'Mudança padrão: já é pré-aprovada.');
  if (status !== 'em-aprovacao') return api.comentar(n, `Esta GMUD não está em aprovação (status: ${status || 'sem status'}).`);
  const elegiveis = cfg.responsaveis[regra.grupo] || [];
  if (!elegiveis.some((l) => l.toLowerCase() === login.toLowerCase())) {
    return api.comentar(n, `@${login} não faz parte do grupo **${regra.grupo}**; o voto não foi contado.`);
  }
  if (login.toLowerCase() === issue.user.login.toLowerCase()) {
    return api.comentar(n, `@${login} o autor não aprova a própria GMUD.`);
  }
  if (cmd.comando === 'rejeitar' && !cmd.argumento) return api.comentar(n, 'Informe o motivo: `/rejeitar <motivo>`.');

  const comentarios = await api.comentarios(n);
  const reinicios = comentarios.filter((c) => (c.body || '').includes(MARCA_REINICIO)).map((c) => +new Date(c.created_at));
  const desde = reinicios.length ? Math.max(...reinicios) : null;
  const validos = desde ? comentarios.filter((c) => +new Date(c.created_at) > desde) : comentarios;
  const r = L.apurarAprovacoes(validos, { elegiveis, quantidade: regra.quantidade, autor: issue.user.login });

  if (r.rejeicao) {
    await definirRotuloExclusivo(api, n, rotulos, 'gmud:', 'gmud:rejeitada');
    await api.comentar(n, `**GMUD rejeitada** por @${r.rejeicao.login}: ${r.rejeicao.motivo}`);
    await api.atualizar(n, { state: 'closed', state_reason: 'not_planned' });
  } else if (r.aprovada) {
    await definirRotuloExclusivo(api, n, rotulos, 'gmud:', 'gmud:aprovada');
    await api.comentar(n, `**GMUD aprovada** por ${mencionar(r.aprovadores)}. Execute dentro da janela e registre o resultado com \`/implantada\`.`);
  } else {
    await api.comentar(n, `Aprovações: ${r.aprovadores.length} de ${regra.quantidade} (${mencionar(r.aprovadores)}).`);
  }
  return undefined;
}

async function comandos({ api, cfg, issue, comentario }) {
  if (!comentario || (comentario.user && comentario.user.type === 'Bot')) return;
  const cmd = L.lerComando(comentario.body);
  if (!cmd || !COMANDOS.includes(cmd.comando)) return;
  const n = issue.number;
  const login = comentario.user.login;
  if (!['OWNER', 'MEMBER', 'COLLABORATOR'].includes(comentario.author_association)) {
    await api.comentar(n, `@${login} os comandos são aceitos só de membros da organização e colaboradores do repositório.`);
    return;
  }
  const rotulos = nomesDosRotulos(issue);
  const tipo = tipoDe(rotulos);
  const exigir = async (tipoEsperado) => {
    if (tipo === tipoEsperado) return true;
    await api.comentar(n, `O comando \`/${cmd.comando}\` vale só para ${tipoEsperado === 'gmud' ? 'GMUD' : tipoEsperado}.`);
    return false;
  };

  switch (cmd.comando) {
    case 'ajuda':
      await api.comentar(n, textoAjuda());
      break;
    case 'assumir':
      await api.atribuir(n, [login]);
      await definirRotuloExclusivo(api, n, rotulos, 'status:', 'status:em-atendimento');
      break;
    case 'aguardando-usuario':
      await definirRotuloExclusivo(api, n, rotulos, 'status:', 'status:aguardando-usuario');
      await api.comentar(n, 'Relógio do SLA pausado. Use `/retomar` quando o usuário responder.');
      break;
    case 'aguardando-fornecedor':
      await definirRotuloExclusivo(api, n, rotulos, 'status:', 'status:aguardando-fornecedor');
      await api.comentar(n, 'Aguardando fornecedor: o relógio do SLA continua correndo (Modelo 1). Acione o escalonamento do contrato se o prazo dele vencer.');
      break;
    case 'retomar':
      await definirRotuloExclusivo(api, n, rotulos, 'status:', 'status:em-atendimento');
      break;
    case 'prioridade': {
      if (!(await exigir('incidente'))) break;
      const p = L.prioridadeDe(cmd.argumento);
      if (!p) {
        await api.comentar(n, 'Use `/prioridade P1`, `P2`, `P3` ou `P4`.');
        break;
      }
      const anterior = valorDoPrefixo(rotulos, 'prioridade:');
      await definirRotuloExclusivo(api, n, rotulos, 'prioridade:', `prioridade:${p}`);
      await api.comentar(n, `**Prioridade alterada de ${anterior || 'nenhuma'} para ${p}** por @${login}. Novos prazos, contados da abertura:\n\n${tabelaPrazos(issue.created_at, p, cfg)}`);
      if (p === 'P1' && anterior !== 'P1') await api.comentar(n, `${mencionar(cfg.responsaveis.coordenador)} incidente elevado para P1. Siga o Modelo 5.`);
      break;
    }
    case 'status': {
      if (!(await exigir('problema'))) break;
      const novo = STATUS_PROBLEMA[L.slug(cmd.argumento)];
      if (!novo) {
        await api.comentar(n, 'Use `/status analise`, `/status erro-conhecido`, `/status aguardando-mudanca` ou `/status resolvido`.');
        break;
      }
      await definirRotuloExclusivo(api, n, rotulos, 'problema:', `problema:${novo}`);
      const campos = L.lerFormulario(issue.body);
      const avisos = [];
      if (['erro-conhecido', 'resolvido'].includes(novo) && !campos['Causa raiz confirmada']) avisos.push('preencha "Causa raiz confirmada" no formulário');
      if (novo === 'erro-conhecido' && !campos['Contorno e artigo da base de conhecimento']) avisos.push('publique o contorno e cite o artigo da base de conhecimento');
      if (novo === 'resolvido' && !(await vinculados(api, issue, 'gmud')).length) avisos.push('cite a GMUD (#nº) que implantou a solução');
      let texto = `Problema movido para **${novo}**.`;
      if (novo === 'resolvido') {
        const fim = new Date(Date.now() + cfg.problema.observacaoDias * L.DIA);
        texto += ` Começam ${cfg.problema.observacaoDias} dias de observação: se nenhum incidente novo citar este problema até ${L.formatarData(fim, cfg).slice(0, 10)}, ele é encerrado automaticamente.`;
      }
      if (avisos.length) texto += `\n\nPendências: ${avisos.join('; ')}.`;
      await api.comentar(n, texto);
      break;
    }
    case 'aprovar':
    case 'rejeitar':
      if (await exigir('gmud')) await votarGmud({ api, cfg, issue, rotulos, login, cmd });
      break;
    case 'implantada': {
      if (!(await exigir('gmud'))) break;
      const resultado = L.slug(cmd.argumento);
      if (!RESULTADOS_GMUD.includes(resultado)) {
        await api.comentar(n, 'Use `/implantada sucesso`, `/implantada falha` ou `/implantada rollback`.');
        break;
      }
      const status = valorDoPrefixo(rotulos, 'gmud:');
      if (status !== 'aprovada') {
        await api.comentar(n, `Só uma GMUD aprovada pode ser marcada como implantada (status atual: ${status || 'sem status'}).`);
        break;
      }
      await definirRotuloExclusivo(api, n, rotulos, 'gmud:', `gmud:${resultado}`);
      let texto = `**GMUD encerrada com resultado: ${resultado}** (registrado por @${login}).`;
      if (resultado !== 'sucesso') texto += '\n\nRegistre as lições aprendidas. Se houve impacto para usuários, abra um incidente citando esta GMUD.';
      await api.comentar(n, texto);
      await api.atualizar(n, { state: 'closed', state_reason: 'completed' });
      break;
    }
    default:
      break;
  }
}

// ---------- Fechamento e reabertura ----------

async function aoFechar({ api, cfg, issue }) {
  if (issue.state_reason === 'not_planned') return; // cancelado ou duplicado
  const rotulos = nomesDosRotulos(issue);
  const tipo = tipoDe(rotulos);
  if (!TIPOS.includes(tipo)) return;
  const n = issue.number;

  if (tipo === 'gmud') {
    const status = valorDoPrefixo(rotulos, 'gmud:');
    if (![...RESULTADOS_GMUD, 'rejeitada'].includes(status)) {
      await api.atualizar(n, { state: 'open' });
      await api.comentar(n, 'GMUD reaberta: registre o resultado com `/implantada sucesso`, `/implantada falha` ou `/implantada rollback`. Para cancelar, feche como "not planned".');
    }
    return;
  }

  const fila = valorDoPrefixo(rotulos, 'fila:');
  if ((cfg.filasExigemGmud || []).includes(fila) && !(await vinculados(api, issue, 'gmud')).length) {
    await api.atualizar(n, { state: 'open' });
    await api.comentar(n, `Chamado reaberto: a fila ${nomeDaFila(fila, cfg)} exige GMUD vinculada. Cite a GMUD (#nº) em um comentário e encerre de novo.`);
    return;
  }

  if (tipo !== 'incidente') return;
  const sla = await slaDoIncidente(api, cfg, issue, issue.closed_at || new Date());
  if (sla) {
    await definirRotuloExclusivo(api, n, rotulos, 'sla:', sla.estado === 'violado' ? 'sla:violado' : 'sla:cumprido');
    const pausado = sla.pausas.reduce((s, [i, f]) => s + L.minutosNoRelogio(i, f, sla.regra.relogio, cfg), 0);
    const resposta =
      sla.respostaMin === null
        ? 'sem registro'
        : `${L.formatarDuracao(sla.respostaMin)} — ${sla.respostaNoPrazo ? 'no prazo' : 'fora do prazo'}`;
    await api.comentar(
      n,
      [
        `**SLA no encerramento (${sla.prioridade})**`,
        '',
        '| Etapa | Realizado | Prazo |',
        '|---|---|---|',
        `| 1ª resposta | ${resposta} | ${L.descreverPrazo(sla.regra.respostaMin, sla.regra.relogio, cfg)} |`,
        `| Solução | ${L.formatarDuracao(sla.decorrido)} — ${sla.estado === 'violado' ? 'fora do prazo' : 'no prazo'} | ${L.descreverPrazo(sla.regra.solucaoMin, sla.regra.relogio, cfg)} |`,
        '',
        `Tempo pausado aguardando o usuário: ${L.formatarDuracao(pausado)}.`,
      ].join('\n'),
    );
  }

  if (valorDoPrefixo(rotulos, 'prioridade:') === 'P1' && !(await vinculados(api, issue, 'problema')).length) {
    const campos = L.lerFormulario(issue.body);
    const problema = await criarProblema(api, cfg, {
      titulo: `[PRB] Causa raiz do incidente #${n}: ${issue.title.replace(/^\[INC\]\s*/i, '')}`,
      origem: 'Incidente P1',
      prioridade: 'Alta',
      fila,
      servicoTexto: campos['Serviço afetado'],
      servicoRotulo: valorDoPrefixo(rotulos, 'servico:') ? `servico:${valorDoPrefixo(rotulos, 'servico:')}` : null,
      incidentes: [n],
      sintomas: campos['O que está acontecendo'],
    });
    await api.comentar(n, `Problema #${problema.number} aberto automaticamente: todo P1 gera análise de causa raiz (Modelo 6).`);
  }
}

async function aoReabrir({ api, issue }) {
  const rotulos = nomesDosRotulos(issue);
  if (tipoDe(rotulos) !== 'incidente') return;
  for (const r of ['sla:cumprido', 'sla:violado']) if (rotulos.includes(r)) await api.removerRotulo(issue.number, r);
}

module.exports = {
  MARCA_REINICIO,
  mencionar,
  slaDoIncidente,
  vinculados,
  criarProblema,
  mensagemProblema,
  triagem,
  comandos,
  aoFechar,
  aoReabrir,
};
