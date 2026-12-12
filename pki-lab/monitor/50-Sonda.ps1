<#
.SYNOPSIS
    Sonda continua de USO de certificados. Roda no cliente do lab ($Lab.ProbeHost: LAB-DC01 no
    perfil Enxuto, LAB-CLI01 no Completo) antes, durante e depois da migracao e grava uma linha CSV por teste - o relatorio (52) mostra quando e quanto cada
    servico ficou indisponivel.
.DESCRIPTION
    Testes por ciclo (padrao: 1 ciclo por minuto, via tarefa agendada como SYSTEM):
      HTTPS       curl.exe (Schannel, revogacao ESTRITA) em cada app do LabConfig (app01, app02)
      mTLS        curl.exe com o certificado de computador (autoenrollment) no site que exige cliente
      LDAPS       handshake TLS na porta 636 do DC, com checagem de revogacao
      CA-PING     certutil -ping pelo ALIAS (ca01/ca02) e pelo dNSHostName publicado no AD
                  (CN=Enrollment Services), que e o caminho usado pelo autoenrollment
      CRL         baixa cada CRL/delta por HTTP e registra quantas HORAS faltam para vencer
      EMISSAO     (a cada -EnrollEvery min) pede um certificado WebServer pelo alias de cada CA
      AMOSTRAS    (a cada -SamplesEvery min) certutil -verify -urlfetch nas amostras validas/revogadas
      AUTOENROLL  dias restantes do certificado de computador mais novo e qual CA emitiu
      ASSINATURA  (opcional, -SignedFile) Get-AuthenticodeSignature num script assinado
    A cada -ColdEvery ciclos o cache de URLs (CRL/AIA) e apagado antes dos testes ("cold"),
    simulando um cliente que ainda nao tem a CRL em cache; nos demais ciclos o cache e mantido
    ("warm"), como na maioria dos clientes. Os dois comportamentos importam.
.EXAMPLE
    .\50-Sonda.ps1 -Install -SamplesPath T:\amostras     # copia amostras e cria a tarefa (1/min)
    .\50-Sonda.ps1 -Once                                 # um ciclo, na tela
    .\50-Sonda.ps1 -Uninstall
#>
#Requires -RunAsAdministrator
param(
    [switch]$Once,
    [switch]$Install,
    [switch]$Uninstall,
    [string]$SamplesPath,
    [string]$SignedFile,
    [string]$OutDir = 'C:\PKI-Sonda',
    [int]$ColdEvery = 5,
    [int]$EnrollEvery = 5,
    [int]$SamplesEvery = 10
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Continue'
$taskName = 'LAB PKI Sonda'

# =====================================================================================
# Instalacao como tarefa agendada (SYSTEM, a cada minuto)
# =====================================================================================
if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Ok "Tarefa '$taskName' removida. Resultados continuam em $OutDir."
    return
}
if ($Install) {
    New-Item -ItemType Directory -Path $OutDir, "$OutDir\amostras" -Force | Out-Null
    if ($SamplesPath) {
        Copy-Item (Join-Path $SamplesPath '*') "$OutDir\amostras" -Recurse -Force
        Write-Ok "Amostras copiadas para $OutDir\amostras"
    }
    $kit = Split-Path $PSScriptRoot -Parent
    $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Once -OutDir `"$OutDir`" -ColdEvery $ColdEvery -EnrollEvery $EnrollEvery -SamplesEvery $SamplesEvery"
    if ($SignedFile) { $argList += " -SignedFile `"$SignedFile`"" }
    $action    = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argList -WorkingDirectory $kit
    $trigger   = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings  = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -StartWhenAvailable
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Write-Ok "Tarefa '$taskName' criada (1 ciclo/min como SYSTEM). CSV em $OutDir."
    Write-Host 'Deixe rodando pelo menos algumas horas ANTES da migracao para ter a linha de base.' -ForegroundColor Cyan
    return
}

# =====================================================================================
# Funcoes de teste
# =====================================================================================
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
$now    = (Get-Date).ToUniversalTime()
$cycle  = [int][Math]::Floor(($now - [datetime]'2020-01-01').TotalMinutes)
$cache  = if ($ColdEvery -gt 0 -and $cycle % $ColdEvery -eq 0) { 'cold' } else { 'warm' }
$csv    = Join-Path $OutDir ("sonda-{0}-{1}.csv" -f $env:COMPUTERNAME, $now.ToString('yyyyMMdd'))
$rows   = New-Object System.Collections.Generic.List[object]

function Add-Result([string]$Test, [string]$Target, [string]$Result, [double]$Ms, [string]$Detail, [string]$Value = '') {
    $rows.Add([pscustomobject]@{
        TimestampUtc = $now.ToString('yyyy-MM-ddTHH:mm:ssZ'); Host = $env:COMPUTERNAME; Cache = $cache
        Test = $Test; Target = $Target; Result = $Result; Ms = [int]$Ms; Value = $Value
        Detail = ($Detail -replace '[\r\n]+', ' ').Trim()
    })
}

function Measure-Block([scriptblock]$Block) {
    $sw = [Diagnostics.Stopwatch]::StartNew(); $out = & $Block; $sw.Stop()
    [pscustomobject]@{ Out = $out; Ms = $sw.Elapsed.TotalMilliseconds }
}

# Extrai thisUpdate/nextUpdate de uma CRL DER (sem depender do idioma do certutil).
function Read-DerHeader([byte[]]$B, [int]$Pos) {
    $len = [int]$B[$Pos + 1]; $hdr = 2
    if ($len -band 0x80) {
        $n = $len -band 0x7f; $len = 0
        for ($i = 0; $i -lt $n; $i++) { $len = ($len -shl 8) -bor $B[$Pos + 2 + $i] }
        $hdr = 2 + $n
    }
    [pscustomobject]@{ Tag = $B[$Pos]; Start = $Pos + $hdr; End = $Pos + $hdr + $len }
}
function ConvertFrom-DerTime([byte[]]$B, $H) {
    $s = [Text.Encoding]::ASCII.GetString($B, $H.Start, $H.End - $H.Start)
    $fmt = if ($H.Tag -eq 0x17) { 'yyMMddHHmmss\Z' } else { 'yyyyMMddHHmmss\Z' }
    [datetime]::ParseExact($s, $fmt, [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal)
}
function Get-CrlTimes([byte[]]$B) {
    $outer = Read-DerHeader $B 0
    $tbs   = Read-DerHeader $B $outer.Start
    $h     = Read-DerHeader $B $tbs.Start
    if ($h.Tag -eq 0x02) { $h = Read-DerHeader $B $h.End }     # version (opcional)
    $h     = Read-DerHeader $B $h.End                           # pula signature -> issuer
    $this  = Read-DerHeader $B $h.End                           # pula issuer -> thisUpdate
    $next  = Read-DerHeader $B $this.End
    [pscustomobject]@{
        ThisUpdate = ConvertFrom-DerTime $B $this
        NextUpdate = if ($next.Tag -in 0x17, 0x18) { ConvertFrom-DerTime $B $next } else { $null }
    }
}

# Handshake TLS com validacao de cadeia + revogacao (cliente "estrito").
function Test-TlsEndpoint([string]$HostName, [int]$Port) {
    $client = New-Object Net.Sockets.TcpClient
    try {
        $client.ReceiveTimeout = 10000; $client.SendTimeout = 10000
        $client.Connect($HostName, $Port)
        $script:tlsStatus = ''
        $cb = [Net.Security.RemoteCertificateValidationCallback]{
            param($s, $cert, $chain, $errors)
            $script:tlsStatus = (@($chain.ChainStatus | ForEach-Object { $_.Status }) -join ',')
            $script:tlsCert = New-Object Security.Cryptography.X509Certificates.X509Certificate2($cert)
            return ($errors -eq [Net.Security.SslPolicyErrors]::None)
        }
        $ssl = New-Object Net.Security.SslStream($client.GetStream(), $false, $cb)
        $ssl.AuthenticateAsClient($HostName, $null, [Security.Authentication.SslProtocols]::None, $true)
        $ssl.Dispose()
        [pscustomobject]@{ Ok = $true; Detail = "OK $($script:tlsCert.Issuer)" }
    } catch {
        [pscustomobject]@{ Ok = $false; Detail = "$($script:tlsStatus) $($_.Exception.InnerException.Message) $($_.Exception.Message)" }
    } finally { $client.Dispose() }
}

function Invoke-Curl([string[]]$CurlArgs) {
    $out = & curl.exe -s -S -o NUL -w '%{http_code}' --max-time 15 @CurlArgs 2>&1 | ForEach-Object { "$_" }
    [pscustomobject]@{ Exit = $LASTEXITCODE; Text = ($out -join ' ') }
}

# =====================================================================================
# Ciclo
# =====================================================================================
if ($cache -eq 'cold') { & certutil.exe -urlcache * delete 2>&1 | Out-Null }

# --- HTTPS e mTLS -------------------------------------------------------------------
$clientCert = Get-ChildItem Cert:\LocalMachine\My | Where-Object {
    $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) -and
    ($_.EnhancedKeyUsageList.ObjectId -contains '1.3.6.1.5.5.7.3.2') } | Sort-Object NotBefore | Select-Object -Last 1

foreach ($app in $Lab.Apps.Keys) {
    $fqdn = "$app.$($Lab.DomainFqdn)"
    if ($Lab.Apps[$app].ClientCert) {
        if (-not $clientCert) { Add-Result 'mTLS' $fqdn 'FAIL' 0 'sem certificado de computador com Client Authentication (autoenrollment)'; continue }
        $m = Measure-Block { Invoke-Curl @('--cert', "LocalMachine\MY\$($clientCert.Thumbprint)", "https://$fqdn/") }
        $ok = ($m.Out.Exit -eq 0 -and $m.Out.Text -match '^200')
        Add-Result 'mTLS' $fqdn $(if ($ok) { 'OK' } else { 'FAIL' }) $m.Ms "exit=$($m.Out.Exit) $($m.Out.Text)" $clientCert.Thumbprint
    } else {
        $m = Measure-Block { Invoke-Curl @("https://$fqdn/") }
        $ok = ($m.Out.Exit -eq 0 -and $m.Out.Text -match '^200')
        Add-Result 'HTTPS' $fqdn $(if ($ok) { 'OK' } else { 'FAIL' }) $m.Ms "exit=$($m.Out.Exit) $($m.Out.Text)"
    }
}

# --- LDAPS (certificado do DC, autoenrollment Kerberos Authentication) ----------------
$dc = "LAB-DC01.$($Lab.DomainFqdn)"
$m = Measure-Block { Test-TlsEndpoint $dc 636 }
Add-Result 'LDAPS' "${dc}:636" $(if ($m.Out.Ok) { 'OK' } else { 'FAIL' }) $m.Ms $m.Out.Detail

# --- Disponibilidade das emissoras -----------------------------------------------------
# (a) pelo ALIAS, como aplicacoes/pessoas chegam na CA
foreach ($alias in $Lab.CaAliases.Keys) {
    $cfg = "$alias.$($Lab.DomainFqdn)\$($Lab.CaAliases[$alias].CAName)"
    $m = Measure-Block { & certutil.exe -config $cfg -ping 2>&1 | Out-Null; $LASTEXITCODE }
    Add-Result 'CA-PING-ALIAS' $cfg $(if ($m.Out -eq 0) { 'OK' } else { 'FAIL' }) $m.Ms "exit=$($m.Out)"
    $r = Resolve-DnsName "$alias.$($Lab.DomainFqdn)" -DnsOnly -ErrorAction SilentlyContinue | Where-Object Type -eq 'A' | Select-Object -First 1
    Add-Result 'DNS-ALIAS' "$alias.$($Lab.DomainFqdn)" $(if ($r) { 'OK' } else { 'FAIL' }) 0 "$($r.Name)" "$($r.IPAddress)"
}
# (b) pelo objeto em CN=Enrollment Services, que e o que o AUTOENROLLMENT usa (dNSHostName)
try {
    $cfgNC = ([ADSI]'LDAP://RootDSE').configurationNamingContext
    $s = New-Object DirectoryServices.DirectorySearcher([ADSI]"LDAP://CN=Enrollment Services,CN=Public Key Services,CN=Services,$cfgNC", '(objectClass=pKIEnrollmentService)')
    foreach ($e in $s.FindAll()) {
        $cfg = "$($e.Properties['dnshostname'][0])\$($e.Properties['cn'][0])"
        $m = Measure-Block { & certutil.exe -config $cfg -ping 2>&1 | Out-Null; $LASTEXITCODE }
        Add-Result 'CA-PING-AD' $cfg $(if ($m.Out -eq 0) { 'OK' } else { 'FAIL' }) $m.Ms "exit=$($m.Out)"
    }
} catch { Add-Result 'CA-PING-AD' 'CN=Enrollment Services' 'FAIL' 0 $_.Exception.Message }

# --- Folga das CRLs publicadas por HTTP -------------------------------------------------
try {
    $index = Invoke-WebRequest -Uri "http://$(Get-LabPkiFqdn)/CertEnroll/" -UseBasicParsing -TimeoutSec 10
    $crlLinks = @($index.Links.href | Where-Object { $_ -match '\.crl$' } | Select-Object -Unique)
    foreach ($href in $crlLinks) {
        $name = [uri]::UnescapeDataString(($href -split '/')[-1])
        $url  = "http://$(Get-LabPkiFqdn)/CertEnroll/$([uri]::EscapeDataString($name))"
        try {
            $m = Measure-Block { , (Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 10).Content }
            $bytes = [byte[]]$m.Out
            $t = Get-CrlTimes $bytes
            $hours = [Math]::Round(($t.NextUpdate - (Get-Date).ToUniversalTime()).TotalHours, 1)
            $res = if ($hours -le 0) { 'FAIL' } elseif ($hours -lt 24) { 'WARN' } else { 'OK' }
            Add-Result 'CRL' $name $res $m.Ms "thisUpdate=$($t.ThisUpdate.ToString('s'))Z nextUpdate=$($t.NextUpdate.ToString('s'))Z" "$hours"
        } catch { Add-Result 'CRL' $name 'FAIL' 0 $_.Exception.Message }
    }
} catch { Add-Result 'CRL' "http://$(Get-LabPkiFqdn)/CertEnroll/" 'FAIL' 0 $_.Exception.Message }

# --- Emissao pelo alias (periodica) ---------------------------------------------------
if ($EnrollEvery -gt 0 -and $cycle % $EnrollEvery -eq 0) {
    $work = Join-Path $env:TEMP 'lab-sonda'
    New-Item -ItemType Directory -Path $work -Force | Out-Null
    foreach ($alias in $Lab.CaAliases.Keys) {
        $cfg = "$alias.$($Lab.DomainFqdn)\$($Lab.CaAliases[$alias].CAName)"
        $inf = Join-Path $work 's.inf'; $req = Join-Path $work 's.req'; $cer = Join-Path $work 's.cer'
        Remove-Item $req, $cer -ErrorAction SilentlyContinue
        @"
[NewRequest]
Subject = "CN=sonda-$($env:COMPUTERNAME.ToLower())-$cycle.$($Lab.DomainFqdn)"
KeyLength = 2048
MachineKeySet = TRUE
RequestType = PKCS10

[RequestAttributes]
CertificateTemplate = WebServer
"@ | Set-Content $inf -Encoding ASCII
        $m = Measure-Block {
            & certreq.exe -new -q -f $inf $req 2>&1 | Out-Null
            $o = & certreq.exe -submit -q -f -config $cfg $req $cer 2>&1 | ForEach-Object { "$_" }
            [pscustomobject]@{ Exit = $LASTEXITCODE; Text = ($o | Select-Object -Last 2) -join ' ' }
        }
        $ok = ($m.Out.Exit -eq 0 -and (Test-Path $cer))
        Add-Result 'EMISSAO' $cfg $(if ($ok) { 'OK' } else { 'FAIL' }) $m.Ms $m.Out.Text
    }
    Get-ChildItem Cert:\LocalMachine\REQUEST -ErrorAction SilentlyContinue | Remove-Item -DeleteKey -ErrorAction SilentlyContinue
}

# --- Amostras emitidas antes da migracao (periodico) ----------------------------------
if ($SamplesEvery -gt 0 -and $cycle % $SamplesEvery -eq 0 -and (Test-Path "$OutDir\amostras")) {
    foreach ($f in Get-ChildItem "$OutDir\amostras" -Recurse -Filter *.cer) {
        $expectRevoked = ($f.Directory.Name -eq 'revogados')
        $m = Measure-Block {
            $o = & certutil.exe -verify -urlfetch $f.FullName 2>&1 | ForEach-Object { "$_" }
            [pscustomobject]@{ Lines = $o; Exit = $LASTEXITCODE }
        }
        $text = $m.Out.Lines -join "`n"
        $errs = @($m.Out.Lines | Where-Object { $_ -match '0x8[0-9a-fA-F]{7}' } | Select-Object -Unique)
        $target = "$($f.Directory.Parent.Name)\$($f.Name)"
        if ($expectRevoked) {
            $res = if ($text -match $CRYPT_E_REVOKED) { 'OK' } else { 'FAIL' }
            Add-Result 'AMOSTRA-REVOGADA' $target $res $m.Ms ($errs -join ' | ')
        } else {
            # exit != 0: cadeia invalida (revogacao offline, expirado, nao confiavel).
            # exit = 0 com erros: valida, mas alguma URL falhou (ex.: LDAP do host antigo).
            $res = if ($m.Out.Exit -ne 0) { 'FAIL' } elseif ($errs) { 'WARN' } else { 'OK' }
            Add-Result 'AMOSTRA-VALIDA' $target $res $m.Ms ("exit=$($m.Out.Exit) " + ($errs -join ' | '))
        }
    }
}

# --- Autoenrollment: certificado de computador -----------------------------------------
if ($clientCert) {
    $days = [Math]::Round(($clientCert.NotAfter - (Get-Date)).TotalDays, 1)
    Add-Result 'AUTOENROLL' 'LocalMachine\My (Client Auth)' $(if ($days -gt 0) { 'OK' } else { 'FAIL' }) 0 "emitido por $($clientCert.Issuer) em $($clientCert.NotBefore.ToString('s'))" "$days"
} else {
    Add-Result 'AUTOENROLL' 'LocalMachine\My (Client Auth)' 'FAIL' 0 'nenhum certificado de computador com Client Authentication'
}

# --- Assinatura de codigo (opcional) -----------------------------------------------------
if ($SignedFile -and (Test-Path $SignedFile)) {
    $m = Measure-Block { Get-AuthenticodeSignature $SignedFile }
    Add-Result 'ASSINATURA' $SignedFile $(if ($m.Out.Status -eq 'Valid') { 'OK' } else { 'FAIL' }) $m.Ms "$($m.Out.Status) $($m.Out.StatusMessage)"
}

# =====================================================================================
$rows | Export-Csv -Path $csv -NoTypeInformation -Append -Encoding UTF8
if ($Once -and [Environment]::UserInteractive) {
    $rows | Format-Table Test, Target, Result, Ms, Value, Detail -AutoSize -Wrap
}
