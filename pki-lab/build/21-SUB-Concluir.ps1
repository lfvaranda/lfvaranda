<#
.SYNOPSIS
    Emissora: instala o certificado assinado pela root, aplica CDP/AIA/validade/CRL/auditoria,
    publica a primeira CRL e copia o certificado da CA para o servidor web.
.EXAMPLE
    .\21-SUB-Concluir.ps1 -CertFile T:\CA-SUB01.crt -RootPath T:\root
#>
#Requires -RunAsAdministrator
param(
    [string]$CertFile,   # padrao: <TransferPath>\<COMPUTERNAME>.crt
    [string]$RootPath    # padrao: <TransferPath>\root
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
if (-not $CertFile) { $CertFile = Join-Path $Lab.TransferPath "$env:COMPUTERNAME.crt" }
if (-not $RootPath) { $RootPath = Join-Path $Lab.TransferPath 'root' }

Write-Step 'Confiando na root localmente (o AD tambem distribui via GPO)'
Get-ChildItem $RootPath -Filter *.crt | ForEach-Object {
    Invoke-Native certutil.exe @('-addstore', '-f', 'Root', $_.FullName) -Quiet | Out-Null
    Write-Ok "Root adicionada: $($_.Name)"
}

Write-Step 'Verificando se a CRL da root esta acessivel por HTTP (exigido pela instalacao)'
$rootCrl = Get-ChildItem $RootPath -Filter *.crl | Where-Object Name -notmatch '\+' | Select-Object -First 1
if (-not $rootCrl) { throw "Nenhuma CRL da root em $RootPath" }
$url = "http://$(Get-LabPkiFqdn)/CertEnroll/$([uri]::EscapeDataString($rootCrl.Name))"
try   { Invoke-WebRequest -Uri $url -UseBasicParsing -Method Head | Out-Null; Write-Ok $url }
catch { throw "CRL da root inacessivel em $url. Rode build\12-Publicar-Root.ps1 antes." }

Write-Step "Instalando o certificado da CA: $CertFile"
Stop-Service certsvc -ErrorAction SilentlyContinue
Invoke-Native certutil.exe @('-installcert', $CertFile) | Out-Null
Set-Service certsvc -StartupType Automatic
Start-Service certsvc
Wait-CertSvc

Write-Step 'Parametros de CDP/AIA, validade, CRL e auditoria'
Set-LabCaSettings -Tier Sub
# Renova o ticket Kerberos da conta de computador (acabou de entrar no grupo Cert Publishers)
Invoke-Native klist.exe @('-li', '0x3e7', 'purge') -AllowFail -Quiet | Out-Null
Restart-Service certsvc
Wait-CertSvc

Write-Step 'Publicando CRL e copiando artefatos para o servidor web'
Invoke-Native certutil.exe @('-crl') | Out-Null
Copy-LabCertEnrollToWeb

Write-Step 'Templates publicados nesta CA'
Invoke-Native certutil.exe @('-catemplates') -AllowFail | Out-Null
$info = Get-LabCAInfo
Write-Ok "CA pronta: $($info.Config)"
