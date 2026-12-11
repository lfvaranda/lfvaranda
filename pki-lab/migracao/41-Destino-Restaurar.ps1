<#
.SYNOPSIS
    Servidor de DESTINO (2022): confere integridade, instala a CA com a chave existente,
    restaura o banco e o registro (ajustando CAServerName) e faz os acertos de AD/web.
.DESCRIPTION
    Pre-requisitos:
      - Root: VM nova em workgroup, SEM rede, mesmo hostname da antiga (recomendado).
      - Emissora: VM nova no dominio, executar como Enterprise Admin. Mesmo hostname
        (a antiga ja saiu do dominio) ou hostname novo (a antiga desligada).
    Por padrao remove o EDITF_ATTRIBUTESUBJECTALTNAME2 (ESC6) se vier no registro.
.PARAMETER SkipInstall
    Use se voce instalou a CA pelo assistente grafico (ex.: CA renovada com varias chaves,
    em que e preciso escolher o certificado mais recente). O script segue do restore do banco.
.PARAMETER FixEnrollmentObject
    Atualiza o dNSHostName do objeto em CN=Enrollment Services se o hostname mudou.
.PARAMETER PublishToOldLdapContainer
    Hostname novo: tambem publica a CRL no container LDAP antigo (CN=<host antigo>,CN=CDP),
    para que certificados ja emitidos (com %2 = host antigo na URL) continuem achando a CRL.
.EXAMPLE
    .\41-Destino-Restaurar.ps1 -BackupRoot T:\backup-CA-SUB02-20261211-1030 -FixEnrollmentObject -PublishToOldLdapContainer
#>
#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory)][string]$BackupRoot,
    [switch]$SkipInstall,
    [switch]$FixEnrollmentObject,
    [switch]$PublishToOldLdapContainer,
    [switch]$KeepUnsafeEditFlags
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
$timer = [Diagnostics.Stopwatch]::StartNew()

$BackupRoot = (Resolve-Path $BackupRoot).Path
$src = Get-Content (Join-Path $BackupRoot 'docs\info.json') -Raw | ConvertFrom-Json
$caBackup = Join-Path $BackupRoot 'CABackup'
$newFqdn  = Get-LabLocalFqdn
$sameHost = ($newFqdn -ieq $src.SourceHost)
$cs = Get-CimInstance Win32_ComputerSystem

Write-Host "CA: $($src.CAName) ($($src.CATypeName))" -ForegroundColor Cyan
Write-Host "Origem: $($src.SourceHost)  ->  Destino: $newFqdn  ($(if ($sameHost) { 'mesmo hostname' } else { 'HOSTNAME NOVO' }))" -ForegroundColor Cyan

# ---------------------------------------------------------------------------
Write-Step 'Pre-checagens'
if ($src.IsEnterprise -and -not $cs.PartOfDomain) { throw 'CA enterprise: ingresse este servidor no dominio antes.' }
if (-not $src.IsEnterprise -and $cs.PartOfDomain) { Write-Warn 'Root offline nao deveria estar no dominio.' }
$existing = (Get-ItemProperty $CertSvcConfigKey -ErrorAction SilentlyContinue).Active
if ($existing -and -not $SkipInstall) { throw "Ja existe CA configurada aqui ('$existing'). Use -SkipInstall se foi intencional." }

$hashFile = Join-Path $BackupRoot 'hashes.txt'
$bad = 0
Get-Content $hashFile | Where-Object { $_ -match '^([0-9A-F]{64})  (.+)$' } | ForEach-Object {
    $expected = $Matches[1]; $rel = $Matches[2]
    $path = Join-Path $BackupRoot $rel
    if (-not (Test-Path $path) -or (Get-FileHash $path -Algorithm SHA256).Hash -ne $expected) { Write-Fail "Hash divergente: $rel"; $bad++ }
}
if ($bad) { throw "$bad arquivo(s) com hash divergente. Backup corrompido ou alterado: NAO prossiga." }
Write-Ok 'Integridade do backup conferida (SHA-256).'

# ---------------------------------------------------------------------------
if (-not $SkipInstall) {
    Write-Step 'Instalando AD CS com a chave existente'
    $p12 = Get-ChildItem $caBackup -Filter *.p12 | Select-Object -First 1
    if (-not $p12) { throw "Nenhum .p12 em $caBackup" }
    $pw = Read-Host "Senha do $($p12.Name)" -AsSecureString

    # CA renovada pode ter varias chaves no .p12: nesse caso o assistente grafico e mais seguro.
    try {
        $col = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        $col.Import($p12.FullName, (New-Object System.Net.NetworkCredential('', $pw)).Password,
            [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet)
        $withKey = @($col | Where-Object HasPrivateKey)
        Write-Ok "$($withKey.Count) certificado(s) com chave privada no .p12"
        if ($withKey.Count -gt 1) {
            throw "CA com $($withKey.Count) chaves (renovada). Instale pelo Server Manager escolhendo 'chave existente' e o certificado mais recente; depois rode este script com -SkipInstall."
        }
    } catch [System.Security.Cryptography.CryptographicException] {
        throw "Nao foi possivel abrir o .p12 (senha errada?): $($_.Exception.Message)"
    }

    if (Test-Path (Join-Path $BackupRoot 'docs\CAPolicy.inf')) {
        Copy-Item (Join-Path $BackupRoot 'docs\CAPolicy.inf') "$env:windir\CAPolicy.inf" -Force
        Write-Ok 'CAPolicy.inf restaurado.'
    }
    Install-WindowsFeature ADCS-Cert-Authority -IncludeManagementTools | Out-Null
    Install-AdcsCertificationAuthority -CAType $src.CATypeName -CertFile $p12.FullName -CertFilePassword $pw -Force | Out-Null
    Write-Ok 'CA instalada com o certificado/chave originais.'
}

# ---------------------------------------------------------------------------
Write-Step 'Restaurando o banco (Restore-CARoleService -DatabaseOnly)'
Stop-Service certsvc -ErrorAction SilentlyContinue
$t = [Diagnostics.Stopwatch]::StartNew()
Restore-CARoleService -Path $caBackup -DatabaseOnly -Force
Write-Ok "Banco restaurado em $([int]$t.Elapsed.TotalSeconds)s"

# ---------------------------------------------------------------------------
Write-Step 'Registro da CA (revisado antes do import)'
$regText = Get-Content (Join-Path $BackupRoot 'CAConfig.reg') -Raw -Encoding Unicode
$regText = [regex]::Replace($regText, '"CAServerName"="[^"]*"', ('"CAServerName"="{0}"' -f $newFqdn))
Write-Ok "CAServerName -> $newFqdn"

$m = [regex]::Match($regText, '"EditFlags"=dword:([0-9a-fA-F]{8})')
if ($m.Success) {
    $flags = [Convert]::ToInt64($m.Groups[1].Value, 16)
    if (($flags -band $EDITF_SAN2) -and -not $KeepUnsafeEditFlags) {
        $newFlags = $flags -band (-bnot [int64]$EDITF_SAN2)
        $regText = $regText.Replace($m.Value, ('"EditFlags"=dword:{0:x8}' -f $newFlags))
        Write-Warn 'EDITF_ATTRIBUTESUBJECTALTNAME2 removido (ESC6). Use -KeepUnsafeEditFlags para manter.'
    }
}
$regOut = Join-Path $env:TEMP 'CAConfig-destino.reg'
Set-Content -Path $regOut -Value $regText -Encoding Unicode
Invoke-Native reg.exe @('import', $regOut) -Quiet | Out-Null
Copy-Item $regOut (Join-Path $BackupRoot ("CAConfig-importado-{0}.reg" -f $env:COMPUTERNAME)) -Force
Write-Ok 'Registro importado (copia do .reg aplicado salva no backup).'

if ($PublishToOldLdapContainer -and -not $sameHost) {
    & (Join-Path $PSScriptRoot '43-Publicar-LDAP-Legado.ps1') -OldHostName $src.SourceShortName -NoRestart
}

# ---------------------------------------------------------------------------
Write-Step 'Iniciando a CA'
Set-Service certsvc -StartupType Automatic
Start-Service certsvc
Wait-CertSvc

if ($src.IsEnterprise) {
    Write-Step 'Checagens no AD'
    $cfgNC = ([ADSI]'LDAP://RootDSE').configurationNamingContext
    $searcher = New-Object DirectoryServices.DirectorySearcher([ADSI]"LDAP://CN=Enrollment Services,CN=Public Key Services,CN=Services,$cfgNC")
    $searcher.Filter = "(&(objectClass=pKIEnrollmentService)(cn=$(ConvertTo-LdapFilterValue $src.CAName)))"
    $es = $searcher.FindOne()
    if (-not $es) { Write-Fail 'Objeto da CA nao encontrado em CN=Enrollment Services.' }
    else {
        $entry = $es.GetDirectoryEntry()
        $dnsHost = "$($entry.dNSHostName)"
        if ($dnsHost -ieq $newFqdn) { Write-Ok "Enrollment Services dNSHostName = $dnsHost" }
        elseif ($FixEnrollmentObject) {
            $entry.Put('dNSHostName', $newFqdn); $entry.SetInfo()
            Write-Ok "Enrollment Services dNSHostName: $dnsHost -> $newFqdn"
        } else { Write-Warn "Enrollment Services aponta para '$dnsHost'. Rode de novo com -FixEnrollmentObject." }
    }

    $group = [ADSI]"LDAP://<SID=$(Get-LabDomainGroupSid 517)>"
    $me = ([ADSISearcher]"(&(objectCategory=computer)(sAMAccountName=$($env:COMPUTERNAME)$))").FindOne().Properties['distinguishedname'][0]
    if (@($group.member) -contains $me) { Write-Ok 'Conta de computador esta em Cert Publishers.' }
    else { Write-Warn 'Conta de computador NAO esta em Cert Publishers (publicacao de CRL no AD vai falhar).' }

    Invoke-Native klist.exe @('-li', '0x3e7', 'purge') -AllowFail -Quiet | Out-Null
    Restart-Service certsvc
    Wait-CertSvc
}

# ---------------------------------------------------------------------------
Write-Step 'Publicando CRL'
Invoke-Native certutil.exe @('-crl') | Out-Null
if ($src.IsEnterprise) {
    Copy-LabCertEnrollToWeb
} else {
    $dst = Join-Path $Lab.TransferPath 'root'
    New-Item -ItemType Directory -Path $dst -Force | Out-Null
    Get-ChildItem "$env:windir\System32\CertSrv\CertEnroll" -File | Where-Object Extension -in '.crt', '.crl' | Copy-Item -Destination $dst -Force
    Write-Ok "CRL/cert da root copiados para $dst (publique com build\12-Publicar-Root.ps1)"
}

# ---------------------------------------------------------------------------
Write-Step 'Comparando com a origem'
$config  = "$newFqdn\$($src.CAName)"
$issued  = Get-LabCertCount 20 $config
$revoked = Get-LabCertCount 21 $config
if ($issued -ge $src.Issued)   { Write-Ok "Emitidos: $issued (origem $($src.Issued))" }   else { Write-Fail "Emitidos: $issued (origem $($src.Issued))" }
if ($revoked -ge $src.Revoked) { Write-Ok "Revogados: $revoked (origem $($src.Revoked))" } else { Write-Fail "Revogados: $revoked (origem $($src.Revoked))" }
if ($src.IsEnterprise -and $src.Templates) {
    $now = @((Invoke-Native certutil.exe @('-catemplates') -AllowFail -Quiet).Output |
        ForEach-Object { if ($_ -match '^([^\s:]+):\s') { $Matches[1] } } | Where-Object { $_ -ne 'CertUtil' })
    $missing = @($src.Templates | Where-Object { $_ -notin $now })
    if ($missing) { Write-Fail "Templates nao publicados: $($missing -join ', ')  (Add-CATemplate -Name <nome> -Force)" }
    else { Write-Ok "Templates: $($now.Count) publicados, iguais a origem." }
}

if (-not $sameHost) {
    Write-Host ''
    Write-Warn 'Hostname mudou. Confira:'
    Write-Host '   - URLs LDAP com %2 (CN=<host>,CN=CDP): certificados antigos apontam para o container do host antigo.'
    Write-Host '   - URLs HTTP/arquivos com %1 (nome do servidor): certificados antigos apontam para o nome antigo.'
    Write-Host '   - Config strings "host\CA" em NDES, Intune Connector, scripts, appliances.'
}
Write-Host ''
Write-Host "Tempo total: $([int]$timer.Elapsed.TotalMinutes) min $($timer.Elapsed.Seconds) s. Proximo: migracao\42-Validar.ps1" -ForegroundColor Cyan
