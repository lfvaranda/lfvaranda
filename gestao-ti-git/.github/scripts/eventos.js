'use strict';

// Ponto de entrada do workflow "ITSM - chamados": encaminha cada evento de issue.

const { carregarConfig, criarApi } = require('./api');
const { triagem, comandos, aoFechar, aoReabrir } = require('./chamados');

module.exports = async ({ github, context, core }) => {
  const { eventName, payload } = context;
  if (!payload.issue || payload.issue.pull_request) return;
  const cfg = carregarConfig();
  const api = criarApi(github, context);
  const issue = payload.issue;

  if (eventName === 'issues') {
    if (payload.action === 'opened' || payload.action === 'edited') {
      await triagem({ api, cfg, issue, acao: payload.action, mudancas: payload.changes || {} });
    } else if (payload.action === 'closed') {
      await aoFechar({ api, cfg, issue });
    } else if (payload.action === 'reopened') {
      await aoReabrir({ api, cfg, issue });
    }
  } else if (eventName === 'issue_comment' && payload.action === 'created') {
    await comandos({ api, cfg, issue, comentario: payload.comment });
  }
  core.info(`Evento ${eventName}/${payload.action} processado para #${issue.number}.`);
};
