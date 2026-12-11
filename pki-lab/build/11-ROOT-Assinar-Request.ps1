<#
.SYNOPSIS
    CA-ROOT: assina o request (.req) de uma emissora e grava o certificado (.crt) ao lado do request.
.EXAMPLE
    .\11-ROOT-Assinar-Request.ps1 -RequestFile T:\CA-SUB01.req
#>
#Requires -RunAsAdministrator
param([Parameter(Mandatory)][string]$RequestFile)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'

$RequestFile = (Resolve-Path $RequestFile).Path
$config = "$env:COMPUTERNAME\$(Get-LabActiveCA)"
$outCer = [IO.Path]::ChangeExtension($RequestFile, '.crt')
if (Test-Path $outCer) { Remove-Item $outCer -Force }

Write-Step "Submetendo $RequestFile para $config"
$res = Invoke-Native certreq.exe @('-submit', '-q', '-config', $config, $RequestFile, $outCer) -AllowFail
$id = [regex]::Match(($res.Output -join "`n"), 'RequestId:\s*"?(\d+)').Groups[1].Value
if (-not $id) { throw 'Nao foi possivel obter o RequestId (veja a saida acima).' }

if (-not (Test-Path $outCer) -or (Get-Item $outCer).Length -eq 0) {
    Write-Step "Request $id pendente: emitindo (certutil -resubmit)"
    Invoke-Native certutil.exe @('-resubmit', $id) | Out-Null
    Invoke-Native certreq.exe @('-retrieve', '-q', '-f', '-config', $config, $id, $outCer) | Out-Null
}

$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($outCer)
Write-Ok "Emitido: $($cert.Subject)  validade ate $($cert.NotAfter.ToString('yyyy-MM-dd'))  serial $($cert.SerialNumber)"
Write-Ok "Arquivo: $outCer"

Write-Step 'Publicando CRL da root (inclui o novo serial na base)'
Invoke-Native certutil.exe @('-crl') | Out-Null
$dst = Join-Path $Lab.TransferPath 'root'
New-Item -ItemType Directory -Path $dst -Force | Out-Null
Get-ChildItem "$env:windir\System32\CertSrv\CertEnroll" -File | Where-Object Extension -in '.crt', '.crl' | Copy-Item -Destination $dst -Force
Write-Ok "CRL/cert da root atualizados em $dst"
