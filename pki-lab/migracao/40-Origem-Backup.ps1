<#
.SYNOPSIS
    CA de ORIGEM (2016): documenta, publica CRL nova, faz backup de chave + banco + registro,
    gera hashes e, opcionalmente, para/desabilita o servico e remove a role.
.DESCRIPTION
    Serve para a root e para as emissoras. O resultado vai para o disco de transferencia:
      <BackupRoot>\CABackup\  (DataBase\ + <CA>.p12 protegido por senha)
      <BackupRoot>\CAConfig.reg, docs\ (getreg, cainfo, templates, info.json), hashes.txt
    O backup online exige o servico rodando; por isso o -StopService vem logo depois, para
    nada ser emitido fora do backup. Cronometre a janela.
.EXAMPLE
    .\40-Origem-Backup.ps1 -StopService                  # root ou ensaio
    .\40-Origem-Backup.ps1 -StopService -UninstallRole   # emissora (estrategia A)
#>
#Requires -RunAsAdministrator
param(
    [string]$BackupRoot,      # padrao: <TransferPath>\backup-<HOST>-<data>
    [switch]$StopService,
    [switch]$UninstallRole
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
$timer = [Diagnostics.Stopwatch]::StartNew()

$info = Get-LabCAInfo
if (-not $BackupRoot) {
    $BackupRoot = Join-Path $Lab.TransferPath ('backup-{0}-{1}' -f $env:COMPUTERNAME, (Get-Date -Format 'yyyyMMdd-HHmm'))
}
if (Test-Path $BackupRoot) { throw "$BackupRoot ja existe. Use outra pasta." }
$docs = Join-Path $BackupRoot 'docs'
New-Item -ItemType Directory -Path $docs -Force | Out-Null
$BackupRoot = (Resolve-Path $BackupRoot).Path
Write-Host "CA: $($info.CAName)  ($($info.CATypeName))  em $(Get-LabLocalFqdn)" -ForegroundColor Cyan

function Save-Doc([string]$Name, [string[]]$ArgumentList) {
    (Invoke-Native certutil.exe $ArgumentList -AllowFail -Quiet).Output | Out-File (Join-Path $docs $Name) -Encoding utf8
}

Write-Step 'Documentando configuracao'
Save-Doc 'getreg-ca.txt'     @('-getreg', 'CA')
Save-Doc 'getreg-csp.txt'    @('-getreg', 'CA\CSP')
Save-Doc 'getreg-policy.txt' @('-getreg', 'policy')
Save-Doc 'getreg-exit.txt'   @('-getreg', 'exit')
Save-Doc 'cainfo.txt'        @('-cainfo')
$templates = @()
if ($info.IsEnterprise) {
    $out = (Invoke-Native certutil.exe @('-catemplates') -AllowFail -Quiet).Output
    $out | Out-File (Join-Path $docs 'catemplates.txt') -Encoding utf8
    $templates = @($out | ForEach-Object { if ($_ -match '^([^\s:]+):\s') { $Matches[1] } } | Where-Object { $_ -ne 'CertUtil' })
}
if (Test-Path "$env:windir\CAPolicy.inf") { Copy-Item "$env:windir\CAPolicy.inf" $docs }
Write-Ok "Documentacao em $docs"

if ($info.EditFlags -band $EDITF_SAN2) {
    Write-Warn 'EDITF_ATTRIBUTESUBJECTALTNAME2 esta habilitado (ESC6). O 41-Destino-Restaurar remove por padrao.'
}

Write-Step 'Contando registros do banco'
$issued  = Get-LabCertCount 20 $info.Config
$revoked = Get-LabCertCount 21 $info.Config
Write-Ok "Emitidos: $issued   Revogados: $revoked"

Write-Step 'Publicando CRL nova (garante folga durante a janela)'
Invoke-Native certutil.exe @('-crl') | Out-Null
if ($info.IsEnterprise) { Copy-LabCertEnrollToWeb }
# Copia da CertEnroll (CRL/cert atuais) para comparar o CRL Number depois: certutil -dump <arquivo.crl>
Copy-Item "$env:windir\System32\CertSrv\CertEnroll" (Join-Path $docs 'CertEnroll') -Recurse

Write-Step 'Backup de chave + banco (Backup-CARoleService)'
$pw1 = Read-Host 'Senha para proteger a chave privada (.p12)' -AsSecureString
$pw2 = Read-Host 'Confirme a senha' -AsSecureString
$plain1 = (New-Object System.Net.NetworkCredential('', $pw1)).Password
$plain2 = (New-Object System.Net.NetworkCredential('', $pw2)).Password
if ($plain1 -ne $plain2 -or $plain1.Length -lt 12) { throw 'Senhas diferentes ou com menos de 12 caracteres.' }
Remove-Variable plain1, plain2
$caBackup = Join-Path $BackupRoot 'CABackup'
New-Item -ItemType Directory -Path $caBackup -Force | Out-Null
$t = [Diagnostics.Stopwatch]::StartNew()
Backup-CARoleService -Path $caBackup -Password $pw1
Write-Ok "Backup concluido em $([int]$t.Elapsed.TotalSeconds)s: $caBackup"

if ($StopService) {
    Write-Step 'Parando e desabilitando o servico (evita emissao fora do backup e CA duplicada)'
    Stop-Service certsvc
    Set-Service certsvc -StartupType Disabled
    Write-Ok 'certsvc parado e desabilitado.'
}

Write-Step 'Exportando registro da CA'
Invoke-Native reg.exe @('export', "HKLM\SYSTEM\CurrentControlSet\Services\CertSvc\Configuration\$($info.CAName)", (Join-Path $BackupRoot 'CAConfig.reg'), '/y') -Quiet | Out-Null
Write-Ok 'CAConfig.reg'

$os = Get-CimInstance Win32_OperatingSystem
[ordered]@{
    CAName          = $info.CAName
    CAType          = $info.CAType
    CATypeName      = $info.CATypeName
    IsEnterprise    = $info.IsEnterprise
    SourceHost      = Get-LabLocalFqdn
    SourceShortName = $env:COMPUTERNAME
    SourceOS        = "$($os.Caption) $($os.Version)"
    BackupDate      = (Get-Date).ToString('s')
    Issued          = $issued
    Revoked         = $revoked
    Templates       = $templates
    CACertCount     = $info.CACertCount
    EditFlagsSan2   = [bool]($info.EditFlags -band $EDITF_SAN2)
} | ConvertTo-Json | Set-Content (Join-Path $docs 'info.json') -Encoding UTF8

Write-Step 'Hashes SHA-256 (integridade no transporte)'
$hashFile = Join-Path $BackupRoot 'hashes.txt'
Get-ChildItem $BackupRoot -Recurse -File | Where-Object FullName -ne $hashFile | ForEach-Object {
    '{0}  {1}' -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash, $_.FullName.Substring($BackupRoot.Length).TrimStart('\')
} | Set-Content $hashFile -Encoding UTF8
Write-Ok $hashFile

if ($UninstallRole) {
    Write-Step 'Removendo a configuracao da CA (nao apaga objetos do AD nem o NTAuth)'
    if (-not $StopService) { Stop-Service certsvc -ErrorAction SilentlyContinue }
    Uninstall-AdcsCertificationAuthority -Force | Out-Null
    Write-Ok 'Role AD CS desconfigurada.'
}

Write-Host ''
Write-Host "Tempo total: $([int]$timer.Elapsed.TotalMinutes) min $($timer.Elapsed.Seconds) s" -ForegroundColor Cyan
Write-Host "Backup: $BackupRoot" -ForegroundColor Cyan
if ($info.IsEnterprise) {
    Write-Host 'Mesmo hostname: Remove-Computer -UnjoinDomainCredential (Get-Credential) -WorkgroupName LAB -Restart; depois desligue esta VM.'
    Write-Host 'Hostname novo:  desligue esta VM (nao religue enquanto a nova estiver ativa).'
} else {
    Write-Host 'Root: desligue esta VM e guarde-a como fallback. Nunca ligue as duas roots ao mesmo tempo.'
}
