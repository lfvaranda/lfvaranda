'use strict';

// Cria ou atualiza os rótulos definidos em .github/labels.json.

const fs = require('fs');
const path = require('path');

module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo;
  const arquivo = path.join(process.env.GITHUB_WORKSPACE || process.cwd(), '.github', 'labels.json');
  const rotulos = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  let criados = 0;
  let atualizados = 0;
  for (const r of rotulos) {
    try {
      await github.rest.issues.updateLabel({ owner, repo, name: r.name, color: r.color, description: r.description });
      atualizados += 1;
    } catch (e) {
      if (e.status !== 404) throw e;
      await github.rest.issues.createLabel({ owner, repo, name: r.name, color: r.color, description: r.description });
      criados += 1;
    }
  }
  core.info(`Rótulos criados: ${criados}; atualizados: ${atualizados}.`);
};
