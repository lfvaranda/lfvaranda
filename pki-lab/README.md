# Lab de migração de PKI: AD CS Windows Server 2016 → 2022

Este kit ajuda a montar um laboratório que reproduz a PKI atual: uma **root offline** e **duas emissoras enterprise**. Nele você ensaia a migração para servidores novos com Windows Server 2022 antes de fazê-la na produção.

Os scripts rodam **dentro das VMs**, então servem para qualquer hipervisor (Hyper-V, VMware, Proxmox ou Azure). Todos ficam em ASCII para não haver problema de encoding no Windows PowerShell 5.1.

> ⚠️ **Nunca leve a chave privada ou o backup das CAs de produção para o lab.** O lab gera chaves próprias com a mesma *configuração* da produção. O que vem da produção é só leitura: registro, URLs, templates e contagens.

---

## 1. O que o lab precisa provar

| # | Pergunta | Onde se responde |
|---|---|---|
| 1 | O procedimento de backup/restore funciona de ponta a ponta no 2022? | Cenários C1, C2 e C3 |
| 2 | Quanto tempo dura a janela (sem emissão) de cada CA? | Tempos que os scripts 40 e 41 mostram, com volume realista (script 30) |
| 3 | Certificados **emitidos antes** continuam válidos, e os revogados continuam revogados? | Script 42 com as amostras |
| 4 | O CRL Number e os números de série seguem a sequência? | `certutil -dump` da CRL antes e depois |
| 5 | O que quebra se o hostname mudar (LDAP `%2`, HTTP `%1`, config strings)? | Cenário C3 |
| 6 | A estratégia B (emissora nova sob a mesma root) funciona sem indisponibilidade? | Cenário C4 |
| 7 | O rollback funciona? Quanto tempo leva? | Cenário C5 |
| 8 | O que acontece se a CRL vencer durante a janela? | Teste F1 |

---

## 2. Requisitos

**Host**
- 32 GB de RAM no mínimo (64 GB é o ideal), SSD com ~400 GB e CPU com virtualização.
- Nem todas as VMs ficam ligadas ao mesmo tempo. Em geral rodam 5 ou 6.

**ISOs**
- Windows Server 2016 e 2022 em versão Evaluation (180 dias), no Microsoft Evaluation Center.
- Se a mídia do 2016 não estiver mais disponível lá, use a do seu licenciamento (VLSC ou Visual Studio).
- Windows 11 Enterprise Evaluation para o cliente.
- Para estender a avaliação: `slmgr /dlv` mostra o prazo e `slmgr /rearm` renova.

**Dicas para montar as VMs**
- Crie uma imagem base *sysprepada* de cada SO e use discos diferenciais para economizar espaço.
- **Aplique nas VMs 2016 o mesmo nível de patch das CAs de produção.** A lista de hotfixes sai do `00-Coleta-Producao.ps1`.
- O patch level importa: KB5014754 (extensão de SID / strong mapping) e KB5004442 (hardening de DCOM) mudam o comportamento.
- Para automatizar a criação das VMs no Hyper-V, uma opção é o módulo **AutomatedLab** (automatedlab.org). Use-o só para criar as VMs e o domínio. A PKI fica com os scripts deste kit, para espelhar a produção.

---

## 3. Topologia

```
                 Rede do lab 10.10.10.0/24  (isolada da produção; internet via NAT é opcional)
 ┌────────────┐ ┌─────────────┐ ┌─────────────┐ ┌─────────────┐ ┌─────────────┐ ┌────────────┐
 │ LAB-DC01   │ │ LAB-WEB01   │ │ CA-SUB01    │ │ CA-SUB02    │ │ CA-SUB02N   │ │ LAB-CLI01  │
 │ AD DS, DNS │ │ IIS CDP/AIA │ │ 2016 → 2022 │ │ 2016        │ │ 2022 (C3)   │ │ Windows 11 │
 │ .10        │ │ .20  "pki"  │ │ .31         │ │ .32         │ │ .42         │ │ .50        │
 └────────────┘ └─────────────┘ └─────────────┘ └─────────────┘ └─────────────┘ └────────────┘
                                                 ┌─────────────┐
                                                 │ CA-SUB03    │  2022 - estratégia B (C4), .43
                                                 └─────────────┘
       ▲ disco de transferência T: (simula o pendrive; anexado a UMA VM por vez)
 ┌────────────┐
 │ CA-ROOT    │  SEM placa de rede. Uma VM 2016 e outra 2022, ambas com hostname CA-ROOT
 └────────────┘
```

| VM | SO | vCPU / RAM | Papel |
|---|---|---|---|
| LAB-DC01 | Mesma versão dos DCs de produção | 2 / 4 GB | AD DS, DNS, GPO de autoenrollment |
| LAB-WEB01 | 2022 | 2 / 2-4 GB | IIS com `http://pki.pkilab.local/CertEnroll` e compartilhamento `\\LAB-WEB01\PKI` |
| CA-ROOT (2016) | 2016 | 2 / 2-4 GB | Root standalone offline, sem rede |
| CA-ROOT (2022) | 2022 | 2 / 2-4 GB | Root migrada, com o **mesmo hostname** |
| CA-SUB01, CA-SUB02 | 2016 | 2 / 4 GB | Emissoras enterprise "as-is" |
| VM nova para CA-SUB01 | 2022 | 2 / 4 GB | C2: assume o nome e o IP da antiga |
| CA-SUB02N | 2022 | 2 / 4 GB | C3: hostname novo |
| CA-SUB03 | 2022 | 2 / 4 GB | C4: emissora nova (estratégia B) |
| LAB-CLI01 | Windows 11 | 2 / 4 GB | Autoenrollment e validação do lado do cliente |

Se a produção tiver **NDES/Intune Connector, OCSP, Web Enrollment, CEP/CES ou arquivamento de chaves (KRA)**, acrescente esses componentes ao lab. São justamente os pontos que mais quebram numa migração.

### Disco de transferência (o "pendrive")
A root não tem rede. Crie um VHDX ou VMDK pequeno (4 GB), formate-o e fixe a letra **T:** em cada VM pelo Gerenciamento de Disco. Anexe o disco a **uma VM por vez**: anexar a duas VMs ao mesmo tempo corrompe o NTFS.

No Hyper-V:
```powershell
New-VHD -Path D:\Lab\TRANSFER.vhdx -SizeBytes 4GB -Dynamic
Add-VMHardDiskDrive    -VMName CA-ROOT-2016 -Path D:\Lab\TRANSFER.vhdx      # anexa (SCSI aceita com a VM ligada)
Get-VMHardDiskDrive    -VMName CA-ROOT-2016 | Where-Object Path -like '*TRANSFER*' | Remove-VMHardDiskDrive
```
Se preferir outra pasta, altere `TransferPath` no `LabConfig.ps1`.

---

## 4. Regras do lab

1. **A rede do lab não tem rota para a produção.** Use domínio e nomes diferentes (`pkilab.local`, "PKILAB ...").
2. **Faça checkpoints com TODAS as VMs desligadas e restaure todas juntas.** Reverter só o DC ou só uma CA gera inconsistência no AD (USN) e no banco da CA. Desanexe o disco T: antes de criar o checkpoint.
3. Se o lab ficar parado mais de 30 dias, reverter um checkpoint pode quebrar o canal seguro das máquinas. Para corrigir, use `Test-ComputerSecureChannel -Repair -Credential (Get-Credential)`. Outra opção é ativar, no lab, a política *Domain member: Disable machine account password changes*.
4. **Snapshot é ferramenta de lab, nunca de produção.** Reverter uma CA real faz o CRL Number e os números de série voltarem atrás.
5. Rode os scripts em PowerShell **elevado**. Antes, execute `Set-ExecutionPolicy -Scope Process Bypass` e `Get-ChildItem -Recurse | Unblock-File` na pasta do kit.
6. Copie a pasta `pki-lab` inteira para cada VM (ex.: `C:\pki-lab`). Os scripts procuram `..\LabConfig.ps1`.

---

## 5. Etapa 0: coletar a produção (somente leitura) e ajustar o `LabConfig.ps1`

Em **cada CA de produção** (root inclusive, levando o script por mídia), rode:
```powershell
.\00-Coleta-Producao.ps1 -IncludeAD          # nas emissoras; -ExportIssued gera o CSV dos emitidos
.\00-Coleta-Producao.ps1                     # na root offline
```
Use o resultado para ajustar o `LabConfig.ps1`:

| Na coleta | No `LabConfig.ps1` |
|---|---|
| `ca-cert.txt` (tamanho da chave, hash, validade) e `getreg-csp.txt` (provedor) | `KeyLength`, `Hash`, `Provider` (CSP legado ou KSP) |
| `getreg-ca.txt`: `CRLPublicationURLs` e `CACertPublicationURLs` | `CrlUrls` / `AiaUrls`. **Copie o formato exato**, inclusive se usam `%1`/`%2` (hostname) ou alias DNS |
| `getreg-ca.txt`: `ValidityPeriod*`, `CRLPeriod*`, `CRLDelta*`, `CRLOverlap*` | Períodos de validade e de CRL |
| `catemplates.txt` | Templates que precisam existir no lab |
| `getreg-policy.txt` (`EditFlags`) | Se mostrar `EDITF_ATTRIBUTESUBJECTALTNAME2`, reproduza no lab (teste F4) |
| `contagem.txt` e `banco.txt` | `-Count` do script 30, para dimensionar o volume |
| `iis.txt`, `features.txt` | Integrações a reproduzir (Web Enrollment, NDES, OCSP...) |

Os templates da produção podem ser recriados à mão no `certtmpl.msc`. Outra via é o módulo comunitário **ADCSTemplate** (PowerShell Gallery): `Export-ADCSTemplate` na produção e `New-ADCSTemplate` no lab. Confira a sintaxe com `Get-Help`.

---

## 6. Etapa 1: construir o "as-is" (2016)

| # | Onde | Comando | Observação |
|---|---|---|---|
| 1 | LAB-DC01 | `build\01-DC-Promover.ps1` (duas vezes) | 1ª execução: rede e nome. 2ª: promove o DC |
| 2 | LAB-DC01 | `build\02-DC-Configurar.ps1` | CNAME `pki`, usuários de teste, GPO de autoenrollment |
| 3 | LAB-WEB01 | `build\03-Ingressar-Dominio.ps1 -Name LAB-WEB01`, depois `build\04-WEB-CDP.ps1` | IIS, `allowDoubleEscaping` (delta CRL) e compartilhamento para Cert Publishers |
| 4 | CA-ROOT (2016) | `build\03-Ingressar-Dominio.ps1 -Name CA-ROOT -Workgroup`, depois `build\10-ROOT-Instalar.ps1` | **Sem placa de rede.** Grava cert e CRL em `T:\root` |
| 5 | LAB-DC01 (T:) | `build\12-Publicar-Root.ps1` | Publica a root no AD (AIA, CDP `CN=CA-ROOT`) e no web |
| 6 | CA-SUB01 / CA-SUB02 | `build\03-Ingressar-Dominio.ps1 -Name CA-SUB01`, depois `build\20-SUB-Instalar.ps1 -CAName 'PKILAB Issuing CA 01'` | Como Enterprise Admin. Gera `T:\CA-SUB01.req` |
| 7 | CA-ROOT (T:) | `build\11-ROOT-Assinar-Request.ps1 -RequestFile T:\CA-SUB01.req` | Repita para o CA-SUB02 |
| 8 | LAB-DC01 (T:) | `build\12-Publicar-Root.ps1` | CRL da root atualizada |
| 9 | CA-SUB01 / 02 (T:) | `build\21-SUB-Concluir.ps1` | Instala o certificado, aplica as URLs e publica a CRL |
| 10 | LAB-CLI01 | `build\03-Ingressar-Dominio.ps1 -Name LAB-CLI01` | Cliente para os testes |

No `certtmpl.msc`, crie também um template de **autoenrollment**:
- Duplique *Workstation Authentication* com o nome "LAB Workstation".
- Na aba Segurança, dê a *Domain Computers* as permissões **Enroll** e **Autoenroll**.
- Publique o template nas duas emissoras: `Add-CATemplate -Name 'LABWorkstation' -Force`.
- No LAB-CLI01, rode `gpupdate /force` e `certutil -pulse` e confira o certificado no `certlm.msc`.

**Confira antes de seguir:**
- `pkiview.msc` no DC mostra tudo verde.
- `migracao\42-Validar.ps1` em cada emissora termina sem falhas.

---

## 7. Etapa 2: estado realista e checkpoint de base

Em cada emissora, rode `build\30-Popular-CA.ps1 -Count 500 -RevokeCount 20`. O script:
- Emite certificados com o template WebServer.
- Revoga alguns.
- Guarda amostras em `T:\amostras\<CA>\validos` e `\revogados`.

Para medir tempo de backup e restore de forma realista, aproxime o volume da produção ou meça com 2 ou 3 volumes e extrapole.

Antes do checkpoint, anote o CRL Number atual de cada CA (`certutil -dump <arquivo.crl>`). Depois:

➡️ **Desligue todas as VMs → checkpoint `01-BASELINE-2016`.** Todos os cenários partem daqui.

---

## 8. Etapa 3: cenários de ensaio

Para cada passo, anote o tempo e os problemas na tabela da seção 10.

### C1: root 2016 → 2022, mesmo hostname
1. **CA-ROOT 2016:** `migracao\40-Origem-Backup.ps1 -StopService`. Depois desligue a VM e **não a religue mais**.
2. **CA-ROOT 2022** (VM nova, sem rede, com T:): `build\03-Ingressar-Dominio.ps1 -Name CA-ROOT -Workgroup`.
3. `migracao\41-Destino-Restaurar.ps1 -BackupRoot T:\backup-CA-ROOT-<data>`
4. `migracao\42-Validar.ps1 -BaselinePath T:\backup-CA-ROOT-<data>\docs\info.json -SkipHttp`
5. Compare o CRL Number da CRL nova com a de `docs\CertEnroll` do backup: ele precisa ser **maior** (`certutil -dump`).
6. **LAB-DC01:** `build\12-Publicar-Root.ps1`
7. **LAB-CLI01:** `migracao\42-Validar.ps1 -SamplesPath T:\amostras`. As amostras continuam validando até a root.
8. Prove que a chave funciona: assine com a root nova o request da CA-SUB03 (cenário C4).

### C2: emissora, estratégia A, mesmo hostname (CA-SUB01)
1. **CA-SUB01 2016:**
   - Rode `migracao\40-Origem-Backup.ps1 -StopService -UninstallRole`.
   - Tire a máquina do domínio: `Remove-Computer -UnjoinDomainCredential (Get-Credential) -WorkgroupName LAB -Restart`.
   - Desligue a VM.
2. **VM nova 2022** (nome temporário qualquer): `build\03-Ingressar-Dominio.ps1 -Name CA-SUB01`. Ela assume o nome, o IP e a conta de computador da antiga.
3. `migracao\41-Destino-Restaurar.ps1 -BackupRoot T:\backup-CA-SUB01-<data>` (como Enterprise Admin)
4. `migracao\42-Validar.ps1 -BaselinePath ...\docs\info.json -SamplesPath T:\amostras -TestEnrollConfig 'ca-sub01.pkilab.local\PKILAB Issuing CA 01'`
5. **LAB-CLI01:** `certutil -pulse`. Confirme que o autoenrollment funciona.
6. Revogue na CA nova uma amostra emitida **antes** da migração e rode `certutil -crl`. A amostra precisa aparecer como revogada no cliente.

### C3: emissora, estratégia A, hostname novo (CA-SUB02 → CA-SUB02N)
1. **CA-SUB02 2016:** `migracao\40-Origem-Backup.ps1 -StopService -UninstallRole`. Desligue a VM, mas deixe-a no domínio.
2. **CA-SUB02N:** `build\03-Ingressar-Dominio.ps1 -Name CA-SUB02N`, depois `migracao\41-Destino-Restaurar.ps1 -BackupRoot ... -FixEnrollmentObject`. Rode o 41 **sem** `-PublishToOldLdapContainer`, para ver o problema.
3. **Reproduza o problema:**
   - Revogue na CA nova uma amostra antiga da CA-SUB02 e publique a CRL.
   - No cliente, rode `certutil -urlcache * delete` e depois `certutil -verify -urlfetch <amostra>`.
   - Compare as URLs: a **LDAP** (`CN=CA-SUB02,CN=CDP`) ainda tem a CRL antiga, que não contém a revogação. A **HTTP** tem a nova.
   - Clientes que consultam primeiro o LDAP veem o certificado como válido.
4. **Corrija:** rode `migracao\43-Publicar-LDAP-Legado.ps1 -OldHostName CA-SUB02` e repita a verificação.
5. Confira também as URLs com `%1` (nome do servidor), as config strings `servidor\CA` e o `pkiview.msc`.

### C4: estratégia B, emissora nova sob a mesma root (CA-SUB03)
1. **CA-SUB03:** `build\03-Ingressar-Dominio.ps1 -Name CA-SUB03`, depois `build\20-SUB-Instalar.ps1 -CAName 'PKILAB Issuing CA 03'`
2. **CA-ROOT (2022, depois do C1):** `build\11-ROOT-Assinar-Request.ps1 -RequestFile T:\CA-SUB03.req`
3. **LAB-DC01:** `build\12-Publicar-Root.ps1`
4. **CA-SUB03:** `build\21-SUB-Concluir.ps1`
5. **Templates:**
   - Liste os da antiga com `Get-CATemplate`.
   - Publique na nova: `Add-CATemplate -Name <nome> -Force`.
   - Despublique da antiga: `Remove-CATemplate -Name <nome> -Force`.
6. **Cliente:** `certutil -pulse`. Os pedidos novos agora vão para a CA-SUB03.
7. **Sunset da antiga (CRL final):**
   ```powershell
   certutil -setreg CA\CRLPeriodUnits 3          # cobre o vencimento do último certificado emitido por ela
   certutil -setreg CA\CRLPeriod Years
   certutil -setreg CA\CRLDeltaPeriodUnits 0     # sem delta: a base deixa de apontar para ela
   Restart-Service certsvc; certutil -crl
   ```
   Copie a CRL para o web, rode `migracao\40-Origem-Backup.ps1 -StopService` e desligue.
8. **Cliente:** `migracao\42-Validar.ps1 -SamplesPath T:\amostras`. As amostras da CA aposentada continuam validando.

### C5: rollback
Comece do estado do C2, **antes** de a CA nova emitir qualquer certificado:
1. Desligue a VM 2022 e tire-a do domínio.
2. Religue a VM 2016 e reingresse-a no domínio com o nome original.
3. Rode `migracao\41-Destino-Restaurar.ps1` com o **mesmo backup**. Isso prova que o backup também restaura no 2016.
4. Valide com o script 42 e cronometre.

Depois, ensaie o caso ruim: a CA nova já emitiu certificados. Esses registros se perdem no rollback, e é exatamente o que o critério de go/no-go precisa evitar.

---

## 9. Testes de falha (cada um a partir de um checkpoint)

| # | Teste | Como fazer | O que observar |
|---|---|---|---|
| F1 | **CRL vence durante a janela** | Numa emissora: `CRLPeriodUnits 1`, `CRLPeriod Hours`, `CRLOverlapUnits 0`, `CRLDeltaPeriodUnits 0`, `certutil -crl`. Depois pare o certsvc e espere mais de 1 h | No cliente, o 42 falha com `0x80092013` (revocation offline). Teste também IIS/TLS e logon. Assim se dimensiona a folga de CRL |
| F2 | Backup corrompido | Altere um byte de um arquivo em `CABackup\DataBase` numa **cópia** do backup | O 41 aborta na checagem de hash |
| F3 | Senha errada do .p12 | Rode o 41 com a senha errada | O 41 aborta antes de instalar |
| F4 | ESC6 herdado | Na origem: `certutil -setreg policy\EditFlags +EDITF_ATTRIBUTESUBJECTALTNAME2`, reinicie a CA e faça o backup | O 40 avisa, o 41 remove a flag e o 42 confirma |
| F5 | CA duplicada (opcional) | Suba a nova **sem** parar a antiga (hostname diferente) | Duas CAs com o mesmo nome respondendo: clientes recebem certificados das duas e cada banco tem um histórico diferente |
| F6 | Volume | Rode o 30 com 10 mil certificados ou mais | Tempo de backup e restore, para extrapolar ao tamanho do banco de produção |

---

## 10. O que registrar (vira o runbook de produção)

| Cenário | Passo | Tempo | Emissão parada? | Problema encontrado | Ajuste no runbook |
|---|---|---|---|---|---|
| C1 | Backup root | | n/a | | |
| C1 | Restore root | | n/a | | |
| C2 | Backup + uninstall SUB01 | | sim | | |
| C2 | Join + restore SUB01 | | sim | | |
| ... | | | | | |

Checklist manual depois de cada cenário:
- `pkiview.msc` todo verde.
- Autoenrollment no cliente (`certutil -pulse` e `certlm.msc`).
- Event Viewer → *Application*, fonte *CertificationAuthority*.
- `certutil -verify -urlfetch` num certificado antigo e num novo.
- Publicação de CRL automática no `\\LAB-WEB01\PKI`.
- Auditoria ligada (`auditpol /get /subcategory:{0CCE9221-69AE-11D9-BED3-505054503030}`).

---

## 11. Arquivos

```
pki-lab/
├── LabConfig.ps1                 parâmetros (ESPELHE A PRODUÇÃO) e funções comuns
├── 00-Coleta-Producao.ps1        coleta somente leitura nas CAs de produção
├── build/
│   ├── 01-DC-Promover.ps1        DC + DNS (rodar 2x)
│   ├── 02-DC-Configurar.ps1      CNAME pki, usuários, GPO autoenrollment
│   ├── 03-Ingressar-Dominio.ps1  IP/DNS, nome, ingresso (ou só renomear: -Workgroup)
│   ├── 04-WEB-CDP.ps1            IIS + compartilhamento para CDP/AIA
│   ├── 10-ROOT-Instalar.ps1      root standalone offline
│   ├── 11-ROOT-Assinar-Request.ps1  root assina o request de uma emissora
│   ├── 12-Publicar-Root.ps1      cert/CRL da root no AD e no web (também uso rotineiro)
│   ├── 20-SUB-Instalar.ps1       emissora enterprise: instala e gera o .req
│   ├── 21-SUB-Concluir.ps1       emissora: instala o cert, URLs, CRL
│   └── 30-Popular-CA.ps1         volume, revogações e amostras
└── migracao/
    ├── 40-Origem-Backup.ps1      documenta, backup (chave+banco+registro), hashes, para/desinstala
    ├── 41-Destino-Restaurar.ps1  instala com chave existente, restaura banco/registro, ajustes AD
    ├── 42-Validar.ps1            validação na CA e no cliente (amostras, HTTP, AD, emissão de teste)
    └── 43-Publicar-LDAP-Legado.ps1  hostname novo: publica CRL também no container LDAP antigo
```

## 12. Limitações conhecidas
- Os scripts foram verificados quanto à sintaxe, mas **não foram executados num Windows real**. A primeira passada no lab também serve para depurá-los.
- **Idioma:** os scripts não dependem dele. Grupos são resolvidos por SID e a auditoria por GUID. A comparação de templates lê a saída do `certutil -catemplates`, que funciona em português e em inglês.
- **CA renovada** (várias chaves no .p12): o 41 para e pede instalação pelo assistente gráfico, escolhendo o certificado mais recente. Depois, rode o 41 com `-SkipInstall`. Os sufixos `%4`/`%8` das URLs podem precisar de ajuste no 42.
- **HSM:** se a produção usa HSM, a chave não sai no .p12. O lab precisa simular o procedimento do fabricante (há HSMs de software ou simuladores para teste).
