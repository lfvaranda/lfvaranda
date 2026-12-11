<#
.SYNOPSIS
    Configura IP/DNS, renomeia e ingressa a maquina no dominio do lab (WEB, CAs emissoras, cliente).
.PARAMETER Name
    Hostname final (precisa existir em $Lab.Hosts, exceto com -Workgroup).
.PARAMETER Workgroup
    Apenas renomeia (para a root offline, que fica sem rede e fora do dominio).
.EXAMPLE
    .\03-Ingressar-Dominio.ps1 -Name LAB-WEB01
    .\03-Ingressar-Dominio.ps1 -Name CA-ROOT -Workgroup
#>
#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory)][string]$Name,
    [switch]$Workgroup
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'

if ($Workgroup) {
    if ($env:COMPUTERNAME -ne $Name) {
        Write-Step "Renomeando para $Name (reinicia)"
        Rename-Computer -NewName $Name -Restart
    } else { Write-Ok "Ja se chama $Name." }
    return
}

if (-not $Lab.Hosts.Contains($Name)) { throw "Host '$Name' nao esta em `$Lab.Hosts (LabConfig.ps1)." }
Set-LabNetwork -IPAddress $Lab.Hosts[$Name]

if ((Get-CimInstance Win32_ComputerSystem).PartOfDomain) { Write-Ok 'Ja esta no dominio.'; return }

$cred = Get-Credential -Message "Conta que pode ingressar maquinas (ex.: $($Lab.DomainNetbios)\Administrator)"
Write-Step "Ingressando em $($Lab.DomainFqdn) como $Name (reinicia)"
if ($env:COMPUTERNAME -eq $Name) {
    Add-Computer -DomainName $Lab.DomainFqdn -Credential $cred -Restart
} else {
    Add-Computer -DomainName $Lab.DomainFqdn -NewName $Name -Credential $cred -Restart
}
