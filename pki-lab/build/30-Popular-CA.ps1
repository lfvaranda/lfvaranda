<#
.SYNOPSIS
    Emissora: gera volume de certificados (template WebServer), revoga alguns e guarda amostras
    para validar, depois da migracao, que certificados ANTIGOS continuam validos/revogados.
.DESCRIPTION
    Rode na propria emissora como Domain Admin (tem Enroll no template WebServer por padrao).
    Amostras ficam em <TransferPath>\amostras\<CA>\validos e \revogados.
    Para medir tempo de backup/restore realista, use -Count proximo do volume da producao
    (ou uma fracao conhecida e extrapole).
.EXAMPLE
    .\30-Popular-CA.ps1 -Count 500 -RevokeCount 20
#>
#Requires -RunAsAdministrator
param(
    [int]$Count = 200,
    [int]$RevokeCount = 10,
    [int]$SampleCount = 5,
    [string]$Template = 'WebServer'
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'

$info   = Get-LabCAInfo
$work   = Join-Path $env:TEMP 'lab-popular'
$sample = Join-Path $Lab.TransferPath "amostras\$($env:COMPUTERNAME)"
New-Item -ItemType Directory -Path $work, "$sample\validos", "$sample\revogados" -Force | Out-Null

Write-Step "Emitindo $Count certificados ($Template) em $($info.Config)"
$issued = New-Object System.Collections.Generic.List[string]
$sw = [Diagnostics.Stopwatch]::StartNew()
for ($i = 1; $i -le $Count; $i++) {
    $cn  = 'srv{0:D5}-{1}.{2}' -f $i, $env:COMPUTERNAME.ToLower(), $Lab.DomainFqdn
    $inf = Join-Path $work 'req.inf'
    $req = Join-Path $work 'req.req'
    $cer = Join-Path $work ("{0:D5}.cer" -f $i)
    @"
[NewRequest]
Subject = "CN=$cn"
KeyLength = 2048
Exportable = FALSE
MachineKeySet = TRUE
RequestType = PKCS10

[RequestAttributes]
CertificateTemplate = $Template
"@ | Set-Content -Path $inf -Encoding ASCII
    $r1 = Invoke-Native certreq.exe @('-new', '-q', '-f', $inf, $req) -AllowFail -Quiet
    $r2 = Invoke-Native certreq.exe @('-submit', '-q', '-f', '-config', $info.Config, $req, $cer) -AllowFail -Quiet
    if ($r1.ExitCode -ne 0 -or $r2.ExitCode -ne 0 -or -not (Test-Path $cer)) {
        Write-Warn "Falha no #${i}: $(($r2.Output | Select-Object -Last 2) -join ' ')"
        continue
    }
    $issued.Add($cer)
    if ($i % 50 -eq 0) { Write-Host "   $i/$Count ($([int]$sw.Elapsed.TotalSeconds)s)" }
}
Write-Ok "$($issued.Count) emitidos em $([int]$sw.Elapsed.TotalSeconds)s"

Write-Step "Revogando $RevokeCount (motivo 1 = key compromise)"
$toRevoke = $issued | Select-Object -Last $RevokeCount
foreach ($cer in $toRevoke) {
    $serial = (New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($cer)).SerialNumber
    Invoke-Native certutil.exe @('-revoke', $serial, '1') -Quiet | Out-Null
}
Invoke-Native certutil.exe @('-crl') | Out-Null
Copy-LabCertEnrollToWeb

Write-Step 'Guardando amostras'
$issued | Where-Object { $_ -notin $toRevoke } | Select-Object -First $SampleCount | Copy-Item -Destination "$sample\validos" -Force
$toRevoke | Select-Object -First $SampleCount | Copy-Item -Destination "$sample\revogados" -Force
Write-Ok "Amostras em $sample"

Write-Step 'Limpando chaves pendentes do repositorio REQUEST'
Get-ChildItem Cert:\LocalMachine\REQUEST -ErrorAction SilentlyContinue | Remove-Item -DeleteKey -ErrorAction SilentlyContinue
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue

Write-Ok ("Banco: {0} emitidos, {1} revogados" -f (Get-LabCertCount 20 $info.Config), (Get-LabCertCount 21 $info.Config))
