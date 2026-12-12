<#
.SYNOPSIS
    Cria a infraestrutura do lab no Azure com a CLI "az" (rode no Azure Cloud Shell - PowerShell).
.DESCRIPTION
    - VNet 10.10.0.0/16 com DNS apontando para o LAB-DC01 (10.10.10.10)
    - snet-lab  (10.10.10.0/24): DC, emissoras (e, no perfil Completo, web e clientes)
    - snet-root (10.10.99.0/24): roots "offline" - NSG nega TODO trafego de/para a VNet e a
      internet; so entra RDP via Bastion e so sai para a plataforma (168.63.129.16)
    - VMs SEM IP publico, IP privado fixo na NIC (tabela Hosts/RootHosts do LabConfig.ps1)
    - disco gerenciado "disk-transfer" (o "pendrive" da root), anexado de inicio ao LAB-DC01
    - desligamento automatico diario (custo)
    Por padrao cria a fase "Base" (estado atual 2016). Depois crie o destino com -Fase Destino.
.PARAMETER Perfil
    Enxuto   (padrao do LabConfig): LAB-DC01 + 3 CAs 2016 + 3 CAs 2022 = 7 VMs. O DC acumula
             IIS (CDP/AIA e sites de teste) e a sonda Windows. -ComLinux acrescenta a LAB-LNX01.
    Completo : acrescenta LAB-WEB01, LAB-CLI01 e LAB-LNX01.
    Tem que ser o mesmo valor de Perfil do LabConfig.ps1 (que os scripts dentro das VMs usam).
.PARAMETER Fase
    Base    : LAB-DC01, CA-ROOT, CA-SUB01, CA-SUB02 (+ LAB-WEB01, LAB-CLI01, LAB-LNX01 no Completo)
    Destino : CA22-ROOT, CA22-SUB01, CA22-SUB02
    B       : CA22-SUB03 (estrategia B, opcional)
.EXAMPLE
    ./01-Criar-Lab.ps1 -ResourceGroup rg-pkilab -Location brazilsouth
    ./01-Criar-Lab.ps1 -ResourceGroup rg-pkilab -Location brazilsouth -Fase Destino
    ./01-Criar-Lab.ps1 -ResourceGroup rg-pkilab -Location brazilsouth -VmSizeCa Standard_B2s   # CAs mais rapidas
#>
#Requires -Version 7.3
param(
    [Parameter(Mandatory)][string]$ResourceGroup,
    [Parameter(Mandatory)][string]$Location,
    [ValidateSet('Base', 'Destino', 'B')][string]$Fase = 'Base',
    [ValidateSet('Enxuto', 'Completo')][string]$Perfil,   # padrao: o Perfil do LabConfig.ps1
    [switch]$ComLinux,                                       # Enxuto: cria tambem a LAB-LNX01 (sonda Linux)
    [string]$AdminUser = 'labadmin',
    [string]$VmSizeDc    = 'Standard_B2ms',   # 2 vCPU / 8 GB: AD, DNS e, no Enxuto, IIS e sonda
    [string]$VmSizeCa    = 'Standard_B1ms',   # 1 vCPU / 2 GB por CA. Mais rapido: Standard_B2s (2 vCPU / 4 GB)
    [string]$VmSize      = 'Standard_B2ms',   # LAB-WEB01 e LAB-CLI01 (perfil Completo)
    [string]$VmSizeLinux = 'Standard_B1s',    # LAB-LNX01
    [ValidateSet('2016', '2019', '2022', '2025')][string]$DcVersion = '2022',   # use a versao dos DCs de producao
    [ValidateSet('server2022', 'win11')][string]$ClientImage = 'server2022',  # win11 exige licenca elegivel (Windows_Client)
    [string]$ShutdownUtc = '2200',
    [switch]$BastionBasic,        # cria Azure Bastion Basic (pago). Sem isso, use o Bastion Developer pelo portal.
    [switch]$NatGateway           # saida para internet na snet-lab (Windows Update/ativacao). A root nunca tem.
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..' 'LabConfig.ps1')

if (-not $Perfil) { $Perfil = $Lab.Perfil }
if ($Perfil -ne $Lab.Perfil) {
    Write-Warning "LabConfig.ps1 esta com Perfil = '$($Lab.Perfil)', mas voce pediu -Perfil $Perfil. Ajuste o LabConfig.ps1 antes de enviar o kit (04-Enviar-Kit.ps1)."
}

$vnet = 'vnet-pkilab'
$images = @{
    '2016'       = 'MicrosoftWindowsServer:WindowsServer:2016-datacenter-gensecond:latest'
    '2019'       = 'MicrosoftWindowsServer:WindowsServer:2019-datacenter-gensecond:latest'
    '2022'       = 'MicrosoftWindowsServer:WindowsServer:2022-datacenter-g2:latest'
    '2025'       = 'MicrosoftWindowsServer:WindowsServer:2025-datacenter-g2:latest'
    'win11'      = 'MicrosoftWindowsDesktop:windows-11:win11-24h2-ent:latest'
    'ubuntu'     = 'Canonical:ubuntu-24_04-lts:server:latest'
}
$sizeByRole = @{ DC = $VmSizeDc; CA = $VmSizeCa; Outro = $VmSize; Linux = $VmSizeLinux }

$clientImg = if ($ClientImage -eq 'win11') { 'win11' } else { '2022' }
$base = @(
    @{ Name = 'LAB-DC01'; Image = $DcVersion; Subnet = 'snet-lab';  Role = 'DC' }
    @{ Name = 'CA-ROOT';  Image = '2016';     Subnet = 'snet-root'; Role = 'CA' }
    @{ Name = 'CA-SUB01'; Image = '2016';     Subnet = 'snet-lab';  Role = 'CA' }
    @{ Name = 'CA-SUB02'; Image = '2016';     Subnet = 'snet-lab';  Role = 'CA' }
)
if ($Perfil -eq 'Completo') {
    $base += @{ Name = 'LAB-WEB01'; Image = '2022';     Subnet = 'snet-lab'; Role = 'Outro' }
    $base += @{ Name = 'LAB-CLI01'; Image = $clientImg; Subnet = 'snet-lab'; Role = 'Outro' }
}
if ($Perfil -eq 'Completo' -or $ComLinux) {
    $base += @{ Name = 'LAB-LNX01'; Image = 'ubuntu'; Subnet = 'snet-lab'; Role = 'Linux' }
}
$fases = @{
    'Base'    = $base
    'Destino' = @(
        @{ Name = 'CA22-ROOT';  Image = '2022'; Subnet = 'snet-root'; Role = 'CA' }
        @{ Name = 'CA22-SUB01'; Image = '2022'; Subnet = 'snet-lab';  Role = 'CA' }
        @{ Name = 'CA22-SUB02'; Image = '2022'; Subnet = 'snet-lab';  Role = 'CA' }
    )
    'B'       = @( @{ Name = 'CA22-SUB03'; Image = '2022'; Subnet = 'snet-lab'; Role = 'CA' } )
}

function az-ok { & az @args --only-show-errors -o none; if ($LASTEXITCODE -ne 0) { throw "az $($args -join ' ') falhou" } }
function az-exists { & az @args --only-show-errors -o none 2>$null; return ($LASTEXITCODE -eq 0) }
function Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }

# ---------------------------------------------------------------------------------------------
# Cota de vCPU: a cota regional conta todas as VMs criadas, inclusive as desalocadas.
$vcpuBySize = @{ 'Standard_B1s' = 1; 'Standard_B1ms' = 1; 'Standard_B2s' = 2; 'Standard_B2ms' = 2; 'Standard_B4ms' = 4
                 'Standard_B2ls_v2' = 2; 'Standard_B2s_v2' = 2; 'Standard_D2s_v5' = 2; 'Standard_D2as_v5' = 2 }
$rgExists = (& az group exists -n $ResourceGroup) -eq 'true'
$toCreate = @($fases[$Fase] | Where-Object { -not ($rgExists -and (az-exists vm show -g $ResourceGroup -n $_.Name)) })
$unknown  = @($toCreate | Where-Object { -not $vcpuBySize.ContainsKey($sizeByRole[$_.Role]) })
$need     = [int]($toCreate | ForEach-Object { $vcpuBySize[$sizeByRole[$_.Role]] } | Measure-Object -Sum).Sum
$needBS   = [int]($toCreate | Where-Object { $sizeByRole[$_.Role] -match '^Standard_B\d+m?s$' } |
    ForEach-Object { $vcpuBySize[$sizeByRole[$_.Role]] } | Measure-Object -Sum).Sum
Step "Perfil $Perfil, fase ${Fase}: $($toCreate.Count) VM(s) a criar, $need vCPU(s)"
$toCreate | ForEach-Object { Write-Host ("   {0,-11} {1,-16} {2}" -f $_.Name, $sizeByRole[$_.Role], $_.Subnet) }
if ($toCreate -and -not $unknown) {
    $usage = @(& az vm list-usage -l $Location -o json --only-show-errors | ConvertFrom-Json)
    $short = $false
    foreach ($q in @(@{ Id = 'cores'; Nome = 'Total Regional vCPUs'; Need = $need },
                     @{ Id = 'standardBSFamily'; Nome = 'Standard BS Family vCPUs'; Need = $needBS })) {
        $u = $usage | Where-Object { $_.name.value -eq $q.Id } | Select-Object -First 1
        if (-not $u -or $q.Need -eq 0) { continue }
        $free = [int]$u.limit - [int]$u.currentValue
        Write-Host "   Cota $($q.Nome) em ${Location}: $($u.currentValue) em uso de $($u.limit), livre $free, precisa $($q.Need)"
        if ($q.Need -gt $free) { $short = $true }
    }
    if ($short) {
        Write-Warning 'Cota de vCPU insuficiente. Opcoes: tamanhos menores (-VmSizeCa Standard_B1ms), criar menos VMs, ou pedir aumento (portal: Cotas > Computacao).'
        if ((Read-Host 'Continuar mesmo assim? (s/N)') -notmatch '^[sS]') { return }
    }
}

$cred = Get-Credential -UserName $AdminUser -Message 'Senha do administrador local das VMs (12+ caracteres, 3 tipos)'
$plain = $cred.GetNetworkCredential().Password

# ---------------------------------------------------------------------------------------------
Step "Grupo de recursos $ResourceGroup ($Location)"
az-ok group create -n $ResourceGroup -l $Location --tags lab=pkilab

if (-not (az-exists network vnet show -g $ResourceGroup -n $vnet)) {
    Step 'VNet, sub-redes e NSGs'
    az-ok network vnet create -g $ResourceGroup -n $vnet -l $Location --address-prefixes 10.10.0.0/16 `
        --subnet-name snet-lab --subnet-prefixes 10.10.10.0/24 --dns-servers $Lab.DnsServer
    az-ok network vnet subnet create -g $ResourceGroup --vnet-name $vnet -n snet-root --address-prefixes 10.10.99.0/24

    az-ok network nsg create -g $ResourceGroup -n nsg-lab -l $Location
    az-ok network vnet subnet update -g $ResourceGroup --vnet-name $vnet -n snet-lab --network-security-group nsg-lab

    # Root "offline": nada entra alem de RDP via Bastion; nada sai alem da plataforma Azure.
    az-ok network nsg create -g $ResourceGroup -n nsg-root -l $Location
    az-ok network nsg rule create -g $ResourceGroup --nsg-name nsg-root -n allow-rdp-bastion-dev --priority 100 --direction Inbound `
        --access Allow --protocol Tcp --source-address-prefixes 168.63.129.16 --destination-port-ranges 3389 --source-port-ranges '*' --destination-address-prefixes '*'
    az-ok network nsg rule create -g $ResourceGroup --nsg-name nsg-root -n allow-rdp-bastion-subnet --priority 110 --direction Inbound `
        --access Allow --protocol Tcp --source-address-prefixes 10.10.250.0/26 --destination-port-ranges 3389 --source-port-ranges '*' --destination-address-prefixes '*'
    az-ok network nsg rule create -g $ResourceGroup --nsg-name nsg-root -n deny-all-in --priority 4000 --direction Inbound `
        --access Deny --protocol '*' --source-address-prefixes '*' --destination-port-ranges '*' --source-port-ranges '*' --destination-address-prefixes '*'
    az-ok network nsg rule create -g $ResourceGroup --nsg-name nsg-root -n allow-platform-out --priority 100 --direction Outbound `
        --access Allow --protocol '*' --source-address-prefixes '*' --destination-address-prefixes 168.63.129.16 --destination-port-ranges '*' --source-port-ranges '*'
    az-ok network nsg rule create -g $ResourceGroup --nsg-name nsg-root -n deny-all-out --priority 4000 --direction Outbound `
        --access Deny --protocol '*' --source-address-prefixes '*' --destination-address-prefixes '*' --destination-port-ranges '*' --source-port-ranges '*'
    az-ok network vnet subnet update -g $ResourceGroup --vnet-name $vnet -n snet-root --network-security-group nsg-root

    az-ok disk create -g $ResourceGroup -n disk-transfer -l $Location --size-gb 4 --sku StandardSSD_LRS --tags lab=pkilab role=transfer
}

if ($NatGateway -and -not (az-exists network nat gateway show -g $ResourceGroup -n nat-pkilab)) {
    Step 'NAT Gateway (internet de saida so na snet-lab)'
    az-ok network public-ip create -g $ResourceGroup -n pip-nat -l $Location --sku Standard
    az-ok network nat gateway create -g $ResourceGroup -n nat-pkilab -l $Location --public-ip-addresses pip-nat
    az-ok network vnet subnet update -g $ResourceGroup --vnet-name $vnet -n snet-lab --nat-gateway nat-pkilab
}

if ($BastionBasic -and -not (az-exists network bastion show -g $ResourceGroup -n bas-pkilab)) {
    Step 'Azure Bastion Basic'
    az-ok network vnet subnet create -g $ResourceGroup --vnet-name $vnet -n AzureBastionSubnet --address-prefixes 10.10.250.0/26
    az-ok network public-ip create -g $ResourceGroup -n pip-bastion -l $Location --sku Standard
    az-ok network bastion create -g $ResourceGroup -n bas-pkilab -l $Location --vnet-name $vnet --public-ip-address pip-bastion --sku Basic
}

# ---------------------------------------------------------------------------------------------
foreach ($vm in $fases[$Fase]) {
    $ip = if ($Lab.Hosts.Contains($vm.Name)) { $Lab.Hosts[$vm.Name] } else { $Lab.RootHosts[$vm.Name] }
    if (az-exists vm show -g $ResourceGroup -n $vm.Name) { Write-Host "   $($vm.Name) ja existe - pulando"; continue }
    Step "VM $($vm.Name)  ($($vm.Image), $($sizeByRole[$vm.Role]), $($vm.Subnet), $ip)"
    $a = @('vm', 'create', '-g', $ResourceGroup, '-n', $vm.Name, '-l', $Location,
        '--image', $images[$vm.Image], '--size', $sizeByRole[$vm.Role],
        '--vnet-name', $vnet, '--subnet', $vm.Subnet, '--private-ip-address', $ip,
        '--public-ip-address', '', '--nsg', '',
        '--admin-username', $AdminUser, '--admin-password', $plain,
        '--computer-name', $vm.Name, '--storage-sku', 'StandardSSD_LRS',
        '--security-type', 'Standard',   # simplifica snapshot/troca de disco (03-Checkpoint.ps1)
        '--tags', 'lab=pkilab')
    if ($vm.Image -eq 'ubuntu') { $a += @('--authentication-type', 'password') }
    if ($vm.Image -eq 'win11')  { $a += @('--license-type', 'Windows_Client') }
    az-ok @a
    az-ok vm auto-shutdown -g $ResourceGroup -n $vm.Name --time $ShutdownUtc
}

if ($Fase -eq 'Base') {
    $owner = & az disk show -g $ResourceGroup -n disk-transfer --query managedBy -o tsv
    if (-not $owner) {
        # Comeca no DC: la ele e formatado (guest-Montar-T.ps1) e recebe o kit antes de ir para a root.
        Step 'Anexando disk-transfer ao LAB-DC01'
        az-ok vm disk attach -g $ResourceGroup --vm-name LAB-DC01 --name disk-transfer
    }
}

Write-Host ''
Write-Host 'Pronto. Proximos passos:' -ForegroundColor Green
Write-Host '  - Conecte pelo Bastion (portal: VM > Conectar > Bastion; o SKU Developer e gratuito onde disponivel).'
$winVms = (& az vm list -g $ResourceGroup --query "[?storageProfile.osDisk.osType=='Windows'].name" -o tsv) -join ', '
Write-Host ("  - Envie o kit:  ./04-Enviar-Kit.ps1 -ResourceGroup $ResourceGroup -Vm $winVms")
Write-Host '    e siga AZURE.md, secao 3.'
Write-Host ("  - Desaloque as VMs quando nao estiver usando:  az vm deallocate --ids `$(az vm list -g $ResourceGroup --query `"[].id`" -o tsv)")
