# Lab de migração de PKI: AD CS Windows Server 2016 → 2022

Este kit monta um laboratório que reproduz a PKI atual: uma **root offline** e **duas emissoras enterprise**. Nele você ensaia a migração para servidores novos com Windows Server 2022 e **mede o impacto em quem usa os certificados**.

**Desenho de destino ensaiado:**
- Todos os servidores 2022 recebem **hostname novo**. Só o **nome das CAs** continua o mesmo.
- Cada emissora ganha um **alias DNS** (`ca01`, `ca02`), que é o caminho para chegar nela.
- A chave e o banco de cada CA são migrados por backup/restore (estratégia A). A estratégia B, emissora nova sob a mesma root, fica como cenário opcional.

| Documento | Conteúdo |
|---|---|
| **README.md** (este) | Visão geral, regras, sequência de montagem e cenários de migração |
| **[AZURE.md](AZURE.md)** | Infraestrutura no Azure passo a passo: rede, root isolada, disco de transferência, checkpoints e custos |
| **[USO-REALISTA.md](USO-REALISTA.md)** | Consumidores de certificado, sonda contínua e plano de teste durante a migração |

> ⚠️ **Nunca leve a chave privada ou o backup das CAs de produção para o lab.** O lab gera chaves próprias com a mesma *configuração* da produção. Da produção vem só leitura: registro, URLs, templates, contagens e inventário de uso.

---

## 1. O que o lab precisa provar

| # | Pergunta | Onde se responde |
|---|---|---|
| 1 | O backup/restore funciona de ponta a ponta no 2022, com hostname novo? | Cenários C1 e C2 |
| 2 | Quanto tempo a emissão fica parada em cada CA? | Tempos dos scripts 40 e 41, mais a sonda (EMISSAO, CA-PING) |
| 3 | **Quem usa certificado sente a migração?** (sites, mTLS, LDAPS, Linux, autoenrollment) | Sonda contínua e relatório (USO-REALISTA.md) |
| 4 | Certificados antigos continuam válidos e os revogados continuam revogados? | Amostras (scripts 30 e 42, teste AMOSTRA da sonda) |
| 5 | O que quebra com o hostname novo (LDAP `%2`, HTTP `%1`, enrollment object, SPN do alias)? | Cenário C2 e script 43/44 |
| 6 | Quanto tempo de folga as CRLs dão (base e delta)? | Teste CRL da sonda e teste de falha F1 |
| 7 | O rollback funciona? | Cenário C4 |

---

## 2. Topologia e nomes

O lab padrão (perfil **Enxuto**) tem **7 VMs**: as 3 CAs de hoje (2016), as 3 novas (2022) e um DC. O DC é obrigatório, porque as emissoras são *Enterprise* e dependem do AD. Ele também assume o IIS de CDP/AIA, os sites de teste e a sonda Windows.

```
 snet-lab 10.10.10.0/24
 ┌──────────────────────┐   ┌────────────┐   ┌────────────┐
 │ LAB-DC01        .10  │   │ CA-SUB01   │   │ CA-SUB02   │
 │ AD e DNS             │   │ 2016  .31  │   │ 2016  .32  │
 │ IIS: CDP/AIA "pki"   │   └─────┬──────┘   └─────┬──────┘
 │ sites app01, app02   │         │ virada         │ virada
 │ e mtls               │   ┌─────▼──────┐   ┌─────▼──────┐
 │ sonda Windows        │   │ CA22-SUB01 │   │ CA22-SUB02 │
 └──────────────────────┘   │ 2022  .41  │   │ 2022  .42  │
                            └─────▲──────┘   └─────▲──────┘
                              alias ca01       alias ca02

 snet-root 10.10.99.0/24  (sem tráfego com a VNet; só RDP via Bastion)
 ┌────────────┐   virada   ┌─────────────┐
 │ CA-ROOT    │ ─────────▶ │ CA22-ROOT   │      ▲ disk-transfer (T:) = "pendrive"
 │ 2016  .10  │            │ 2022  .11   │      │ anexado a UMA VM por vez
 └────────────┘            └─────────────┘
```

| Perfil | VMs | vCPUs (tamanhos padrão) | Quando usar |
|---|---|---|---|
| **Enxuto** (padrão) | LAB-DC01 + 3 CAs 2016 + 3 CAs 2022 = 7 | 8 | Ensaiar a migração com o mínimo de máquinas |
| Enxuto `-ComLinux` | + LAB-LNX01 (sonda Linux) | 9 | A produção tem Linux, appliances ou nginx validando CRL |
| Completo | + LAB-WEB01 (IIS), LAB-CLI01 (sonda Windows), LAB-LNX01 | 13 | Separar servidor web e cliente do DC, como na produção |

O perfil fica em `Perfil` no [`LabConfig.ps1`](LabConfig.ps1) e precisa ser o mesmo no `azure/01-Criar-Lab.ps1 -Perfil`.

**O que o Enxuto perde:** o cliente da sonda é o próprio DC. Ele testa a rede até as CAs, o alias, a CRL, a emissão e o mTLS. Não testa o caminho de uma estação comum: o DC usa o próprio certificado de DC como certificado de cliente e não é membro de *Domain Computers*.

Nomes e IPs ficam no [`LabConfig.ps1`](LabConfig.ps1) (`Hosts`, `RootHosts`, `CaAliases` e `Apps`). No perfil Completo entram também LAB-WEB01 (.20), LAB-CLI01 (.50) e LAB-LNX01 (.60). As CAs se chamam "PKILAB Root CA", "PKILAB Issuing CA 01" e "PKILAB Issuing CA 02".

### O que o alias resolve e o que não resolve
| Caminho até a CA | O alias resolve? | O que fazer (e testar no lab) |
|---|---|---|
| Apps, scripts, NDES/Intune Connector, appliances com `host\Nome da CA` | **Sim**, se a config apontar para o alias **e** o SPN `HOST/<alias>` estiver na conta do servidor novo | `44-Alias-CA.ps1` cria o CNAME e move os SPNs. Na produção, troque as configs para o alias **antes** da migração, ainda apontando para o 2016 |
| Autoenrollment e MMC de certificados do Windows | **Não.** Usam o `dNSHostName` do objeto em *CN=Enrollment Services* | `41-Destino-Restaurar.ps1 -FixEnrollmentObject`. A sonda testa os dois caminhos (CA-PING-ALIAS e CA-PING-AD) |
| CRL via LDAP (`CN=%7,CN=%2,CN=CDP...`) nos certificados já emitidos | **Não.** É um caminho no AD com o hostname antigo | `43-Publicar-LDAP-Legado.ps1` publica a CRL também no container antigo |
| CRL/AIA via HTTP com `%1` (hostname do servidor) | Só se o alias for o **hostname antigo** | Prefira HTTP pelo alias `pki`. Se a produção usa `%1`, crie o CNAME do nome antigo (`44 -AliasIsOldHostname`) |
| HTTPS de Web Enrollment/CES/CEP | Só com o alias no SAN do certificado do IIS | Emita o certificado do IIS com o alias no SAN |

---

## 3. Regras do lab
1. **A rede do lab não tem rota para a produção.** Use domínio e nomes diferentes (`pkilab.local`, "PKILAB ...").
2. **Faça checkpoints do lab inteiro, com tudo desligado, e restaure tudo junto** (`azure/03-Checkpoint.ps1`). Reverter só uma VM deixa o AD e o banco da CA inconsistentes.
3. Snapshot é ferramenta de lab, **nunca de CA de produção**: o CRL Number e os números de série voltariam atrás.
4. Rode os scripts em PowerShell **elevado**. Antes, execute `Set-ExecutionPolicy -Scope Process Bypass` e `Get-ChildItem -Recurse | Unblock-File`.
5. Copie a pasta `pki-lab` inteira para cada VM (ex.: `C:\pki-lab`). Os scripts procuram `..\LabConfig.ps1`.
6. No Azure, IP e DNS vêm da NIC e da VNet (`Platform = 'Azure'` no LabConfig). Os scripts **não** mexem na rede dentro do Windows.
7. Os scripts ficam em ASCII para funcionar no Windows PowerShell 5.1 sem problema de encoding.

---

## 4. Etapa 0: coletar a produção (somente leitura)

Em cada CA de produção (root inclusive, levando o script por mídia):
```powershell
.\00-Coleta-Producao.ps1 -ExportIssued -IncludeAD     # emissoras
.\00-Coleta-Producao.ps1                              # root offline
```

| Arquivo da coleta | Para quê |
|---|---|
| `ca-cert.txt`, `getreg-csp.txt` | Copiar `KeyLength`, `Hash` e `Provider` (CSP legado ou KSP) para o LabConfig |
| `getreg-ca.txt` | Copiar o **formato exato** das URLs de CDP/AIA (usam `%1`/`%2`?) e os períodos de validade e de CRL/delta/overlap |
| `catemplates.txt` | Templates que precisam existir no lab |
| **`resumo-por-template.csv`** | **Quais usos existem de verdade** e quantos certificados válidos cada um tem (USO-REALISTA.md, seção 1) |
| **`resumo-por-solicitante.csv`** | **Quem pede certificado**: contas de serviço (NDES, SCCM, Intune), appliances, servidores. Mostra as integrações a reproduzir |
| `getreg-policy.txt` | Se `EDITF_ATTRIBUTESUBJECTALTNAME2` estiver ligado (ESC6), reproduza no teste F4 |
| `contagem.txt`, `banco.txt` | `-Count` do script 30, para o volume ficar realista |

---

## 5. Etapa 1: montar o "as-is" (2016)

Infraestrutura no Azure: `azure/01-Criar-Lab.ps1 -Fase Base`, ou o passo a passo manual com VNet, sub-redes, NSGs, Bastion e VMs em [AZURE.md](AZURE.md), seção 2.

| # | Onde | Comando |
|---|---|---|
| 1 | LAB-DC01 | `build\01-DC-Promover.ps1` (promove o DC e reinicia) |
| 2 | LAB-DC01 | `build\02-DC-Configurar.ps1`: CNAMEs `pki`/`app01`/`app02`/`mtls`, usuários, GPO de autoenrollment, encaminhador DNS do Azure |
| 3 | Servidor web: LAB-DC01 (Enxuto) ou LAB-WEB01 (Completo) | `build\04-WEB-CDP.ps1`. No Completo, antes: `build\03-Ingressar-Dominio.ps1 -Name LAB-WEB01` |
| 4 | CA-ROOT (T:) | `azure\guest-Montar-T.ps1`, depois `build\10-ROOT-Instalar.ps1` |
| 5 | LAB-DC01 (T:) | `build\12-Publicar-Root.ps1` |
| 6 | CA-SUB01 / 02 | `build\03-Ingressar-Dominio.ps1 -Name CA-SUB01`, depois `build\20-SUB-Instalar.ps1 -CAName 'PKILAB Issuing CA 01'` (Enterprise Admin) |
| 7 | CA-ROOT (T:) | `build\11-ROOT-Assinar-Request.ps1 -RequestFile T:\CA-SUB01.req` (e CA-SUB02) |
| 8 | LAB-DC01 (T:) | `build\12-Publicar-Root.ps1` |
| 9 | CA-SUB01 / 02 (T:) | `build\21-SUB-Concluir.ps1` |
| 10 | LAB-DC01 | `migracao\44-Alias-CA.ps1 -Alias ca01 -Target CA-SUB01` (e `ca02` para CA-SUB02). Os aliases começam apontando para o 2016 |
| 11 | CA-SUB01 / 02 | Crie o template de autoenrollment (abaixo) e rode `build\30-Popular-CA.ps1 -Count <volume>` |
| 12 | Servidor web | `build\31-Consumidores.ps1`: sites app01, app02 e mtls com certificados pedidos **pelo alias** |
| 13 | Máquina da sonda: LAB-DC01 (Enxuto) ou LAB-CLI01 (Completo) | Instale a sonda (USO-REALISTA.md). No Completo, antes: `03-Ingressar-Dominio.ps1 -Name LAB-CLI01`. Com LAB-LNX01, instale também a sonda Linux |

**Template de autoenrollment**, no `certtmpl.msc`:
- Duplique *Workstation Authentication* com o nome **LAB Workstation**.
- Na aba Segurança, dê a *Domain Computers* as permissões **Enroll** e **Autoenroll**. No perfil Enxuto, dê as mesmas permissões também a *Domain Controllers*, porque a sonda roda no DC.
- Publique o template nas duas emissoras: `Add-CATemplate -Name LABWorkstation -Force`.
- Ele é o certificado de cliente do mTLS. Para simular renovação constante, veja o template "LAB Curta" no USO-REALISTA.md.

**Confira antes de seguir:**
- `pkiview.msc` mostra tudo verde.
- `migracao\42-Validar.ps1` em cada emissora termina sem falhas.
- A sonda roda há algumas horas com 100% de OK.

➡️ **Checkpoint `01-BASELINE-2016`** (`azure/03-Checkpoint.ps1`). Todos os cenários partem daqui.

---

## 6. Etapa 2: cenários de migração

Deixe a sonda rodando durante todos os cenários e anote o horário de cada passo. O relatório (52) cruza esses horários com as falhas registradas.

### C1: root 2016 → 2022 (CA-ROOT → CA22-ROOT)
1. **CA-ROOT:** `migracao\40-Origem-Backup.ps1 -StopService`, depois `Write-VolumeCache -DriveLetter T`. Desligue a VM e não a religue mais.
2. **Cloud Shell:** `azure/02-Mover-Transferencia.ps1 -To CA22-ROOT`. Na CA22-ROOT, rode `azure\guest-Montar-T.ps1`.
3. **CA22-ROOT:** `migracao\41-Destino-Restaurar.ps1 -BackupRoot T:\backup-CA-ROOT-<data>`
4. **CA22-ROOT:** `migracao\42-Validar.ps1 -BaselinePath T:\backup-CA-ROOT-<data>\docs\info.json -SkipHttp`
5. Confirme que o CRL Number da CRL nova é **maior** que o de `docs\CertEnroll` do backup (`certutil -dump`).
6. **LAB-DC01:** `build\12-Publicar-Root.ps1`. Ele publica a CRL nos containers `CN=CA-ROOT` (certificados já emitidos) e `CN=CA22-ROOT` (futuros).
7. **Sonda:** nada deve falhar. A root não emite nada no dia a dia e a CRL dela tem validade longa.

### C2: emissora 2016 → 2022 com hostname novo e alias (CA-SUB01 → CA22-SUB01)
1. **Pré:** a CRL atual (base **e delta**) precisa cobrir a janela com folga. Veja o valor do teste CRL na sonda.
2. **CA-SUB01:** `migracao\40-Origem-Backup.ps1 -StopService -UninstallRole`, depois `Write-VolumeCache -DriveLetter T`. Desligue a VM sem tirá-la do domínio.
3. Mova o disco de transferência para a CA22-SUB01 (já no domínio: `03-Ingressar-Dominio.ps1 -Name CA22-SUB01`).
4. **CA22-SUB01:** `migracao\41-Destino-Restaurar.ps1 -BackupRoot T:\backup-CA-SUB01-<data> -FixEnrollmentObject -PublishToOldLdapContainer`
5. **LAB-DC01:** `migracao\44-Alias-CA.ps1 -Alias ca01 -Target CA22-SUB01 -CAName 'PKILAB Issuing CA 01'`
6. **CA22-SUB01:** `migracao\42-Validar.ps1 -BaselinePath ...\docs\info.json -SamplesPath T:\amostras -TestEnrollConfig 'ca01.pkilab.local\PKILAB Issuing CA 01'`
7. **Máquina da sonda:** `certutil -pulse`. Revogue na CA nova uma amostra **antiga** e confira que a sonda passa a vê-la como revogada (AMOSTRA-REVOGADA).
8. Repita para CA-SUB02 → CA22-SUB02 **depois** de observar a primeira por um tempo.

**Variação didática:** rode o passo 4 **sem** `-PublishToOldLdapContainer` e revogue uma amostra antiga. A CRL no LDAP antigo (`CN=CA-SUB01,CN=CDP`) não recebe a revogação, e clientes que leem o LDAP primeiro continuam vendo o certificado como válido. Depois corrija com `43-Publicar-LDAP-Legado.ps1 -OldHostName CA-SUB01`.

### C3 (opcional): estratégia B, emissora nova sob a mesma root (CA22-SUB03)
1. **CA22-SUB03:** `20-SUB-Instalar.ps1 -CAName 'PKILAB Issuing CA 03'`
2. **CA22-ROOT:** `11-ROOT-Assinar-Request.ps1`
3. **DC:** `12-Publicar-Root.ps1`
4. **CA22-SUB03:** `21-SUB-Concluir.ps1`
5. Mova os templates com `Add-CATemplate` na nova e `Remove-CATemplate` na antiga.
6. Aposente a antiga com uma CRL final: `CRLPeriodUnits` cobrindo o último certificado emitido, `CRLDeltaPeriodUnits 0`, depois `certutil -crl` e backup.

### C4: rollback
Comece do C2 **antes** de a CA nova emitir qualquer certificado:
1. Desligue a CA22-SUB01.
2. Religue a CA-SUB01 e rode nela `41-Destino-Restaurar.ps1` com o **mesmo backup**. A role foi removida no passo 40.
3. Volte o alias: `44-Alias-CA.ps1 -Alias ca01 -Target CA-SUB01 -CAName ...`
4. Volte o objeto de enrollment: o 41 com `-FixEnrollmentObject` faz isso.
5. Cronometre e veja na sonda o que o rollback causou.

---

## 7. Testes de falha

Cada teste parte de um checkpoint.

| # | Teste | Como fazer | O que observar |
|---|---|---|---|
| F1 | **CRL vence durante a janela** | Numa emissora: `CRLPeriodUnits 1`, `CRLPeriod Hours`, `CRLOverlapUnits 0` e delta de 1 hora. Depois `certutil -crl`, pare o certsvc e espere | Na sonda: HTTPS/mTLS/LDAPS (Windows, estritos) falham; HTTPS-LNX (curl sem CRL) não sente; HTTPS-CRL (Linux estrito) falha. Diferença entre cache *warm* e *cold* |
| F2 | Backup corrompido | Altere um byte de um arquivo em `CABackup\DataBase` numa **cópia** do backup | O 41 aborta na checagem de hash |
| F3 | Senha errada do .p12 | Rode o 41 com a senha errada | O 41 aborta antes de instalar |
| F4 | ESC6 herdado | Na origem: `certutil -setreg policy\EditFlags +EDITF_ATTRIBUTESUBJECTALTNAME2`, reinicie a CA e faça o backup | O 40 avisa, o 41 remove a flag e o 42 confirma |
| F5 | Alias sem SPN | `setspn -D HOST/ca01.pkilab.local CA22-SUB01` | Kerberos falha e o Windows cai para NTLM. Com NTLM restrito por GPO (comum em ambiente endurecido), CA-PING-ALIAS e EMISSAO falham |
| F6 | Objeto de enrollment desatualizado | Rode o 41 sem `-FixEnrollmentObject` | CA-PING-AD e autoenrollment falham, enquanto o caminho via alias funciona |
| F7 | Volume | Rode o 30 com 10 mil certificados ou mais | Tempo de backup e restore, para extrapolar ao tamanho do banco de produção |

---

## 8. Arquivos

```
pki-lab/
├── README.md  AZURE.md  USO-REALISTA.md
├── LabConfig.ps1                   parâmetros (ESPELHE A PRODUÇÃO), nomes, aliases, apps, funções
├── 00-Coleta-Producao.ps1          coleta somente leitura + inventário de uso (por template/solicitante)
├── azure/
│   ├── 01-Criar-Lab.ps1            VNet, root isolada, VMs, disco de transferência (Cloud Shell, az)
│   ├── 02-Mover-Transferencia.ps1  move o "pendrive" entre VMs
│   ├── 03-Checkpoint.ps1           snapshot do lab inteiro / restauração (-Restore)
│   └── guest-Montar-T.ps1          dentro da VM: disco de transferência online em T:
├── build/
│   ├── 01-DC-Promover.ps1  02-DC-Configurar.ps1  03-Ingressar-Dominio.ps1  04-WEB-CDP.ps1
│   ├── 10-ROOT-Instalar.ps1  11-ROOT-Assinar-Request.ps1  12-Publicar-Root.ps1
│   ├── 20-SUB-Instalar.ps1  21-SUB-Concluir.ps1
│   ├── 30-Popular-CA.ps1           volume, revogações e amostras
│   └── 31-Consumidores.ps1         sites HTTPS e mTLS com certificados pedidos pelo alias
├── migracao/
│   ├── 40-Origem-Backup.ps1        documenta, backup (chave+banco+registro), hashes, para/desinstala
│   ├── 41-Destino-Restaurar.ps1    instala com chave existente, restaura, ajustes de AD/hostname
│   ├── 42-Validar.ps1              validação pontual na CA e no cliente
│   ├── 43-Publicar-LDAP-Legado.ps1 hostname novo: CRL também no container LDAP antigo
│   └── 44-Alias-CA.ps1             cria/move alias (CNAME + SPN HOST/<alias>)
└── monitor/
    ├── 50-Sonda.ps1                sonda Windows (tarefa agendada, 1/min, CSV)
    ├── sonda-linux.sh              sonda Linux (cron, mesmo formato de CSV)
    └── 52-Relatorio-Sonda.ps1      disponibilidade e janelas de falha por teste
```

## 9. Limitações conhecidas
- **O que já foi testado:** a sintaxe de todos os scripts PowerShell; o parser de CRL, a lógica de texto e o relatório (rodando no PowerShell 7); e a sonda Linux contra um servidor TLS de teste. **Os scripts não foram executados num Windows ou num Azure reais.** A primeira montagem também serve para depurá-los.
- **CA renovada** (várias chaves no .p12): o 41 para e pede instalação pelo assistente gráfico. Depois, rode-o com `-SkipInstall`.
- **HSM:** a chave não sai no .p12. Simule o procedimento do fabricante.
- A sonda Windows pede certificado WebServer como computador. O `31-Consumidores.ps1` concede Enroll a *Domain Computers* nesse template, **só no lab**.
