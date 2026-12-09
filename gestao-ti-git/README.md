# Chamados de TI no GitHub: incidente, problema e GMUD

Kit para operar os três processos de ITSM em um repositório do GitHub. Usa **issue forms** como formulários de abertura, **rótulos** como estado e **GitHub Actions** para triagem, SLA, aprovações, recorrência e relatório. Não tem servidor nem dependências: o código roda no `actions/github-script`.

As regras seguem o documento **Modelos de Documentos e Relatórios — Coordenação de TI** (Modelos 1, 2, 4, 5, 6, 10 e 13).

> **Esta pasta é um modelo.** Os formulários e workflows só funcionam na raiz `.github/` de um repositório. Copie o conteúdo desta pasta para um repositório dedicado (veja [Instalação](#instalação)).

## O que vem no kit

```
.github/
├── ISSUE_TEMPLATE/
│   ├── 1-incidente.yml        formulário de incidente (prioridade, fila, serviço, origem, nº Sentinel…)
│   ├── 2-problema.yml         formulário de problema (Ishikawa, 5 porquês, causa raiz, erro conhecido)
│   ├── 3-gmud.yml             formulário de GMUD (tipo, janela, 5 critérios de risco, rollback…)
│   └── config.yml             desliga a issue em branco: todo chamado passa por um formulário
├── workflows/
│   ├── itsm-chamados.yml      triagem, comandos e regras de fechamento (a cada evento)
│   ├── itsm-varredura.yml     SLA a cada 30 min; recorrência e encerramento de problemas 1×/dia
│   ├── itsm-relatorio.yml     relatório semanal (segunda, 08:07)
│   ├── itsm-gmud-pr.yml       PR de configuração só passa com GMUD aprovada
│   └── itsm-configurar.yml    cria os rótulos (rodar uma vez)
├── scripts/                   regras em JavaScript (lib.js tem as funções puras)
├── itsm.config.json           SLA, expediente, feriados, aprovadores, filas
├── labels.json                rótulos com cores e descrições
└── pull_request_template.md   começa com "GMUD: #"
testes/                        testes automatizados (node --test), sem dependências
```

## Como funciona

### Incidente

1. Alguém da TI abre a issue pelo formulário **Incidente**: prioridade, fila, serviço, origem.
2. A triagem automática:
   - aplica os rótulos `prioridade:`, `fila:`, `servico:` e `origem:`;
   - comenta os prazos de 1ª resposta e de solução, já com data e hora de vencimento.
3. Avisos da triagem:
   - **P1**: menciona a coordenação e lembra o rito do Modelo 5 (comunicação em 30 min).
   - **Origem Sentinel sem nº do incidente**: pede o número, para não contar o mesmo incidente duas vezes.
   - **Fila GCV**: avisa que o chamado precisa de GMUD vinculada.
4. A equipe trabalha com comandos (`/assumir`, `/aguardando-usuario`, `/retomar`…). O primeiro destes conta como 1ª resposta, o que vier antes:
   - um comentário de alguém que não é o autor;
   - uma atribuição;
   - o status "em atendimento".
5. A cada 30 minutos, a varredura recalcula o SLA dos incidentes abertos:
   - a partir de **75% do prazo**, aplica `sla:em-risco` e avisa o responsável;
   - **ao estourar**, aplica `sla:violado` e avisa o responsável e a coordenação (escalonamento do Modelo 2).
6. Ao encerrar:
   - o bot registra o SLA realizado (1ª resposta, solução e tempo pausado) e aplica `sla:cumprido` ou `sla:violado`;
   - todo **P1** gera um problema automaticamente, se ainda não houver um vinculado.

**Relógio do SLA** (Modelo 1):

| Prioridade | 1ª resposta | Solução | Relógio |
|---|---|---|---|
| P1 | 15 min | 4 h | corrido (24×7) |
| P2 | 30 min úteis | 8 h úteis | útil |
| P3 | 2 h úteis | 2 dias úteis | útil |
| P4 | 1 dia útil (10 h) | 5 dias úteis | útil |

- O relógio útil conta de segunda a sexta, das 08:00 às 18:00 (horário de Brasília), sem os feriados da configuração.
- `status:aguardando-usuario` **pausa** o relógio.
- `status:aguardando-fornecedor` **não pausa**: o atraso do fornecedor é risco da TI, cobrado pelo contrato de apoio.
- Mudar a prioridade recalcula os prazos a partir da abertura.

### Problema

- **Como nasce:** pelo formulário **Problema**, ou automaticamente em dois casos:
  - ao encerrar um incidente P1;
  - quando a varredura diária encontra **3 incidentes do mesmo serviço em 30 dias** sem problema aberto.
- **Ciclo** (comando `/status`): aberto → em análise → erro conhecido → aguardando mudança → resolvido.
- **Prazo da análise de causa raiz:** 5 dias úteis para problema prioritário (alta ou vindo de P1); 15 para os demais.
- **Pendências cobradas pelo bot:**
  - causa raiz preenchida, ao virar erro conhecido ou resolvido;
  - artigo da base de conhecimento (Modelo 7), ao virar erro conhecido;
  - GMUD citada, ao virar resolvido.
- **Depois de resolvido**, começam 30 dias de observação:
  - se um incidente novo citar o problema nesse período, ele volta para análise;
  - se ninguém citar, o problema é encerrado automaticamente.

### GMUD

- **Formulário:** tipo (padrão, normal ou emergencial), janela, plano de implantação, validação, rollback e os **5 critérios de risco** do Modelo 4, de 1 a 3 pontos cada.
- **Risco:** a nota soma de 5 a 15.

| Tipo / risco | Quem aprova | Votos |
|---|---|---|
| Padrão | pré-aprovada | — |
| Normal, risco baixo (5–7) | `changeManager` | 1 |
| Normal, risco médio (8–11) | `cab` | 2 |
| Normal, risco alto (12–15) ou risco incompleto | `cab` | 3 |
| Emergencial | `ecab` | 1 |

**Aprovação**
- Cada voto é um comentário `/aprovar` ou `/rejeitar <motivo>`, e só conta para quem está no grupo definido em `itsm.config.json`.
- O autor não aprova a própria GMUD. Uma rejeição encerra a GMUD como "not planned".
- **Editar o conteúdo de uma GMUD já aprovada** devolve a GMUD para aprovação e invalida os votos anteriores. Editar só o título não.

**Avisos na abertura**
- janela sem data válida, ou com o fim antes do início;
- janela no passado (exceto emergencial);
- menos de 5 dias úteis de antecedência (normal);
- confirmações não marcadas.

**Encerramento**
- `/implantada sucesso`, `/implantada falha` ou `/implantada rollback` registra o resultado e fecha a issue.
- Uma GMUD fechada sem resultado é reaberta. Para cancelar, feche como "not planned".

**Configuração como código.** Se as regras de firewall, BIG-IP ou scripts de patch ficam em um repositório, o workflow `itsm-gmud-pr.yml`:
- exige `GMUD: #nº` no corpo do PR;
- reprova o PR se a GMUD citada não estiver aprovada.

Com `"exigirJanelaNoMerge": true`, ele também reprova fora da janela da GMUD.

### Filas especializadas (Modelo 13)

| Fila | Regra |
|---|---|
| SOC | Origem "Sentinel" com o nº do incidente do Sentinel: a contagem oficial é pelo nº do Sentinel; ações derivadas (bloqueio no firewall, por exemplo) citam o chamado pai. |
| GCV | Não encerra sem GMUD vinculada: o bot reabre o chamado. Um chamado por ciclo ou CVE, não por máquina. |
| Borda, Firewall, BIG-IP | Filas próprias com rótulo `fila:`; mudanças de regra passam por GMUD e, se versionadas, pela verificação do PR. |

Quais filas exigem GMUD fica em `filasExigemGmud` na configuração.

## Instalação

1. **Crie um repositório privado** na organização, por exemplo `ti-chamados`.
2. **Copie o conteúdo desta pasta para a raiz**, incluindo a pasta oculta `.github`:
   ```bash
   git clone https://github.com/<org>/ti-chamados.git
   cp -r gestao-ti-git/. ti-chamados/
   cd ti-chamados && git add . && git commit -m "Kit de chamados de TI" && git push
   ```
   Os formulários só aparecem quando estão na branch padrão.
3. **Edite `.github/itsm.config.json`:**
   - `responsaveis`: troque os logins de exemplo (`usuario-coordenador`, `usuario-infra`…) pelos logins reais do GitHub;
   - `feriados`: a lista traz só os feriados nacionais de data fixa. Inclua os móveis (Carnaval, Sexta-feira Santa, Corpus Christi), os estaduais, os municipais e as emendas;
   - `expediente`, `sla`, `metaSla` e `filas`, se forem diferentes do padrão.
4. **Crie os rótulos:** em Actions → **ITSM - configurar rótulos** → *Run workflow*. Rode de novo sempre que alterar `labels.json`.
5. **Dê acesso às equipes:**
   - a TI precisa do papel **Write** (ou de ser membro da organização) para usar os comandos;
   - aprovadores de GMUD precisam estar em `responsaveis`.
6. **Opcional — proteção da branch:** se o repositório também guarda configuração como código, exija a verificação **gmud-aprovada** em Settings → Branches.
   - Depois que a GMUD for aprovada, rode a verificação de novo ("Re-run jobs") ou edite o PR.
7. **Opcional — quadro:** crie um GitHub Project com o repositório, agrupado por `fila:` ou `prioridade:`, para a visão de fila do dia a dia.
8. **Teste:** abra um incidente P3 de teste, comente `/assumir` e feche. O bot deve comentar o SLA realizado.

## Comandos

Comente no início de uma linha. Só valem de membros da organização e colaboradores do repositório.

| Comando | Onde | Efeito |
|---|---|---|
| `/ajuda` | Todos | Lista os comandos |
| `/assumir` | Todos | Atribui a você e marca `status:em-atendimento` |
| `/aguardando-usuario` | Todos | Pausa o relógio do SLA |
| `/aguardando-fornecedor` | Todos | Marca a espera; o relógio continua |
| `/retomar` | Todos | Volta para "em atendimento" |
| `/prioridade P1`…`P4` | Incidente | Muda a prioridade e recalcula os prazos; P1 avisa a coordenação |
| `/status analise` · `erro-conhecido` · `aguardando-mudanca` · `resolvido` | Problema | Avança o ciclo |
| `/aprovar` · `/rejeitar <motivo>` | GMUD | Voto do grupo aprovador |
| `/implantada sucesso` · `falha` · `rollback` | GMUD | Registra o resultado e encerra |

Para vincular chamados, cite o número (`#123`) no formulário ou em um comentário. O GitHub registra a referência nos dois lados, e as regras usam esse vínculo: problema do P1, GMUD do GCV e recorrência de problema.

## Rótulos

| Prefixo | Valores | Quem aplica |
|---|---|---|
| `tipo:` | incidente, problema, gmud, relatorio | formulário |
| `status:` | triagem, em-atendimento, aguardando-usuario, aguardando-fornecedor | formulário e comandos |
| `prioridade:` | P1 a P4 | triagem e `/prioridade` |
| `sla:` | em-risco, violado, cumprido | varredura e fechamento |
| `fila:` | service-desk, n2, infraestrutura, sistemas, soc, gcv, borda, firewall, big | triagem |
| `servico:` | erp, e-mail-e-teams, vpn, … | triagem |
| `origem:` | portal, e-mail, telefone, sentinel, monitoramento, defender | triagem |
| `problema:` | aberto, em-analise, erro-conhecido, aguardando-mudanca, resolvido | triagem e `/status` |
| `prioridade-problema:` | alta, media, baixa | triagem |
| `gmud:` | em-aprovacao, aprovada, rejeitada, sucesso, falha, rollback | triagem e votos |
| `gmud-tipo:` | padrao, normal, emergencial | triagem |
| `risco:` | baixo, medio, alto | triagem |

Cada prefixo tem um único valor por issue: o bot remove o anterior ao aplicar o novo. Filtros úteis na busca de issues:
- `is:open label:sla:violado`: incidentes com SLA estourado;
- `is:open label:gmud:em-aprovacao`: fila do CAB;
- `label:fila:gcv is:closed closed:>2027-03-01`: entregas do GCV.

## Automações

| Workflow | Quando | O que faz |
|---|---|---|
| ITSM - chamados | Abertura, edição, fechamento e reabertura de issue; novo comentário | Triagem, comandos, SLA final, problema do P1, GMUD obrigatória no GCV |
| ITSM - varredura | A cada 30 min; diária às 07:07 | SLA em risco ou violado; diária: recorrência e encerramento de problemas observados |
| ITSM - relatório semanal | Segunda, 08:07 | Issue `tipo:relatorio` com volume por fila, SLA por prioridade, reabertura, problemas e GMUDs (Modelo 10) |
| ITSM - GMUD do PR | PR aberto ou editado | Verificação `gmud-aprovada` |
| ITSM - configurar rótulos | Manual | Cria ou atualiza os rótulos |

Os horários são de Brasília. No cron, que usa UTC, eles aparecem como `7 10 * * *` e `7 11 * * 1`.

## Integração com Sentinel e Defender

Chamados do SOC e do GCV podem nascer sem digitação. Basta uma automação criar a issue **no mesmo formato do formulário**: cabeçalhos `### Campo` e o valor abaixo de cada um. A triagem roda normalmente.

**SOC (Sentinel):**
1. Crie uma regra de automação que dispare um playbook (Logic App) na criação do incidente.
2. No playbook, use uma ação HTTP com `POST https://api.github.com/repos/<org>/ti-chamados/issues`.
3. Autentique com um **GitHub App** ou um token fine-grained com permissão *Issues: write* no repositório, guardado no Key Vault.
4. Não use o `GITHUB_TOKEN`: issues criadas por ele não disparam a triagem.

```json
{
  "title": "[INC] Sentinel 4821 — Login suspeito de país incomum",
  "labels": ["tipo:incidente", "status:triagem"],
  "body": "### Prioridade\n\nP2 — Alto: serviço degradado ou parado para um setor\n\n### Fila\n\nSOC\n\n### Serviço afetado\n\nSegurança (Sentinel e Defender)\n\n### Origem\n\nSentinel\n\n### Nº do incidente no Sentinel\n\n4821\n\n### O que está acontecendo\n\n<descrição e link do incidente no portal>"
}
```

- Os valores de Prioridade, Fila, Serviço e Origem precisam ser iguais às opções do formulário.
- **Sugestão de mapeamento de severidade:** High → P2, Medium → P3, Low/Informational → P4. O analista eleva para P1 com `/prioridade P1`.
- Grave o número da issue em um comentário do incidente no Sentinel para ter rastreabilidade nos dois lados.

**GCV (Defender TVM e Patch Tuesday):**
- Um playbook ou script agendado consulta `DeviceTvmSoftwareVulnerabilities`.
- Ele cria **um chamado por ciclo ou por CVE crítica**, nunca um por máquina, com Fila `GCV`, Origem `Defender` e a lista de ativos no corpo.
- A GMUD do ciclo cita o chamado (`Chamado de origem: #nº`). Assim o chamado pode ser encerrado.

## Testes

Para rodar os testes, use Node.js 20 ou mais recente:

```bash
node --test testes/*.test.mjs
```

- **`lib.test.mjs`:** funções puras:
  - leitura do formulário;
  - relógio útil com feriado;
  - prazos e SLA com pausas;
  - risco;
  - votos.
- **`fluxos.test.mjs`:** cenários completos sobre uma API do GitHub em memória (`fake-github.mjs`):
  - triagem;
  - SLA em risco e violado;
  - pausa;
  - P1 gerando problema;
  - GCV sem GMUD;
  - aprovação com reaprovação após edição;
  - recorrência;
  - encerramento de problema;
  - relatório;
  - verificação de PR.

## Limitações

- **Contas no GitHub.** Quem abre e atende chamados precisa de conta e acesso ao repositório. O modelo serve bem às filas internas da TI. O usuário final continua pelo canal do Service Desk, e o N1 registra a issue.
- **Minutos de Actions.**
  - Em repositório privado, a varredura a cada 30 min consome cerca de 1.440 min/mês, porque cada execução arredonda para 1 min. Os eventos de issue somam um pouco mais.
  - Compare com a cota do plano. Se precisar, troque para `0 * * * *` (de hora em hora); o SLA é sempre recalculado do zero, então nada se perde.
- **Agendamentos.** Rodam só na branch padrão e podem atrasar alguns minutos nos horários de pico do GitHub.
- **Ações do bot não disparam outros workflows.** É uma regra do GitHub para o `GITHUB_TOKEN`. Por isso o bot já aplica os rótulos e o comentário de triagem quando cria um problema.
- **Auditoria dos votos.**
  - O voto vem do autor do comentário. Quem tem escrita pode editar comentários alheios, e o GitHub guarda o histórico da edição.
  - Para auditoria forte, restrinja o papel de escrita ou complemente com GitHub Environments com revisores obrigatórios no pipeline de implantação.
- **Sem CMDB.** Serviços são uma lista no formulário e um rótulo `servico:`. Para incluir um serviço, edite os formulários e o `labels.json`, depois rode "configurar rótulos".
- **Corpo do formulário.** As regras leem os cabeçalhos `### Campo`. Ao editar uma issue à mão, mantenha os cabeçalhos.

## Personalização rápida

| Quero… | Altere |
|---|---|
| Outro prazo de SLA ou relógio | `sla` em `itsm.config.json` |
| Alerta antes ou depois de 75% | `alertaRiscoPercentual` |
| Outros aprovadores ou quantidade de votos | `responsaveis` e `aprovacoes` |
| Nova fila | opção em `Fila` nos formulários + `filas` na configuração + rótulo em `labels.json` |
| Outra regra de recorrência | `recorrencia` (incidentes e dias) |
| Observação de problema mais curta | `problema.observacaoDias` |
