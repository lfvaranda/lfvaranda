<#
.SYNOPSIS
    Publica o certificado e a CRL da root offline no AD (AIA/Certification Authorities e CDP)
    e no servidor web. Rode num membro do dominio com Enterprise Admin (ex.: LAB-DC01).
.DESCRIPTION
    Use tambem na operacao rotineira (a cada CRL nova da root) e apos a migracao da root.
    A CRL e publicada no container CN=<HostName da root> sob CDP, que e o %2 gravado nas
    URLs LDAP dos certificados ja emitidos. Por isso o hostname da root deve ser mantido.
.EXAMPLE
    .\12-Publicar-Root.ps1 -SourcePath T:\root
#>
#Requires -RunAsAdministrator
param(
    [string]$SourcePath,      # padrao: <TransferPath>\root
    [string]$RootHostName     # padrao: $Lab.Root.HostName
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
if (-not $SourcePath)   { $SourcePath   = Join-Path $Lab.TransferPath 'root' }
if (-not $RootHostName) { $RootHostName = $Lab.Root.HostName }

$crts = @(Get-ChildItem $SourcePath -Filter *.crt)
$crl  = Get-ChildItem $SourcePath -Filter *.crl | Where-Object Name -notmatch '\+' | Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $crts -or -not $crl) { throw "Esperado .crt e .crl em $SourcePath" }

Write-Step 'Publicando no AD'
foreach ($c in $crts) { Invoke-Native certutil.exe @('-dspublish', '-f', $c.FullName, 'RootCA') | Out-Null }
Invoke-Native certutil.exe @('-dspublish', '-f', $crl.FullName, $RootHostName) | Out-Null
Write-Ok "Certificado(s) e CRL publicados (container CDP: CN=$RootHostName)"

Write-Step 'Copiando para o servidor web'
$dst = Get-LabWebUnc
$crts + $crl | Copy-Item -Destination $dst -Force
Write-Ok "Copiado para $dst"

Write-Step 'Teste HTTP'
foreach ($f in $crts + $crl) {
    $url = "http://$(Get-LabPkiFqdn)/CertEnroll/$([uri]::EscapeDataString($f.Name))"
    try { $r = Invoke-WebRequest -Uri $url -UseBasicParsing -Method Head; Write-Ok "$($r.StatusCode) $url" }
    catch { Write-Fail "$url -> $_" }
}
Write-Host ''
Write-Host 'Dica: nos membros do dominio, "gpupdate /force" ou "certutil -pulse" para receber a root no repositorio confiavel.' -ForegroundColor Cyan
