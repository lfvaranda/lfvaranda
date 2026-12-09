'use strict';

// Verificação "GMUD aprovada" para pull requests de configuração como código
// (regras de firewall, BIG-IP, scripts de patch). Torne-a obrigatória na proteção da branch.

const L = require('./lib');
const { carregarConfig, criarApi, nomesDosRotulos, valorDoPrefixo, tipoDe } = require('./api');

async function verificar({ api, cfg, corpoPr, agora = new Date() }) {
  const m = /GMUD:\s*#(\d+)/i.exec(corpoPr || '');
  if (!m) return { ok: false, motivo: 'Informe a GMUD no corpo do PR no formato "GMUD: #123".' };
  const numero = Number(m[1]);
  const gmud = await api.issue(numero);
  if (!gmud || gmud.pull_request) return { ok: false, motivo: `#${numero} não é uma issue deste repositório.` };
  const rotulos = nomesDosRotulos(gmud);
  if (tipoDe(rotulos) !== 'gmud') return { ok: false, motivo: `#${numero} não é uma GMUD.` };
  const status = valorDoPrefixo(rotulos, 'gmud:');
  if (status !== 'aprovada') return { ok: false, motivo: `A GMUD #${numero} não está aprovada (status: ${status || 'sem status'}).` };

  if (cfg.gmud.exigirJanelaNoMerge) {
    const campos = L.lerFormulario(gmud.body);
    const inicio = L.lerDataLocal(campos['Início da janela'], cfg);
    const fim = L.lerDataLocal(campos['Fim da janela'], cfg);
    if (!inicio || !fim || +agora < +inicio || +agora > +fim) {
      const janela = inicio && fim ? `${L.formatarData(inicio, cfg)} a ${L.formatarData(fim, cfg)}` : 'sem data válida';
      return { ok: false, motivo: `Fora da janela da GMUD #${numero} (${janela}). Rode a verificação de novo dentro da janela.` };
    }
  }
  return { ok: true, motivo: `GMUD #${numero} aprovada.` };
}

module.exports = async ({ github, context, core }) => {
  const r = await verificar({
    api: criarApi(github, context),
    cfg: carregarConfig(),
    corpoPr: context.payload.pull_request && context.payload.pull_request.body,
  });
  if (r.ok) core.info(r.motivo);
  else core.setFailed(r.motivo);
};
module.exports.verificar = verificar;
