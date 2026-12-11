<#
.SYNOPSIS
    "Checkpoint" do lab no Azure: desaloca as VMs e tira snapshot (incremental) do disco de SO
    de cada uma. Com -Restore, troca o disco de SO de cada VM por um criado a partir do snapshot.
.DESCRIPTION
    Sempre do lab INTEIRO e com tudo desalocado: reverter so o DC ou so uma CA deixa o AD e o
    banco da CA inconsistentes. O disk-transfer (disco de dados) nao entra no checkpoint.
    Depois do restore, os discos de SO substituidos ficam no grupo (apague quando quiser).
.EXAMPLE
    ./03-Checkpoint.ps1 -ResourceGroup rg-pkilab -Name 01-BASELINE-2016
    ./03-Checkpoint.ps1 -ResourceGroup rg-pkilab -Name 01-BASELINE-2016 -Restore
#>
#Requires -Version 7.2
param(
    [Parameter(Mandatory)][string]$ResourceGroup,
    [Parameter(Mandatory)][string]$Name,
    [switch]$Restore,
    [string[]]$Vm,
    [switch]$NoStart
)
$ErrorActionPreference = 'Stop'
function az-ok { & az @args --only-show-errors -o none; if ($LASTEXITCODE -ne 0) { throw "az $($args -join ' ') falhou" } }

if (-not $Vm) { $Vm = @(& az vm list -g $ResourceGroup --query "[?tags.lab=='pkilab'].name" -o tsv) }
if (-not $Vm) { throw "Nenhuma VM com tag lab=pkilab em $ResourceGroup." }
Write-Host "VMs: $($Vm -join ', ')" -ForegroundColor Cyan

Write-Host '==> Desalocando todas as VMs' -ForegroundColor Cyan
foreach ($v in $Vm) { az-ok vm deallocate -g $ResourceGroup -n $v --no-wait }
foreach ($v in $Vm) { az-ok vm wait -g $ResourceGroup -n $v --custom "instanceView.statuses[?code=='PowerState/deallocated']" }

if (-not $Restore) {
    foreach ($v in $Vm) {
        $osDisk = & az vm show -g $ResourceGroup -n $v --query storageProfile.osDisk.managedDisk.id -o tsv
        Write-Host "   snapshot de $v" -ForegroundColor DarkGray
        az-ok snapshot create -g $ResourceGroup -n "snap-$Name-$v" --source $osDisk --incremental true --tags lab=pkilab "checkpoint=$Name" "vm=$v"
    }
    Write-Host "Checkpoint '$Name' criado para $($Vm.Count) VM(s)." -ForegroundColor Green
} else {
    $stamp = Get-Date -Format 'yyyyMMddHHmm'
    $replaced = @()
    foreach ($v in $Vm) {
        $snapId = & az snapshot show -g $ResourceGroup -n "snap-$Name-$v" --query id -o tsv 2>$null
        if (-not $snapId) { Write-Warning "Sem snapshot snap-$Name-$v - $v mantido como esta."; continue }
        $old = & az vm show -g $ResourceGroup -n $v --query storageProfile.osDisk.name -o tsv
        $new = "$v-os-$stamp"
        Write-Host "   $v : $old -> $new" -ForegroundColor DarkGray
        az-ok disk create -g $ResourceGroup -n $new --source $snapId --sku StandardSSD_LRS --hyper-v-generation V2 --tags lab=pkilab
        az-ok vm update -g $ResourceGroup -n $v --os-disk $new
        $replaced += $old
    }
    Write-Host "Restaurado '$Name'. Discos antigos (pode apagar): $($replaced -join ', ')" -ForegroundColor Green
}

if (-not $NoStart) {
    Write-Host '==> Ligando: DC primeiro, depois o resto' -ForegroundColor Cyan
    $dc = $Vm | Where-Object { $_ -like '*DC*' }
    foreach ($v in $dc) { az-ok vm start -g $ResourceGroup -n $v }
    foreach ($v in ($Vm | Where-Object { $_ -notin $dc })) { az-ok vm start -g $ResourceGroup -n $v --no-wait }
}
