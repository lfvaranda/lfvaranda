'use strict';

// Camada fina sobre a API do GitHub (octokit do actions/github-script).
// Os módulos de regra recebem este objeto, o que permite testá-los com uma API falsa.

const fs = require('fs');
const path = require('path');

function carregarConfig() {
  const raiz = process.env.GITHUB_WORKSPACE || process.cwd();
  return JSON.parse(fs.readFileSync(path.join(raiz, '.github', 'itsm.config.json'), 'utf8'));
}

function criarApi(github, context) {
  const { owner, repo } = context.repo;
  const base = { owner, repo };
  const api = {
    owner,
    repo,
    async issue(numero) {
      try {
        return (await github.rest.issues.get({ ...base, issue_number: numero })).data;
      } catch (e) {
        if (e.status === 404 || e.status === 410) return null;
        throw e;
      }
    },
    comentarios(numero) {
      return github.paginate(github.rest.issues.listComments, { ...base, issue_number: numero, per_page: 100 });
    },
    eventos(numero) {
      return github.paginate(github.rest.issues.listEvents, { ...base, issue_number: numero, per_page: 100 });
    },
    linhaDoTempo(numero) {
      return github.paginate(github.rest.issues.listEventsForTimeline, { ...base, issue_number: numero, per_page: 100 });
    },
    listar(params) {
      return github.paginate(github.rest.issues.listForRepo, { ...base, per_page: 100, ...params });
    },
    async comentar(numero, corpo) {
      await github.rest.issues.createComment({ ...base, issue_number: numero, body: corpo });
    },
    async adicionarRotulos(numero, rotulos) {
      if (rotulos.length) await github.rest.issues.addLabels({ ...base, issue_number: numero, labels: rotulos });
    },
    async removerRotulo(numero, rotulo) {
      try {
        await github.rest.issues.removeLabel({ ...base, issue_number: numero, name: rotulo });
      } catch (e) {
        if (e.status !== 404) throw e;
      }
    },
    async atualizar(numero, campos) {
      await github.rest.issues.update({ ...base, issue_number: numero, ...campos });
    },
    async criar(campos) {
      return (await github.rest.issues.create({ ...base, ...campos })).data;
    },
    async atribuir(numero, logins) {
      await github.rest.issues.addAssignees({ ...base, issue_number: numero, assignees: logins });
    },
  };
  return api;
}

const nomesDosRotulos = (issue) => (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));

function valorDoPrefixo(rotulos, prefixo) {
  const r = rotulos.find((x) => x.startsWith(prefixo));
  return r ? r.slice(prefixo.length) : null;
}

const tipoDe = (rotulos) => valorDoPrefixo(rotulos, 'tipo:');

// Mantém um único rótulo por prefixo (ex.: "prioridade:"), removendo os demais.
async function definirRotuloExclusivo(api, numero, atuais, prefixo, novo) {
  for (const r of atuais) {
    if (r.startsWith(prefixo) && r !== novo) await api.removerRotulo(numero, r);
  }
  if (novo && !atuais.includes(novo)) await api.adicionarRotulos(numero, [novo]);
}

module.exports = { carregarConfig, criarApi, nomesDosRotulos, valorDoPrefixo, tipoDe, definirRotuloExclusivo };
