<#
.SYNOPSIS
    CA-ROOT (Windows Server 2016, workgroup, SEM rede): instala a root standalone offline
    com os parametros do LabConfig e exporta certificado + CRL para o disco de transferencia.
.NOTES
    Antes: .\03-Ingressar-Dominio.ps1 -Name CA-ROOT -Workgroup  (so renomeia)
    Depois: leve "$TransferPath\root" para a rede e rode 12-Publicar-Root.ps1 num membro do dominio.
#>
#Requires -RunAsAdministrator
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
$r = $Lab.Root

if ($env:COMPUTERNAME -ne $r.HostName) { Write-Warn "Hostname atual '$env:COMPUTERNAME' difere de '$($r.HostName)' (LabConfig)." }
if ((Get-CimInstance Win32_ComputerSystem).PartOfDomain) { throw 'A root offline nao deve estar no dominio.' }

Write-Step 'CAPolicy.inf (sem CDP/AIA no certificado da root)'
$inf = @'
[Version]
Signature="$Windows NT$"

[Certsrv_Server]
RenewalKeyLength={KEY}
RenewalValidityPeriod=Years
RenewalValidityPeriodUnits={YEARS}
CRLPeriod={CRLP}
CRLPeriodUnits={CRLU}
CRLDeltaPeriod=Days
CRLDeltaPeriodUnits=0
AlternateSignatureAlgorithm=0
LoadDefaultTemplates=0

[CRLDistributionPoint]

[AuthorityInformationAccess]
'@
$inf = $inf.Replace('{KEY}', "$($r.KeyLength)").Replace('{YEARS}', "$($r.ValidityYears)").Replace('{CRLP}', $r.CrlPeriod).Replace('{CRLU}', "$($r.CrlPeriodUnits)")
Set-Content -Path "$env:windir\CAPolicy.inf" -Value $inf -Encoding ASCII
Write-Ok "$env:windir\CAPolicy.inf"

Write-Step 'Instalando AD CS (Standalone Root)'
Install-WindowsFeature ADCS-Cert-Authority -IncludeManagementTools | Out-Null
$params = @{
    CAType              = 'StandaloneRootCA'
    CACommonName        = $r.CAName
    KeyLength           = $r.KeyLength
    HashAlgorithmName   = $r.Hash
    CryptoProviderName  = $r.Provider
    ValidityPeriod      = 'Years'
    ValidityPeriodUnits = $r.ValidityYears
    Force               = $true
}
if ($r.DNSuffix) { $params.CADistinguishedNameSuffix = $r.DNSuffix }
Install-AdcsCertificationAuthority @params | Out-Null
Write-Ok "CA '$($r.CAName)' instalada."

Write-Step 'Parametros de CDP/AIA, validade, CRL e auditoria'
Set-LabCaSettings -Tier Root
Restart-Service certsvc
Wait-CertSvc

Write-Step 'Publicando CRL'
Invoke-Native certutil.exe @('-crl') | Out-Null

Write-Step 'Exportando certificado e CRL para o disco de transferencia'
$dst = Join-Path $Lab.TransferPath 'root'
New-Item -ItemType Directory -Path $dst -Force | Out-Null
Get-ChildItem "$env:windir\System32\CertSrv\CertEnroll" -File | Where-Object Extension -in '.crt', '.crl' | Copy-Item -Destination $dst -Force
Get-ChildItem $dst | ForEach-Object { Write-Ok $_.FullName }
Write-Host ''
Write-Host "Proximo passo: num membro do dominio (Enterprise Admin), rode build\12-Publicar-Root.ps1 -SourcePath <...>\root" -ForegroundColor Cyan
