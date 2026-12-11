<#
.SYNOPSIS
    LAB-DC01: IP fixo, renomeia e promove o primeiro DC da floresta do lab.
.DESCRIPTION
    Rode duas vezes: a 1a execucao configura rede/nome e reinicia; a 2a instala AD DS + DNS
    e promove (reinicia de novo). Use a mesma versao de Windows dos DCs de producao, se possivel.
#>
#Requires -RunAsAdministrator
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'

$name = 'LAB-DC01'
Set-LabNetwork -IPAddress $Lab.Hosts[$name]

if ($env:COMPUTERNAME -ne $name) {
    Write-Step "Renomeando para $name (reinicia). Rode o script de novo depois."
    Rename-Computer -NewName $name -Restart
    return
}

Write-Step 'Instalando AD DS e DNS'
Install-WindowsFeature AD-Domain-Services, DNS -IncludeManagementTools | Out-Null

Write-Step "Promovendo floresta $($Lab.DomainFqdn) (reinicia ao final)"
$dsrm = Read-Host 'Senha do modo de restauracao (DSRM)' -AsSecureString
Install-ADDSForest -DomainName $Lab.DomainFqdn -DomainNetbiosName $Lab.DomainNetbios `
    -ForestMode $Lab.ForestMode -DomainMode $Lab.DomainMode `
    -InstallDns -SafeModeAdministratorPassword $dsrm -Force
