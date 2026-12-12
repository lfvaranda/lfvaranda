<#
.SYNOPSIS
    Validacao pos-migracao. Rode na CA migrada e tambem num cliente do dominio (a maquina da sonda).
.DESCRIPTION
    Na CA (se houver CA neste servidor):
      - servico, ping, validade/algoritmo do certificado da CA, EDITF inseguro
      - contagem de emitidos/revogados e templates x origem (-BaselinePath = docs\info.json)
      - URLs HTTP de CDP/AIA (base e delta) respondendo
      - (enterprise) dNSHostName em Enrollment Services
    Em qualquer membro do dominio:
      - certutil -verify -urlfetch nas amostras pre-migracao: validos precisam validar SEM erros
        de URL; revogados precisam aparecer como revogados (0x80092010)
      - -TestEnrollConfig: emite um certificado novo (WebServer) e valida o CDP/AIA dele
    Sai com codigo 1 se houver alguma FALHA.
.EXAMPLE
    .\42-Validar.ps1 -BaselinePath T:\backup-CA-SUB01-...\docs\info.json -SamplesPath T:\amostras
    .\42-Validar.ps1 -SamplesPath T:\amostras -TestEnrollConfig 'ca-sub01.pkilab.local\PKILAB Issuing CA 01'
    .\42-Validar.ps1 -BaselinePath T:\backup-CA-ROOT-...\docs\info.json -SkipHttp    # root offline
#>
#Requires -RunAsAdministrator
param(
    [string]$BaselinePath,
    [string]$SamplesPath,
    [string]$TestEnrollConfig,
    [switch]$SkipHttp
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
$script:fails = 0; $script:warns = 0
function Fail([string]$m) { Write-Fail $m; $script:fails++ }
function Warn([string]$m) { Write-Warn $m; $script:warns++ }

# Testa uma amostra com certutil -verify -urlfetch. Retorna a saida.
function Test-Sample([string]$File, [bool]$ExpectRevoked) {
    $res = Invoke-Native certutil.exe @('-verify', '-urlfetch', $File) -AllowFail -Quiet
    $text = $res.Output -join "`n"
    $name = Split-Path $File -Leaf
    if ($ExpectRevoked) {
        if ($text -match $CRYPT_E_REVOKED) { Write-Ok "Revogado reconhecido: $name" }
        else { Fail "Deveria constar como REVOGADO: $name (exit $($res.ExitCode))" }
        return
    }
    $urlErrors = @($res.Output | Where-Object { $_ -match '0x8[0-9a-fA-F]{7}' } | Select-Object -Unique)
    if ($res.ExitCode -ne 0) {
        Fail "Nao validou: $name (exit $($res.ExitCode))"
        $urlErrors | Select-Object -First 6 | ForEach-Object { Write-Host "          $_" }
    } elseif ($urlErrors) {
        Warn "Valida, mas com URL(s) falhando: $name"
        $res.Output | Where-Object { $_ -match '0x8[0-9a-fA-F]{7}|ldap:///|http://' } | Select-Object -First 12 | ForEach-Object { Write-Host "          $_" }
    } else { Write-Ok "Valido, todas as URLs OK: $name" }
}

$baseline = $null
if ($BaselinePath) { $baseline = Get-Content $BaselinePath -Raw | ConvertFrom-Json }

# ===========================================================================
$hasCA = [bool](Get-ItemProperty $CertSvcConfigKey -ErrorAction SilentlyContinue).Active
if ($hasCA) {
    $ci = Get-LabCAInfo
    Write-Step "CA local: $($ci.Config)"

    if ((Get-Service certsvc).Status -eq 'Running') { Write-Ok 'certsvc em execucao' } else { Fail 'certsvc parado' }
    & certutil.exe -config $ci.Config -ping 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Ok 'Interface ICertRequest responde (ping)' } else { Fail 'certutil -ping falhou' }

    $tmp = Join-Path $env:TEMP 'lab-ca-atual.cer'
    Invoke-Native certutil.exe @('-f', '-ca.cert', $tmp) -Quiet | Out-Null
    $caCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($tmp)
    $days = [int]($caCert.NotAfter - (Get-Date)).TotalDays
    $alg  = $caCert.SignatureAlgorithm.FriendlyName
    $msg  = "Certificado da CA valido ate $($caCert.NotAfter.ToString('yyyy-MM-dd')) ($days dias), $alg"
    if ($days -lt 0) { Fail $msg } elseif ($days -lt 730) { Warn "$msg - menos de 2 anos" } else { Write-Ok $msg }
    if ($alg -match 'sha1') { Warn 'Assinatura SHA-1 no certificado da CA' }

    if ($ci.EditFlags -band $EDITF_SAN2) { Fail 'EDITF_ATTRIBUTESUBJECTALTNAME2 habilitado (ESC6)' } else { Write-Ok 'EDITF_ATTRIBUTESUBJECTALTNAME2 desabilitado' }

    if ($baseline) {
        $issued  = Get-LabCertCount 20 $ci.Config
        $revoked = Get-LabCertCount 21 $ci.Config
        if ($issued -ge $baseline.Issued)   { Write-Ok "Emitidos $issued (origem $($baseline.Issued))" }   else { Fail "Emitidos $issued < origem $($baseline.Issued)" }
        if ($revoked -ge $baseline.Revoked) { Write-Ok "Revogados $revoked (origem $($baseline.Revoked))" } else { Fail "Revogados $revoked < origem $($baseline.Revoked)" }
        if ($ci.IsEnterprise -and $baseline.Templates) {
            $now = @((Invoke-Native certutil.exe @('-catemplates') -AllowFail -Quiet).Output |
                ForEach-Object { if ($_ -match '^([^\s:]+):\s') { $Matches[1] } } | Where-Object { $_ -ne 'CertUtil' })
            $missing = @($baseline.Templates | Where-Object { $_ -notin $now })
            if ($missing) { Fail "Templates faltando: $($missing -join ', ')" } else { Write-Ok "Templates iguais a origem ($($now.Count))" }
        }
    }

    # URLs HTTP que entram nos certificados emitidos (flag 2) - base e delta
    if (-not $SkipHttp) {
        $reg = Get-ItemProperty (Join-Path $CertSvcConfigKey $ci.CAName)
        $short = ($ci.CAServerName -split '\.')[0]
        $suffix4 = if ($ci.CACertCount -gt 1) { "($($ci.CACertCount - 1))" } else { '' }
        $urls = New-Object System.Collections.Generic.List[string]
        foreach ($e in @($reg.CRLPublicationURLs)) {
            if ($e -match '^(\d+):(http://.+)$' -and ([int]$Matches[1] -band 2)) {
                $u = $Matches[2]
                $urls.Add($u.Replace('%9', ''))
                if ($reg.CRLDeltaPeriodUnits -gt 0 -and ([int]$Matches[1] -band 4)) { $urls.Add($u.Replace('%9', '+')) }
            }
        }
        foreach ($e in @($reg.CACertPublicationURLs)) {
            if ($e -match '^(\d+):(http://.+)$' -and ([int]$Matches[1] -band 2)) { $urls.Add($Matches[2]) }
        }
        foreach ($u in $urls) {
            $full = $u.Replace('%1', $ci.CAServerName).Replace('%2', $short).Replace('%3', $ci.CAName).Replace('%4', $suffix4).Replace('%8', '').Replace(' ', '%20')
            try { $r = Invoke-WebRequest -Uri $full -UseBasicParsing -Method Head; Write-Ok "HTTP $($r.StatusCode) $full" }
            catch { Fail "HTTP inacessivel: $full" }
        }
    }

    if ($ci.IsEnterprise) {
        $cfgNC = ([ADSI]'LDAP://RootDSE').configurationNamingContext
        $s = New-Object DirectoryServices.DirectorySearcher([ADSI]"LDAP://CN=Enrollment Services,CN=Public Key Services,CN=Services,$cfgNC")
        $s.Filter = "(&(objectClass=pKIEnrollmentService)(cn=$(ConvertTo-LdapFilterValue $ci.CAName)))"
        $es = $s.FindOne()
        $dnsHost = if ($es) { "$($es.Properties['dnshostname'][0])" } else { '' }
        if ($dnsHost -ieq (Get-LabLocalFqdn)) { Write-Ok "Enrollment Services aponta para $dnsHost" } else { Fail "Enrollment Services aponta para '$dnsHost'" }
    }
    Remove-Item $tmp -ErrorAction SilentlyContinue
}

# ===========================================================================
if ($SamplesPath) {
    Write-Step "Amostras pre-migracao em $SamplesPath (certutil -verify -urlfetch)"
    Invoke-Native certutil.exe @('-urlcache', '*', 'delete') -AllowFail -Quiet | Out-Null   # evita CRL em cache
    $valid   = @(Get-ChildItem $SamplesPath -Recurse -Filter *.cer | Where-Object { $_.Directory.Name -eq 'validos' })
    $revoked = @(Get-ChildItem $SamplesPath -Recurse -Filter *.cer | Where-Object { $_.Directory.Name -eq 'revogados' })
    if (-not ($valid + $revoked)) { Warn 'Nenhuma amostra encontrada (esperado ...\validos\*.cer e ...\revogados\*.cer).' }
    foreach ($f in $valid)   { Test-Sample $f.FullName $false }
    foreach ($f in $revoked) { Test-Sample $f.FullName $true }
}

# ===========================================================================
if ($TestEnrollConfig) {
    Write-Step "Emissao de teste em $TestEnrollConfig (template WebServer)"
    $work = Join-Path $env:TEMP 'lab-teste-emissao'
    New-Item -ItemType Directory -Path $work -Force | Out-Null
    $cn = "teste-pos-migracao-$(Get-Date -Format yyyyMMddHHmmss).$($Lab.DomainFqdn)"
    @"
[NewRequest]
Subject = "CN=$cn"
KeyLength = 2048
MachineKeySet = TRUE
RequestType = PKCS10

[RequestAttributes]
CertificateTemplate = WebServer
"@ | Set-Content (Join-Path $work 't.inf') -Encoding ASCII
    $r1 = Invoke-Native certreq.exe @('-new', '-q', '-f', (Join-Path $work 't.inf'), (Join-Path $work 't.req')) -AllowFail -Quiet
    $r2 = Invoke-Native certreq.exe @('-submit', '-q', '-f', '-config', $TestEnrollConfig, (Join-Path $work 't.req'), (Join-Path $work 't.cer')) -AllowFail -Quiet
    if ($r1.ExitCode -eq 0 -and $r2.ExitCode -eq 0 -and (Test-Path (Join-Path $work 't.cer'))) {
        Write-Ok "Emitido: CN=$cn"
        Test-Sample (Join-Path $work 't.cer') $false
    } else {
        Fail "Emissao falhou: $(($r2.Output | Select-Object -Last 3) -join ' ')"
    }
    Get-ChildItem Cert:\LocalMachine\REQUEST -ErrorAction SilentlyContinue | Remove-Item -DeleteKey -ErrorAction SilentlyContinue
}

# ===========================================================================
Write-Host ''
$color = if ($script:fails) { 'Red' } elseif ($script:warns) { 'Yellow' } else { 'Green' }
Write-Host "Resultado: $($script:fails) falha(s), $($script:warns) aviso(s)" -ForegroundColor $color
Write-Host 'Complete com: pkiview.msc (tudo verde), autoenrollment no cliente (certutil -pulse) e Event Viewer (CertificationAuthority).'
if ($script:fails) { exit 1 }
