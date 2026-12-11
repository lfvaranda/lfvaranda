# Lab de PKI no Azure

Os scripts de `azure/` usam a CLI `az` e foram feitos para o **Azure Cloud Shell (PowerShell)**: `az` e PowerShell 7 já vêm instalados. Para subir o kit, use *Manage files > Upload* ou clone o repositório.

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

## 2. Criar a infraestrutura
```powershell
# Cloud Shell (PowerShell), na pasta pki-lab/azure
./01-Criar-Lab.ps1 -ResourceGroup rg-pkilab -Location brazilsouth             # fase Base (2016)
./01-Criar-Lab.ps1 -ResourceGroup rg-pkilab -Location brazilsouth -Fase Destino # 2022, quando for ensaiar
```

| Fase | VMs |
|---|---|
| `Base` | LAB-DC01, LAB-WEB01, CA-ROOT (2016), CA-SUB01 (2016), CA-SUB02 (2016), LAB-CLI01, LAB-LNX01 |
| `Destino` | CA22-ROOT, CA22-SUB01, CA22-SUB02 |
| `B` | CA22-SUB03 (estratégia B, opcional) |

Parâmetros úteis:
- `-DcVersion`: use a versão dos DCs de produção.
- `-VmSize`: padrão `Standard_B2ms`.
- `-ShutdownUtc`: horário do desligamento automático diário.
- `-ClientImage win11`: cliente com Windows 11.
- `-NatGateway`, `-BastionBasic`: ver seção 1.

**Patch level:** as imagens do Marketplace vêm atualizadas. Se as CAs 2016 de produção estiverem atrasadas em patches, o lab vai se comportar como uma produção **mais nova** do que a real. Isso pesa principalmente nos KB5014754 (extensão de SID) e KB5004442 (DCOM). Para fixar uma versão de imagem mais antiga, consulte `az vm image list --all -p MicrosoftWindowsServer -f WindowsServer -s 2016-datacenter-gensecond -o table` e troque `latest` no script.

## 3. Ordem no Azure
1. Rode `01-Criar-Lab.ps1 -Fase Base`.
2. **Envie o kit** para as VMs Windows, sem precisar de rede nem internet nelas:
   ```powershell
   ./04-Enviar-Kit.ps1 -ResourceGroup rg-pkilab -Vm LAB-DC01, LAB-WEB01, CA-ROOT, CA-SUB01, CA-SUB02, LAB-CLI01
   ```
   - O script usa `az vm run-command`, que funciona até na root isolada porque passa pelo plano de controle do Azure.
   - Isso vale **só para os scripts**. Os artefatos da PKI (req, crt, crl, backups) passam pelo `disk-transfer`, como na produção.
   - Para a LAB-LNX01: `az vm run-command invoke --command-id RunShellScript` ou copie e cole o `sonda-linux.sh` pelo Bastion.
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
- Cerca de 10 VMs B2ms ligadas custam alguns dólares por hora (varia por região). Os snapshots incrementais cobram só a diferença.
- O Bastion Basic e o NAT Gateway cobram por hora mesmo sem uso. Apague-os quando não precisar: `az network bastion delete` e `az network nat gateway delete`.
- Para destruir o lab inteiro: `az group delete -n rg-pkilab`.

## 5. Particularidades que valem a pena testar no Azure
- **Hostname novo + IP novo:** as CAs 2022 têm IPs diferentes (.41/.42). Tudo que dependia de IP ou de regra de firewall da CA antiga aparece na sonda.
- **DNS com TTL:** o `44-Alias-CA.ps1` cria o CNAME com TTL de 5 minutos. Meça na sonda (DNS-ALIAS) quanto tempo os clientes levam para seguir o alias novo.
- **NSG como firewall:** se a produção tem firewalls entre clientes e CA (RPC 135 + portas dinâmicas, HTTP 80 para CDP/AIA, LDAP 389), replique as regras na `nsg-lab` por sub-rede e confirme que o IP novo da CA está liberado.
