// API do GitHub em memória, com a mesma interface de .github/scripts/api.js.
// Registra rótulos, comentários, eventos e referências cruzadas com um relógio controlável.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { extrairReferencias } = require('../.github/scripts/lib.js');

const BOT = { login: 'github-actions[bot]', type: 'Bot' };

export function criarFake(agoraInicial) {
  let relogio = +new Date(agoraInicial);
  let proximo = 1;
  const issues = new Map();

  const carimbo = () => {
    relogio += 1000; // 1 s por ação para manter a ordem dos eventos
    return new Date(relogio).toISOString();
  };
  const obter = (n) => {
    const i = issues.get(n);
    if (!i) throw Object.assign(new Error(`issue #${n} inexistente`), { status: 404 });
    return i;
  };
  const evento = (i, dados) => {
    const e = { created_at: carimbo(), ...dados };
    i._eventos.push(e);
    i.updated_at = e.created_at;
    return e;
  };
  const registrarReferencias = (origem, texto, quando) => {
    for (const n of extrairReferencias(texto)) {
      const alvo = issues.get(n);
      if (alvo && alvo !== origem) alvo._linha.push({ event: 'cross-referenced', created_at: quando, source: { issue: origem } });
    }
  };

  function novaIssue({ titulo, corpo = '', rotulos = [], autor = 'analista' }) {
    const quando = carimbo();
    const i = {
      number: proximo++,
      title: titulo,
      body: corpo,
      labels: rotulos.map((name) => ({ name })),
      state: 'open',
      state_reason: null,
      created_at: quando,
      updated_at: quando,
      closed_at: null,
      user: typeof autor === 'string' ? { login: autor, type: 'User' } : autor,
      assignees: [],
      _comentarios: [],
      _eventos: [],
      _linha: [],
    };
    issues.set(i.number, i);
    for (const name of rotulos) i._eventos.push({ event: 'labeled', label: { name }, created_at: quando });
    registrarReferencias(i, corpo, quando);
    return i;
  }

  function comentarComo(n, user, corpo, associacao = 'MEMBER') {
    const i = obter(n);
    const c = { body: corpo, user, author_association: associacao, created_at: carimbo() };
    i._comentarios.push(c);
    i.updated_at = c.created_at;
    registrarReferencias(i, corpo, c.created_at);
    return c;
  }

  const api = {
    owner: 'org',
    repo: 'ti-chamados',
    async issue(n) {
      return issues.get(n) || null;
    },
    async comentarios(n) {
      return [...obter(n)._comentarios];
    },
    async eventos(n) {
      return [...obter(n)._eventos];
    },
    async linhaDoTempo(n) {
      return [...obter(n)._linha];
    },
    async listar({ state = 'open', labels, since } = {}) {
      const exigidos = labels ? labels.split(',').map((s) => s.trim()) : [];
      return [...issues.values()].filter((i) => {
        if (state !== 'all' && i.state !== state) return false;
        const nomes = i.labels.map((l) => l.name);
        if (!exigidos.every((r) => nomes.includes(r))) return false;
        if (since && +new Date(i.updated_at) < +new Date(since)) return false;
        return true;
      });
    },
    async comentar(n, corpo) {
      comentarComo(n, BOT, corpo, 'NONE');
    },
    async adicionarRotulos(n, rotulos) {
      const i = obter(n);
      for (const name of rotulos) {
        if (i.labels.some((l) => l.name === name)) continue;
        i.labels.push({ name });
        evento(i, { event: 'labeled', label: { name } });
      }
    },
    async removerRotulo(n, name) {
      const i = obter(n);
      if (!i.labels.some((l) => l.name === name)) return;
      i.labels = i.labels.filter((l) => l.name !== name);
      evento(i, { event: 'unlabeled', label: { name } });
    },
    async atualizar(n, campos) {
      const i = obter(n);
      if (campos.body !== undefined) i.body = campos.body;
      if (campos.state === 'closed' && i.state !== 'closed') {
        i.state = 'closed';
        i.state_reason = campos.state_reason || 'completed';
        i.closed_at = evento(i, { event: 'closed' }).created_at;
      } else if (campos.state === 'open' && i.state !== 'open') {
        i.state = 'open';
        i.state_reason = 'reopened';
        i.closed_at = null;
        evento(i, { event: 'reopened' });
      }
    },
    async criar({ title, body, labels }) {
      return novaIssue({ titulo: title, corpo: body, rotulos: labels || [], autor: BOT });
    },
    async atribuir(n, logins) {
      const i = obter(n);
      for (const login of logins) {
        if (i.assignees.some((a) => a.login === login)) continue;
        i.assignees.push({ login });
        evento(i, { event: 'assigned', assignee: { login } });
      }
    },
  };

  return {
    api,
    issues,
    novaIssue,
    comentarComo,
    definirAgora(data) {
      relogio = +new Date(data);
    },
    agora: () => new Date(relogio),
    fecharComoHumano(n, motivo = 'completed') {
      const i = obter(n);
      i.state = 'closed';
      i.state_reason = motivo;
      i.closed_at = evento(i, { event: 'closed' }).created_at;
      return i;
    },
    editarCorpo(n, corpo) {
      const i = obter(n);
      i.body = corpo;
      i.updated_at = carimbo();
      registrarReferencias(i, corpo, i.updated_at);
      return i;
    },
  };
}

export const rotulosDe = (issue) => issue.labels.map((l) => l.name).sort();
export const comentariosDe = (issue) => issue._comentarios.map((c) => c.body);
export const ultimoComentario = (issue) => issue._comentarios.at(-1)?.body || '';

// Monta o corpo no mesmo formato que o GitHub grava a partir de um issue form.
export function corpoDeFormulario(campos) {
  return Object.entries(campos)
    .map(([titulo, valor]) => `### ${titulo}\n\n${valor === '' || valor === undefined ? '_No response_' : valor}`)
    .join('\n\n');
}
