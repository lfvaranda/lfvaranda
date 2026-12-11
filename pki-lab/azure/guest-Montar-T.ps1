<#
.SYNOPSIS
    DENTRO da VM: deixa o disco de transferencia online e com a letra T:.
    Na primeira vez (disco RAW) inicializa e formata com o rotulo TRANSFER.
#>
#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'

Get-Disk | Where-Object IsOffline | Set-Disk -IsOffline $false
Get-Disk | Where-Object IsReadOnly | Set-Disk -IsReadOnly $false

$raw = Get-Disk | Where-Object PartitionStyle -eq 'RAW' | Select-Object -First 1
if ($raw) {
    $raw | Initialize-Disk -PartitionStyle GPT -PassThru |
        New-Partition -UseMaximumSize -DriveLetter T |
        Format-Volume -FileSystem NTFS -NewFileSystemLabel TRANSFER -Confirm:$false | Out-Null
    Write-Host 'Disco de transferencia inicializado em T:' -ForegroundColor Green
    return
}

$vol = Get-Volume -FileSystemLabel TRANSFER -ErrorAction SilentlyContinue
if (-not $vol) { throw 'Volume TRANSFER nao encontrado. O disco foi anexado a esta VM?' }
if ($vol.DriveLetter -ne 'T') {
    $vol | Get-Partition | Set-Partition -NewDriveLetter T
}
Write-Host 'Disco de transferencia disponivel em T:' -ForegroundColor Green
