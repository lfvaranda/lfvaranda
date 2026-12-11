<#
.SYNOPSIS
    Emissora migrada com HOSTNAME NOVO: passa a publicar a CRL tambem no container LDAP do
    host antigo (CN=<host antigo>,CN=CDP,...), usado pelos certificados ja emitidos (%2).
.DESCRIPTION
    Sem isso, clientes que leem a CRL pelo LDAP continuam vendo a ultima CRL publicada pela
    CA antiga: revogacoes feitas na CA nova nao aparecem para eles e, quando essa CRL vencer,
    a validacao falha. Rode como Enterprise Admin na CA nova.
.EXAMPLE
    .\43-Publicar-LDAP-Legado.ps1 -OldHostName CA-SUB02
#>
#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory)][string]$OldHostName,
    [switch]$NoRestart
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'

$ca = Get-LabActiveCA
$current = @((Get-ItemProperty (Join-Path $CertSvcConfigKey $ca)).CRLPublicationURLs)
$legacy  = "65:ldap:///CN=%7%8,CN=$OldHostName,CN=CDP,CN=Public Key Services,CN=Services,%6%10"   # 65 = publicar base + delta, nao entra em certificados novos

Write-Step "Adicionando publicacao em CN=$OldHostName,CN=CDP"
if ($current -notcontains $legacy) {
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLPublicationURLs', (($current + $legacy) -join '\n')) -Quiet | Out-Null
    Write-Ok 'URL adicionada ao CRLPublicationURLs.'
} else { Write-Ok 'URL ja existia.' }

Write-Step "Concedendo a $env:COMPUTERNAME$ controle total no container antigo"
$cfgNC = ([ADSI]'LDAP://RootDSE').configurationNamingContext
$obj = [ADSI]"LDAP://CN=$OldHostName,CN=CDP,CN=Public Key Services,CN=Services,$cfgNC"
if (-not $obj.distinguishedName) { throw "Container CN=$OldHostName,CN=CDP nao encontrado." }
$sid = (New-Object Security.Principal.NTAccount("$($Lab.DomainNetbios)\$($env:COMPUTERNAME)$")).Translate([Security.Principal.SecurityIdentifier])
$rule = New-Object System.DirectoryServices.ActiveDirectoryAccessRule($sid,
    [System.DirectoryServices.ActiveDirectoryRights]::GenericAll,
    [System.Security.AccessControl.AccessControlType]::Allow,
    [System.DirectoryServices.ActiveDirectorySecurityInheritance]::All)
$obj.psbase.ObjectSecurity.AddAccessRule($rule)
$obj.psbase.CommitChanges()
Write-Ok "Permissao concedida em $($obj.distinguishedName)"

if (-not $NoRestart) {
    Invoke-Native klist.exe @('-li', '0x3e7', 'purge') -AllowFail -Quiet | Out-Null
    Restart-Service certsvc
    Wait-CertSvc
    Write-Step 'Publicando CRL (agora tambem no container antigo)'
    Invoke-Native certutil.exe @('-crl') | Out-Null
    Copy-LabCertEnrollToWeb
}
Write-Host 'Alternativa de longo prazo: tirar o LDAP das URLs dos certificados novos e usar so HTTP com alias DNS.' -ForegroundColor Cyan
