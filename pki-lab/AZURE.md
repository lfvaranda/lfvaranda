# Lab de PKI no Azure

Os scripts de `azure/` usam a CLI `az` e foram feitos para o **Azure Cloud Shell (PowerShell)**: `az` e PowerShell 7.3+ já vêm instalados. Também rodam no seu PC com PowerShell 7.3+ e Azure CLI. O passo a passo completo, inclusive a criação da VNet, está na seção 2.

## 1. Como o Azure muda o lab

| Tema | On-prem (Hyper-V/VMware) | Azure (como o kit faz) |
|---|---|---|
| IP e DNS | Fixados dentro do Windows | **IP privado fixo na NIC** e **DNS da VNet = DC**. Nunca configure IP fixo dentro de uma VM do Azure: ela perde a conectividade. `Platform = 'Azure'` no LabConfig faz os scripts só conferirem a rede |
| Root "sem rede" | VM sem placa de rede | Toda VM no Azure tem NIC. A root fica numa **sub-rede própria com NSG que nega tudo**, entrando e saindo. Só passam o RDP via Bastion e a plataforma (168.63.129.16: DHCP/DNS/agente) |
| Pendrive | Disco virtual anexado/desanexado | **Disco gerenciado `disk-transfer`** movido entre VMs (`02-Mover-Transferencia.ps1`) |
| Checkpoint | Checkpoint do hipervisor | **Snapshot incremental do disco de SO** de todas as VMs, com tudo desalocado. A restauração troca o disco de SO (`03-Checkpoint.ps1`) |
| Acesso | Console | **Azure Bastion**, sem IP público nas VMs. O SKU *Developer* é gratuito nas regiões que o oferecem (portal: VM > Conectar > Bastion). O *Basic* é pago (`-BastionBasic`) |
| Internet de saída | Opcional | VNets novas podem não ter saída padrão. Se precisar de Windows Update ou ativação, use `-NatGateway`, que só se aplica à snet-lab. **A root nunca tem saída** |
| Licenças | ISOs de avaliação | Imagens do Marketplace com licença incluída. Windows 11 Enterprise exige licença elegível; o padrão do cliente é Windows Server 2022 |

## 2. Passo a passo: criar a infraestrutura

São dois caminhos com o mesmo resultado:
- **Automático:** o `01-Criar-Lab.ps1` executa sozinho os passos 1 a 10 da seção 2.4.
- **Manual:** você executa cada passo da seção 2.4 no Cloud Shell, ou clica no portal seguindo as indicações.

Mesmo usando o script, leia a seção 2.4 para saber o que ele cria. Nos dois casos, termine com a conferência da seção 2.5.

### 2.1 Plano de rede

```
vnet-pkilab  10.10.0.0/16        DNS da VNet = 10.10.10.10 (LAB-DC01)
│
├─ snet-lab   10.10.10.0/24      NSG nsg-lab (regras padrão)    [NAT Gateway opcional]
│     LAB-DC01   .10    AD, DNS (no Enxuto também IIS e sonda)
│     CA-SUB01   .31    CA-SUB02   .32                  2016 (origem)
│     CA22-SUB01 .41    CA22-SUB02 .42                  2022 (destino)
│     CA22-SUB03 .43                                    opcional (estratégia B)
│     LAB-WEB01  .20    LAB-CLI01  .50                  só no perfil Completo
│     LAB-LNX01  .60                                    Completo, ou Enxuto com -ComLinux
│
├─ snet-root  10.10.99.0/24      NSG nsg-root (nega tudo; só entra RDP do Bastion)
│     CA-ROOT    .10 (2016)     CA22-ROOT  .11 (2022)
│
└─ AzureBastionSubnet 10.10.250.0/26   (só com Bastion Basic)
```

- Em cada sub-rede, o Azure reserva os endereços .0 a .3 e o último. Os IPs do lab começam em .10.
- **Não conecte esta VNet à rede da empresa** (peering, VPN ou ExpressRoute). O lab tem domínio e CAs próprios e deve ficar isolado da produção.
- Se 10.10.0.0/16 já estiver em uso na sua assinatura, troque os endereços em dois lugares:
  - no `LabConfig.ps1`: `Hosts`, `RootHosts` e `DnsServer`;
  - no `01-Criar-Lab.ps1`: prefixos da VNet e das sub-redes.

### 2.2 Pré-requisitos

1. **Permissão:** papel *Contributor* (ou *Owner*) na assinatura ou no grupo de recursos.
2. **Cota de vCPU na região.** Tamanhos padrão do script:
   - DC: `Standard_B2ms` (2 vCPUs, 8 GB);
   - cada CA: `Standard_B1ms` (1 vCPU, 2 GB);
   - LAB-WEB01 e LAB-CLI01: `Standard_B2ms`;
   - LAB-LNX01: `Standard_B1s` (1 vCPU, 1 GB).

   | Fase | Enxuto (padrão) | Completo |
   |---|---|---|
   | Base | 4 VMs, 5 vCPUs | 7 VMs, 10 vCPUs |
   | + Destino | 7 VMs, **8 vCPUs** | 10 VMs, **13 vCPUs** |
   | + B (opcional) | 8 VMs, 9 vCPUs | 11 VMs, 14 vCPUs |

   - `-ComLinux` soma 1 vCPU ao Enxuto.
   - Com `-VmSizeCa Standard_B2s` (2 vCPUs, 4 GB por CA), o Enxuto vai a 14 vCPUs.
   - O script confere a cota (total regional e família B) antes de criar e avisa se faltar.

   Para conferir a cota manualmente:
   ```powershell
   az vm list-usage -l brazilsouth -o table | Select-String 'Total Regional vCPUs|Standard BS Family'
   ```
   - Se a cota não der, peça aumento no portal: *Cotas > Computação*.
   - VMs desalocadas **continuam contando** na cota de vCPU.
   - Assinaturas de avaliação costumam ter limite baixo demais para este lab.
3. **Região:**
   - Precisa oferecer o tamanho B2ms.
   - Para usar o Bastion Developer, que é gratuito, a região também precisa oferecer esse SKU (a lista de regiões é da Microsoft e muda).
   - Se não oferecer, use o Bastion Basic (passo 7) ou outra região.
4. **Onde rodar:**
   - **Azure Cloud Shell** (shell.azure.com, opção **PowerShell**): já tem `az` e PowerShell 7.3+.
   - **Seu PC:** instale PowerShell 7.3+ e a Azure CLI, depois rode `az login`.
5. **Kit no Cloud Shell:**
   - No seu PC, baixe o zip do repositório (branch do lab).
   - No Cloud Shell, use *Manage files > Upload*.
   - Expanda o zip e entre na pasta `pki-lab/azure`:
   ```powershell
   Expand-Archive ./<arquivo>.zip -DestinationPath ~/kit
   cd (Get-ChildItem ~/kit -Recurse -Directory -Filter azure | Select-Object -First 1).FullName
   ```
6. **Assinatura certa selecionada:**
   ```powershell
   az account show -o table
   az account set --subscription "<nome ou id da assinatura>"
   ```

### 2.3 Caminho automático

```powershell
./01-Criar-Lab.ps1 -ResourceGroup rg-pkilab -Location brazilsouth               # fase Base (2016)
./01-Criar-Lab.ps1 -ResourceGroup rg-pkilab -Location brazilsouth -Fase Destino  # 2022, quando for ensaiar
```

| Fase | Perfil Enxuto (padrão) | Perfil Completo acrescenta |
|---|---|---|
| `Base` | LAB-DC01, CA-ROOT (2016), CA-SUB01 (2016), CA-SUB02 (2016) | LAB-WEB01, LAB-CLI01, LAB-LNX01 |
| `Destino` | CA22-ROOT, CA22-SUB01, CA22-SUB02 | — |
| `B` | CA22-SUB03 (estratégia B, opcional) | — |

O perfil vem do `Perfil` no `LabConfig.ps1`. Se você passar `-Perfil` diferente do LabConfig, o script avisa: os scripts dentro das VMs usam o LabConfig para saber quem é o servidor web e a máquina da sonda.

- O script pede a senha do administrador local: 12 ou mais caracteres, com três tipos (maiúscula, minúscula, número ou símbolo).
- Pode rodar de novo sem medo:
  - se a VNet já existe, ele pula a rede;
  - se uma VM já existe, ele pula essa VM.

Parâmetros úteis:
- `-DcVersion`: use a versão dos DCs de produção.
- `-ComLinux`: no Enxuto, cria também a LAB-LNX01 (sonda Linux).
- `-VmSizeDc`, `-VmSizeCa`, `-VmSize` (web e cliente) e `-VmSizeLinux`: tamanhos por papel.
  - Com 2 GB (B1ms), o Windows fica lento nas primeiras horas, por causa do Windows Update e da varredura inicial do Defender. Depois fica utilizável.
  - Se tiver cota, `-VmSizeCa Standard_B2s` deixa as CAs mais confortáveis.
- `-ShutdownUtc`: horário do desligamento automático diário, em UTC. O padrão `2200` equivale a 19h em Brasília.
- `-ClientImage win11`: cliente com Windows 11.
- `-NatGateway`: passo 8.
- `-BastionBasic`: passo 7.

**Patch level:**
- As imagens do Marketplace vêm atualizadas. Se as CAs 2016 de produção estiverem atrasadas em patches, o lab vai se comportar como uma produção **mais nova** do que a real.
- Isso pesa principalmente nos KB5014754 (extensão de SID) e KB5004442 (DCOM).
- Para fixar uma versão de imagem mais antiga:
  - liste as versões com `az vm image list --all -p MicrosoftWindowsServer -f WindowsServer -s 2016-datacenter-gensecond -o table`;
  - troque `latest` no script pela versão escolhida.

### 2.4 Caminho manual, passo a passo

Defina as variáveis uma vez na sessão do Cloud Shell:
```powershell
$rg = 'rg-pkilab'; $loc = 'brazilsouth'; $vnet = 'vnet-pkilab'
```

#### Passo 1: grupo de recursos
```powershell
az group create -n $rg -l $loc --tags lab=pkilab
```
- **Portal:** *Grupos de recursos > Criar*.
- Use um grupo só para o lab. No fim, apagar o grupo apaga tudo.

#### Passo 2: VNet, sub-rede do lab e DNS apontando para o DC
```powershell
az network vnet create -g $rg -n $vnet -l $loc --address-prefixes 10.10.0.0/16 `
    --subnet-name snet-lab --subnet-prefixes 10.10.10.0/24 --dns-servers 10.10.10.10
```
- **Portal:**
  1. *Redes virtuais > Criar*.
  2. Na aba *Endereços IP*: espaço `10.10.0.0/16` e sub-rede `snet-lab` com `10.10.10.0/24`. Apague a sub-rede `default` sugerida.
  3. Depois de criada: *VNet > Servidores DNS > Personalizado > 10.10.10.10*.
- **Por que o DNS aponta para o DC desde o início:**
  - O Azure entrega o DNS da VNet às VMs por DHCP.
  - O DC passa a usar a si mesmo como DNS, que é o correto para um DC.
  - Até o DC ser promovido, as outras VMs não resolvem nomes. Nessa fase isso não atrapalha: o agente do Azure e o `run-command` falam direto com 168.63.129.16, sem DNS.
  - Depois do script 02 no DC (que cria o encaminhador para 168.63.129.16), **reinicie as outras VMs** para elas renovarem o DHCP.
- **Alternativa:** criar a VNet sem `--dns-servers` (fica o DNS do Azure) e trocar depois de promover o DC. Também é preciso reiniciar as VMs depois:
  ```powershell
  az network vnet update -g $rg -n $vnet --dns-servers 10.10.10.10
  ```

#### Passo 3: sub-rede isolada da root
```powershell
az network vnet subnet create -g $rg --vnet-name $vnet -n snet-root --address-prefixes 10.10.99.0/24
```
**Portal:** *VNet > Sub-redes > + Sub-rede*.

#### Passo 4: NSG da sub-rede do lab
```powershell
az network nsg create -g $rg -n nsg-lab -l $loc
az network vnet subnet update -g $rg --vnet-name $vnet -n snet-lab --network-security-group nsg-lab
```
- O NSG fica **sem regras próprias**. As regras padrão liberam o tráfego dentro da VNet, liberam o Bastion e bloqueiam entrada vinda da internet.
- Use este NSG para reproduzir os firewalls da produção (seção 5).
- **Portal:** *Grupos de segurança de rede > Criar*. Depois, em *Sub-redes > Associar*, escolha `vnet-pkilab` / `snet-lab`.

#### Passo 5: NSG da root, que nega tudo

| Prioridade | Nome | Direção | Origem | Destino | Porta | Ação | Motivo |
|---|---|---|---|---|---|---|---|
| 100 | allow-rdp-bastion-dev | Entrada | 168.63.129.16 | * | TCP 3389 | Permitir | RDP pelo Bastion Developer |
| 110 | allow-rdp-bastion-subnet | Entrada | 10.10.250.0/26 | * | TCP 3389 | Permitir | RDP pelo Bastion Basic |
| 4000 | deny-all-in | Entrada | * | * | * | Negar | Corta a VNet inteira, inclusive o DC |
| 100 | allow-platform-out | Saída | * | 168.63.129.16 | * | Permitir | DHCP, DNS e agente do Azure |
| 4000 | deny-all-out | Saída | * | * | * | Negar | Root sem nenhuma saída |

As regras padrão do Azure (prioridade 65000 em diante) liberam todo o tráfego da VNet. As regras de prioridade 4000 vêm antes delas e anulam essa liberação.

```powershell
az network nsg create -g $rg -n nsg-root -l $loc
az network nsg rule create -g $rg --nsg-name nsg-root -n allow-rdp-bastion-dev --priority 100 --direction Inbound `
    --access Allow --protocol Tcp --source-address-prefixes 168.63.129.16 --source-port-ranges '*' `
    --destination-address-prefixes '*' --destination-port-ranges 3389
az network nsg rule create -g $rg --nsg-name nsg-root -n allow-rdp-bastion-subnet --priority 110 --direction Inbound `
    --access Allow --protocol Tcp --source-address-prefixes 10.10.250.0/26 --source-port-ranges '*' `
    --destination-address-prefixes '*' --destination-port-ranges 3389
az network nsg rule create -g $rg --nsg-name nsg-root -n deny-all-in --priority 4000 --direction Inbound `
    --access Deny --protocol '*' --source-address-prefixes '*' --source-port-ranges '*' `
    --destination-address-prefixes '*' --destination-port-ranges '*'
az network nsg rule create -g $rg --nsg-name nsg-root -n allow-platform-out --priority 100 --direction Outbound `
    --access Allow --protocol '*' --source-address-prefixes '*' --source-port-ranges '*' `
    --destination-address-prefixes 168.63.129.16 --destination-port-ranges '*'
az network nsg rule create -g $rg --nsg-name nsg-root -n deny-all-out --priority 4000 --direction Outbound `
    --access Deny --protocol '*' --source-address-prefixes '*' --source-port-ranges '*' `
    --destination-address-prefixes '*' --destination-port-ranges '*'
az network vnet subnet update -g $rg --vnet-name $vnet -n snet-root --network-security-group nsg-root
```
**Portal:**
1. Crie o NSG `nsg-root`.
2. Em *Regras de segurança de entrada* e *Regras de segurança de saída*, use *Adicionar* para cada linha da tabela.
3. Em *Sub-redes > Associar*, escolha `snet-root`.

#### Passo 6: disco de transferência (o "pendrive")
```powershell
az disk create -g $rg -n disk-transfer -l $loc --size-gb 4 --sku StandardSSD_LRS --tags lab=pkilab role=transfer
```
- Ele é anexado ao DC no passo 10, depois que a VM existir.
- **Portal:** *Discos > Criar*, origem vazia, 4 GiB, SSD Standard.

#### Passo 7: acesso pelo Bastion
- **Developer (gratuito):**
  - Não há nada a criar agora.
  - Com a VM criada: *portal > VM > Conectar > Bastion*. Na primeira vez, o portal implanta o Bastion Developer na VNet.
  - Conecta em uma VM por vez e não precisa de `AzureBastionSubnet` nem de IP público.
- **Basic (pago por hora, mesmo sem uso):**
  ```powershell
  az network vnet subnet create -g $rg --vnet-name $vnet -n AzureBastionSubnet --address-prefixes 10.10.250.0/26
  az network public-ip create -g $rg -n pip-bastion -l $loc --sku Standard
  az network bastion create -g $rg -n bas-pkilab -l $loc --vnet-name $vnet --public-ip-address pip-bastion --sku Basic
  ```
  - O nome `AzureBastionSubnet` é obrigatório e a sub-rede precisa ser /26 ou maior.
  - A criação leva cerca de 10 minutos.

#### Passo 8 (opcional): saída para a internet só na snet-lab
```powershell
az network public-ip create -g $rg -n pip-nat -l $loc --sku Standard
az network nat gateway create -g $rg -n nat-pkilab -l $loc --public-ip-addresses pip-nat
az network vnet subnet update -g $rg --vnet-name $vnet -n snet-lab --nat-gateway nat-pkilab
```
- Sem saída, o lab funciona, mas o Windows não ativa no KMS do Azure e não baixa atualizações. Para ensaios curtos isso não atrapalha.
- **Nunca** associe o NAT Gateway à `snet-root`.

#### Passo 9: VMs com IP fixo na NIC

Crie o **LAB-DC01 primeiro**.

| VM | Fase | Perfil | Imagem | Tamanho | Sub-rede | IP |
|---|---|---|---|---|---|---|
| LAB-DC01 | Base | Todos | Windows Server, mesma versão dos DCs de produção | B2ms | snet-lab | 10.10.10.10 |
| CA-ROOT | Base | Todos | Windows Server 2016 | B1ms | snet-root | 10.10.99.10 |
| CA-SUB01 | Base | Todos | Windows Server 2016 | B1ms | snet-lab | 10.10.10.31 |
| CA-SUB02 | Base | Todos | Windows Server 2016 | B1ms | snet-lab | 10.10.10.32 |
| CA22-ROOT | Destino | Todos | Windows Server 2022 | B1ms | snet-root | 10.10.99.11 |
| CA22-SUB01 | Destino | Todos | Windows Server 2022 | B1ms | snet-lab | 10.10.10.41 |
| CA22-SUB02 | Destino | Todos | Windows Server 2022 | B1ms | snet-lab | 10.10.10.42 |
| CA22-SUB03 | B | Opcional | Windows Server 2022 | B1ms | snet-lab | 10.10.10.43 |
| LAB-WEB01 | Base | Completo | Windows Server 2022 | B2ms | snet-lab | 10.10.10.20 |
| LAB-CLI01 | Base | Completo | Windows Server 2022 (ou Windows 11) | B2ms | snet-lab | 10.10.10.50 |
| LAB-LNX01 | Base | Completo, ou Enxuto com `-ComLinux` | Ubuntu 24.04 LTS | B1s | snet-lab | 10.10.10.60 |

Os tamanhos são sempre `Standard_<tamanho>`, por exemplo `Standard_B1ms`.

URNs das imagens:

| Sistema | URN |
|---|---|
| Windows Server 2016 | `MicrosoftWindowsServer:WindowsServer:2016-datacenter-gensecond:latest` |
| Windows Server 2019 | `MicrosoftWindowsServer:WindowsServer:2019-datacenter-gensecond:latest` |
| Windows Server 2022 | `MicrosoftWindowsServer:WindowsServer:2022-datacenter-g2:latest` |
| Windows Server 2025 | `MicrosoftWindowsServer:WindowsServer:2025-datacenter-g2:latest` |
| Windows 11 | `MicrosoftWindowsDesktop:windows-11:win11-24h2-ent:latest` |
| Ubuntu 24.04 | `Canonical:ubuntu-24_04-lts:server:latest` |

Exemplo com a CA-SUB01. Repita para cada VM, trocando nome, imagem, sub-rede e IP:
```powershell
$senha = Read-Host 'Senha do administrador local (12+ caracteres)' -AsSecureString
$plain = [Net.NetworkCredential]::new('', $senha).Password

az vm create -g $rg -n CA-SUB01 -l $loc `
    --image MicrosoftWindowsServer:WindowsServer:2016-datacenter-gensecond:latest --size Standard_B1ms `
    --vnet-name $vnet --subnet snet-lab --private-ip-address 10.10.10.31 `
    --public-ip-address '' --nsg '' `
    --admin-username labadmin --admin-password $plain `
    --computer-name CA-SUB01 --storage-sku StandardSSD_LRS `
    --security-type Standard --tags lab=pkilab
az vm auto-shutdown -g $rg -n CA-SUB01 --time 2200
```

| Opção | Para quê |
|---|---|
| `--private-ip-address` | IP fixo (estático) na NIC. **Nunca** fixe IP dentro do Windows: a VM perde a rede |
| `--public-ip-address ''` | Sem IP público. O acesso é só pelo Bastion |
| `--nsg ''` | Sem NSG na NIC. Quem filtra é o NSG da sub-rede, assim as regras ficam num lugar só |
| `--computer-name` | Hostname do Windows. Máximo de 15 caracteres (NetBIOS) |
| `--security-type Standard` | O padrão atual é Trusted Launch, que complica a restauração dos snapshots pelo `03-Checkpoint.ps1` |
| `--tags lab=pkilab` | O `03-Checkpoint.ps1` usa essa tag para achar as VMs do lab |
| Só Ubuntu: `--authentication-type password` | Ou use chave SSH |
| Só Windows 11: `--license-type Windows_Client` | Exige licença elegível |

**Portal**, em *Máquinas virtuais > Criar*:
- **Básico:**
  - imagem e tamanho conforme a tabela;
  - **Tipo de segurança: Standard**;
  - usuário e senha.
- **Discos:** SSD Standard.
- **Rede:**
  - VNet `vnet-pkilab` e sub-rede conforme a tabela;
  - **IP público: Nenhum**;
  - **Grupo de segurança de rede da NIC: Nenhum**.
- **Gerenciamento:** ative o desligamento automático.
- **Marcas:** `lab` = `pkilab`.
- **Depois de criar:** o assistente não deixa escolher o IP privado. Vá em *VM > Rede > NIC > Configurações de IP > ipconfig1*, marque **Estático** e digite o IP da tabela. A VM pode reiniciar.

#### Passo 10: anexar o disco de transferência ao DC
```powershell
az vm disk attach -g $rg --vm-name LAB-DC01 --name disk-transfer
```
O disco começa no DC: lá ele é formatado (`guest-Montar-T.ps1`) e recebe o kit, antes de ir para a root.

### 2.5 Conferir a infraestrutura

No Cloud Shell:
```powershell
az vm list -g $rg -d --query "[].{VM:name, Estado:powerState, IP:privateIps, Publico:publicIps}" -o table
az network vnet show -g $rg -n $vnet --query dhcpOptions.dnsServers -o tsv
az network vnet subnet list -g $rg --vnet-name $vnet --query "[].{Subrede:name, Prefixo:addressPrefix, NSG:networkSecurityGroup.id}" -o table
```

| O que conferir | Esperado |
|---|---|
| Coluna IP de cada VM | IP da tabela do passo 9 |
| Coluna `Publico` | Vazia em todas as VMs |
| DNS da VNet | `10.10.10.10` |
| NSG de cada sub-rede | `snet-lab` com `nsg-lab`, `snet-root` com `nsg-root` |

Para confirmar o isolamento da root:
1. Promova o DC (README, seção 5).
2. Conecte pelo Bastion.
3. Rode os testes abaixo. Cada teste com falha demora uns 20 segundos.

| Onde | Comando | Esperado |
|---|---|---|
| LAB-DC01 | `Test-NetConnection 10.10.99.10 -Port 3389` | `TcpTestSucceeded : False`: nem o DC alcança a root |
| CA-ROOT | `Test-NetConnection 10.10.10.10 -Port 389` | `False`: a root não alcança o AD |
| CA-ROOT | `Resolve-DnsName www.microsoft.com` | Erro: sem DNS e sem internet |
| LAB-DC01 | `Test-NetConnection 10.10.10.31 -Port 135` | `True`: a sub-rede do lab funciona normalmente (RPC da CA-SUB01) |

Se a root alcançar qualquer coisa:
- confira se o `nsg-root` está associado à `snet-root`;
- confira se a VM foi criada sem NSG próprio na NIC.

## 3. Ordem no Azure
1. Crie a infraestrutura da fase Base (seção 2) e confira (seção 2.5).
2. **Envie o kit** para as VMs Windows, sem precisar de rede nem internet nelas:
   ```powershell
   ./04-Enviar-Kit.ps1 -ResourceGroup rg-pkilab -Vm LAB-DC01, CA-ROOT, CA-SUB01, CA-SUB02
   ```
   - No perfil Completo, inclua LAB-WEB01 e LAB-CLI01. O `01-Criar-Lab.ps1` mostra no final a lista das VMs Windows.
   - O script usa `az vm run-command`, que funciona até na root isolada porque passa pelo plano de controle do Azure.
   - Isso vale **só para os scripts**. Os artefatos da PKI (req, crt, crl, backups) passam pelo `disk-transfer`, como na produção.
   - Para a LAB-LNX01, se existir: `az vm run-command invoke --command-id RunShellScript` ou copie e cole o `sonda-linux.sh` pelo Bastion.
3. Conecte no **LAB-DC01** pelo Bastion e rode os scripts 01 e 02 (README, seção 5).
   - O script 02 cria o encaminhador DNS 168.63.129.16, para o DC resolver nomes do Azure.
   - **Reinicie as demais VMs** depois que o DC estiver no ar, para pegarem o DNS da VNet.
4. Ainda no LAB-DC01, rode `C:\pki-lab\azure\guest-Montar-T.ps1`. Ele formata o `disk-transfer`, que nasce anexado ao DC, em `T:`.
5. Siga a tabela da seção 5 do README. Sempre que um passo usar `T:`:
   - Na VM que está com o disco, antes de soltar: `Write-VolumeCache -DriveLetter T`.
   - No Cloud Shell: `./02-Mover-Transferencia.ps1 -ResourceGroup rg-pkilab -To <VM>`.
   - Na VM de destino: `C:\pki-lab\azure\guest-Montar-T.ps1`.
6. Com tudo validado e a sonda com algumas horas de linha de base:
   ```powershell
   ./03-Checkpoint.ps1 -ResourceGroup rg-pkilab -Name 01-BASELINE-2016
   ```
7. Para recomeçar um cenário:
   ```powershell
   ./03-Checkpoint.ps1 -ResourceGroup rg-pkilab -Name 01-BASELINE-2016 -Restore
   ```
   - As VMs da fase Destino, criadas depois do checkpoint, não têm snapshot e ficam como estão. Recrie essas VMs: `az vm delete` e de novo `01-Criar-Lab.ps1 -Fase Destino`.
   - Outra opção é criar as VMs Destino **antes** do checkpoint base, desligadas e fora do domínio, e incluí-las nele.

## 4. Custos
- Deixe tudo **desalocado** quando não estiver usando. O auto-shutdown diário ajuda, e depois disso você paga só os discos e os snapshots.
- O perfil Enxuto com as 7 VMs ligadas (1 B2ms e 6 B1ms, Windows) costuma ficar abaixo de 1 dólar por hora. O valor varia por região: confira na calculadora de preços da Azure.
- Os discos de SO (SSD Standard, 127 GB cada) cobram mesmo com as VMs desalocadas.
- Os snapshots incrementais cobram só a diferença.
- O Bastion Basic e o NAT Gateway cobram por hora mesmo sem uso. Apague-os quando não precisar: `az network bastion delete` e `az network nat gateway delete`.
- Para destruir o lab inteiro: `az group delete -n rg-pkilab`.

## 5. Particularidades que valem a pena testar no Azure
- **Hostname novo + IP novo:** as CAs 2022 têm IPs diferentes (.41/.42). Tudo que dependia de IP ou de regra de firewall da CA antiga aparece na sonda.
- **DNS com TTL:** o `44-Alias-CA.ps1` cria o CNAME com TTL de 5 minutos. Meça na sonda (DNS-ALIAS) quanto tempo os clientes levam para seguir o alias novo.
- **NSG como firewall:** se a produção tem firewalls entre clientes e CA (RPC 135 + portas dinâmicas, HTTP 80 para CDP/AIA, LDAP 389), replique as regras na `nsg-lab` por sub-rede e confirme que o IP novo da CA está liberado.
