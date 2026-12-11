<#
.SYNOPSIS
    Move o disco "disk-transfer" (o pendrive do lab) para outra VM: desanexa de quem estiver
    com ele e anexa na VM de destino. Rode no Cloud Shell.
.DESCRIPTION
    ANTES de mover, dentro da VM que esta com o disco, grave o cache em disco:
        Write-VolumeCache -DriveLetter T
    Depois de anexar, dentro da VM de destino: azure\guest-Montar-T.ps1 (deixa online e em T:).
.EXAMPLE
    ./02-Mover-Transferencia.ps1 -ResourceGroup rg-pkilab -To LAB-DC01
#>
#Requires -Version 7.2
param(
    [Parameter(Mandatory)][string]$ResourceGroup,
    [Parameter(Mandatory)][string]$To,
    [string]$DiskName = 'disk-transfer'
)
$ErrorActionPreference = 'Stop'

$owner = & az disk show -g $ResourceGroup -n $DiskName --query managedBy -o tsv
if ($LASTEXITCODE -ne 0) { throw "Disco $DiskName nao encontrado em $ResourceGroup." }
if ($owner) {
    $ownerName = ($owner -split '/')[-1]
    if ($ownerName -ieq $To) { Write-Host "$DiskName ja esta em $To."; return }
    Write-Host "==> Desanexando de $ownerName" -ForegroundColor Cyan
    & az vm disk detach -g $ResourceGroup --vm-name $ownerName -n $DiskName --only-show-errors -o none
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao desanexar.' }
}
Write-Host "==> Anexando em $To" -ForegroundColor Cyan
& az vm disk attach -g $ResourceGroup --vm-name $To --name $DiskName --only-show-errors -o none
if ($LASTEXITCODE -ne 0) { throw 'Falha ao anexar (a VM precisa estar ligada ou desalocada, nunca em transicao).' }
Write-Host "OK. Na VM $To rode: C:\pki-lab\azure\guest-Montar-T.ps1" -ForegroundColor Green
