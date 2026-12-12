<#
.SYNOPSIS
    LAB-DC01 (apos a promocao): alias DNS do PKI, OU/usuarios de teste e GPO de autoenrollment.
#>
#Requires -RunAsAdministrator
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
Import-Module ActiveDirectory, DnsServer, GroupPolicy

$domain = Get-ADDomain

Write-Step "CNAME $(Get-LabPkiFqdn) -> $(Get-LabWebFqdn)"
if (-not (Get-DnsServerResourceRecord -ZoneName $Lab.DomainFqdn -Name $Lab.PkiAlias -ErrorAction SilentlyContinue)) {
    Add-DnsServerResourceRecordCName -ZoneName $Lab.DomainFqdn -Name $Lab.PkiAlias -HostNameAlias (Get-LabWebFqdn)
}
Write-Ok 'Alias DNS criado.'

Write-Step "CNAMEs das aplicacoes consumidoras (todas no $($Lab.WebServer))"
foreach ($app in $Lab.Apps.Keys) {
    if (-not (Get-DnsServerResourceRecord -ZoneName $Lab.DomainFqdn -Name $app -ErrorAction SilentlyContinue)) {
        Add-DnsServerResourceRecordCName -ZoneName $Lab.DomainFqdn -Name $app -HostNameAlias (Get-LabWebFqdn)
    }
    Write-Ok "$app.$($Lab.DomainFqdn) -> $(Get-LabWebFqdn)"
}

if ($Lab.Platform -eq 'Azure') {
    Write-Step 'Azure: encaminhador DNS para o resolvedor da plataforma (168.63.129.16)'
    if (-not ((Get-DnsServerForwarder).IPAddress.IPAddressToString -contains '168.63.129.16')) {
        Add-DnsServerForwarder -IPAddress 168.63.129.16
    }
    Write-Ok 'Encaminhador configurado.'
}

Write-Step 'OU LAB e usuarios de teste'
$ouDn = "OU=LAB,$($domain.DistinguishedName)"
if (-not (Get-ADOrganizationalUnit -Filter "DistinguishedName -eq '$ouDn'" -ErrorAction SilentlyContinue)) {
    New-ADOrganizationalUnit -Name 'LAB' -Path $domain.DistinguishedName
}
$userPassword = Read-Host 'Senha para os usuarios de teste (lab.user01..05)' -AsSecureString
1..5 | ForEach-Object {
    $sam = 'lab.user{0:D2}' -f $_
    if (-not (Get-ADUser -Filter "SamAccountName -eq '$sam'" -ErrorAction SilentlyContinue)) {
        New-ADUser -Name $sam -SamAccountName $sam -UserPrincipalName "$sam@$($Lab.DomainFqdn)" `
            -EmailAddress "$sam@$($Lab.DomainFqdn)" -Path $ouDn -AccountPassword $userPassword -Enabled $true
    }
}
Write-Ok 'Usuarios criados.'

Write-Step 'GPO de autoenrollment (computador e usuario)'
$gpoName = 'LAB - PKI Autoenrollment'
if (-not (Get-GPO -Name $gpoName -ErrorAction SilentlyContinue)) {
    New-GPO -Name $gpoName | Out-Null
    New-GPLink -Name $gpoName -Target $domain.DistinguishedName | Out-Null
}
# AEPolicy = 7: habilitado + renovar expirados/pendentes + atualizar quando o template muda
Set-GPRegistryValue -Name $gpoName -Key 'HKLM\Software\Policies\Microsoft\Cryptography\AutoEnrollment' -ValueName 'AEPolicy' -Type DWord -Value 7 | Out-Null
Set-GPRegistryValue -Name $gpoName -Key 'HKCU\Software\Policies\Microsoft\Cryptography\AutoEnrollment' -ValueName 'AEPolicy' -Type DWord -Value 7 | Out-Null
Write-Ok "GPO '$gpoName' vinculada ao dominio."
