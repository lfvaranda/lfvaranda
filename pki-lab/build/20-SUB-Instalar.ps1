<#
.SYNOPSIS
    Emissora (membro do dominio): instala a Enterprise Subordinate CA e gera o request (.req)
    no disco de transferencia para ser assinado pela root.
.DESCRIPTION
    Execute como Enterprise Admin. Serve para as emissoras 2016 (CA-SUB01/CA-SUB02) e para
    emissoras novas da estrategia B (ex.: CA-SUB03 em 2022).
.EXAMPLE
    .\20-SUB-Instalar.ps1 -CAName 'PKILAB Issuing CA 01'
#>
#Requires -RunAsAdministrator
param([Parameter(Mandatory)][string]$CAName)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
$s = $Lab.Sub

if (-not (Get-CimInstance Win32_ComputerSystem).PartOfDomain) { throw 'Ingresse a maquina no dominio antes (03-Ingressar-Dominio.ps1).' }

Write-Step 'CAPolicy.inf'
$inf = @'
[Version]
Signature="$Windows NT$"

[Certsrv_Server]
RenewalKeyLength={KEY}
AlternateSignatureAlgorithm=0
LoadDefaultTemplates={LDT}
'@
$inf = $inf.Replace('{KEY}', "$($s.KeyLength)").Replace('{LDT}', $(if ($s.LoadDefaultTemplates) { '1' } else { '0' }))
Set-Content -Path "$env:windir\CAPolicy.inf" -Value $inf -Encoding ASCII
Write-Ok "$env:windir\CAPolicy.inf"

Write-Step 'Instalando AD CS (Enterprise Subordinate)'
Install-WindowsFeature ADCS-Cert-Authority -IncludeManagementTools | Out-Null
New-Item -ItemType Directory -Path $Lab.TransferPath -Force | Out-Null
$req = Join-Path $Lab.TransferPath "$env:COMPUTERNAME.req"
Install-AdcsCertificationAuthority -CAType EnterpriseSubordinateCA -CACommonName $CAName `
    -KeyLength $s.KeyLength -HashAlgorithmName $s.Hash -CryptoProviderName $s.Provider `
    -OutputCertRequestFile $req -Force | Out-Null

Write-Ok "Request gerado: $req"
Write-Host ''
Write-Host 'Proximos passos:' -ForegroundColor Cyan
Write-Host "  1) Na root:  build\11-ROOT-Assinar-Request.ps1 -RequestFile <...>\$env:COMPUTERNAME.req"
Write-Host '  2) No DC:    build\12-Publicar-Root.ps1   (CRL da root atualizada)'
Write-Host "  3) Aqui:     build\21-SUB-Concluir.ps1 -CertFile <...>\$env:COMPUTERNAME.crt"
