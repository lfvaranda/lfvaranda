<#
.SYNOPSIS
    Servidor web do lab (LAB-DC01 no perfil Enxuto, LAB-WEB01 no Completo): publica as
    aplicacoes que CONSOMEM certificados da PKI, para a sonda medir o impacto real da migracao:
      - app01 / app02 : HTTPS com certificado emitido pela emissora 01 / 02
      - mtls          : HTTPS exigindo certificado de CLIENTE (o http.sys checa a revogacao dele)
.DESCRIPTION
    Rode como Domain Admin depois que as emissoras estiverem no ar e os aliases criados
    (migracao\44-Alias-CA.ps1). O pedido de certificado vai pelo ALIAS da CA (ex.: ca01), como
    fariam aplicacoes reais; se o alias nao responder, usa o hostname atual (Target).
    Requer os CNAMEs app01/app02/mtls (build\02-DC-Configurar.ps1).
.EXAMPLE
    .\31-Consumidores.ps1
    .\31-Consumidores.ps1 -Renew      # pede certificados novos (ex.: depois da migracao)
#>
#Requires -RunAsAdministrator
param([switch]$Renew)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'

$appcmd = "$env:windir\system32\inetsrv\appcmd.exe"
$iisAppId = '{4dc3e181-e14b-4a21-b022-59fc669b0914}'
$work = Join-Path $env:TEMP 'lab-consumidores'
New-Item -ItemType Directory -Path $work -Force | Out-Null

function Get-CaConfigForAlias([string]$Alias) {
    $a = $Lab.CaAliases[$Alias]
    $viaAlias = "$Alias.$($Lab.DomainFqdn)\$($a.CAName)"
    & certutil.exe -config $viaAlias -ping 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { return $viaAlias }
    $viaHost = "$($a.Target).$($Lab.DomainFqdn)\$($a.CAName)"
    Write-Warn "Alias $Alias nao respondeu; usando $viaHost (rode migracao\44-Alias-CA.ps1)."
    $viaHost
}

# SOMENTE LAB: a sonda roda como SYSTEM e pede certificados WebServer pelo alias para medir a
# disponibilidade de emissao. Concede Enroll no template WebServer a Domain Computers (515) e a
# Domain Controllers (516): no perfil Enxuto a sonda roda no LAB-DC01, que nao e Domain Computers.
Write-Step 'Lab: Enroll para Domain Computers e Domain Controllers no template WebServer (usado pela sonda)'
$cfgNC = ([ADSI]'LDAP://RootDSE').configurationNamingContext
$tpl = [ADSI]"LDAP://CN=WebServer,CN=Certificate Templates,CN=Public Key Services,CN=Services,$cfgNC"
$enrollRight = [guid]'0e10c968-78fb-11d2-90d4-00c04f79dc55'   # extended right Certificate-Enrollment
$changed = $false
foreach ($rid in 515, 516) {
    $group = New-Object Security.Principal.SecurityIdentifier((Get-LabDomainGroupSid $rid))
    $already = $tpl.psbase.ObjectSecurity.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) |
        Where-Object { $_.IdentityReference -eq $group -and $_.ObjectType -eq $enrollRight }
    if (-not $already) {
        $rule = New-Object System.DirectoryServices.ActiveDirectoryAccessRule($group,
            [System.DirectoryServices.ActiveDirectoryRights]::ExtendedRight,
            [System.Security.AccessControl.AccessControlType]::Allow, $enrollRight)
        $tpl.psbase.ObjectSecurity.AddAccessRule($rule)
        $changed = $true
    }
}
if ($changed) { $tpl.psbase.CommitChanges() }
Write-Ok 'Permissao aplicada (nao faca isso em producao).'

$summary = @()
foreach ($app in $Lab.Apps.Keys) {
    $cfgApp = $Lab.Apps[$app]
    $fqdn   = "$app.$($Lab.DomainFqdn)"
    Write-Step "$fqdn (certificado via $($cfgApp.Alias)$(if ($cfgApp.ClientCert) { ', exige certificado de cliente' }))"

    # ---- certificado do site --------------------------------------------------------------
    $cert = Get-ChildItem Cert:\LocalMachine\My | Where-Object {
        $_.FriendlyName -eq "LAB $app" -and $_.NotAfter -gt (Get-Date).AddDays(1) } | Sort-Object NotBefore | Select-Object -Last 1
    if (-not $cert -or $Renew) {
        $config = Get-CaConfigForAlias $cfgApp.Alias
        $inf = Join-Path $work "$app.inf"; $req = Join-Path $work "$app.req"; $cer = Join-Path $work "$app.cer"
        @"
[NewRequest]
Subject = "CN=$fqdn"
KeyLength = 2048
MachineKeySet = TRUE
Exportable = FALSE
RequestType = PKCS10
FriendlyName = "LAB $app"

[Extensions]
2.5.29.17 = "{text}"
_continue_ = "dns=$fqdn&"

[RequestAttributes]
CertificateTemplate = WebServer
"@ | Set-Content -Path $inf -Encoding ASCII
        Invoke-Native certreq.exe @('-new', '-q', '-f', $inf, $req) -Quiet | Out-Null
        Invoke-Native certreq.exe @('-submit', '-q', '-f', '-config', $config, $req, $cer) | Out-Null
        Invoke-Native certreq.exe @('-accept', '-q', $cer) -Quiet | Out-Null
        $thumb = (New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($cer)).Thumbprint
        $cert = Get-Item "Cert:\LocalMachine\My\$thumb"
    }
    Write-Ok "Certificado $($cert.Thumbprint) emitido por '$($cert.Issuer)' ate $($cert.NotAfter.ToString('yyyy-MM-dd'))"

    # ---- site IIS com binding SNI ---------------------------------------------------------
    $path = "C:\inetpub\labapps\$app"
    New-Item -ItemType Directory -Path $path -Force | Out-Null
    "<html><body><h1>$fqdn</h1><p>Consumidor de certificado do lab de PKI.</p></body></html>" |
        Set-Content -Path (Join-Path $path 'index.html') -Encoding ASCII
    & $appcmd list site $app | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Invoke-Native $appcmd @('add', 'site', "/name:$app", "/bindings:https/*:443:$fqdn", "/physicalPath:$path") -Quiet | Out-Null
    }
    Invoke-Native $appcmd @('set', 'site', "/site.name:$app", "/bindings.[protocol='https',bindingInformation='*:443:$fqdn'].sslFlags:1") -Quiet | Out-Null

    $sslFlags = if ($cfgApp.ClientCert) { 'Ssl, SslNegotiateCert, SslRequireCert' } else { 'Ssl' }
    Invoke-Native $appcmd @('set', 'config', $app, '/section:system.webServer/security/access', "/sslFlags:$sslFlags", '/commit:apphost') -Quiet | Out-Null

    # http.sys: certificado por hostname (SNI). Para mTLS, pede o certificado do cliente ja no
    # handshake (evita renegociacao, que nao existe no TLS 1.3). A revogacao do certificado do
    # cliente e verificada por padrao (verifyclientcertrevocation).
    Invoke-Native netsh.exe @('http', 'delete', 'sslcert', "hostnameport=${fqdn}:443") -AllowFail -Quiet | Out-Null
    $netshArgs = @('http', 'add', 'sslcert', "hostnameport=${fqdn}:443", "certhash=$($cert.Thumbprint)", "appid=$iisAppId", 'certstorename=MY')
    if ($cfgApp.ClientCert) { $netshArgs += 'clientcertnegotiation=enable' }
    Invoke-Native netsh.exe $netshArgs -Quiet | Out-Null
    Invoke-Native $appcmd @('start', 'site', "/site.name:$app") -AllowFail -Quiet | Out-Null

    # ---- teste local (curl do Windows usa Schannel e checa revogacao de forma estrita) -------
    $code = & curl.exe -s -o NUL -w '%{http_code}' --max-time 15 "https://$fqdn/" 2>&1
    $expected = if ($cfgApp.ClientCert) { '403' } else { '200' }   # sem certificado de cliente, mtls responde 403.7
    if ("$code" -eq $expected) { Write-Ok "https://$fqdn/ -> HTTP $code (esperado $expected)" }
    else { Write-Warn "https://$fqdn/ -> '$code' (esperado $expected)" }

    $summary += [pscustomobject]@{ Site = "https://$fqdn/"; Emissora = $cfgApp.Alias; mTLS = $cfgApp.ClientCert; Thumbprint = $cert.Thumbprint; Validade = $cert.NotAfter.ToString('yyyy-MM-dd') }
}

Get-ChildItem Cert:\LocalMachine\REQUEST -ErrorAction SilentlyContinue | Remove-Item -DeleteKey -ErrorAction SilentlyContinue
Write-Host ''
$summary | Format-Table -AutoSize
Write-Host "Proximo: no $($Lab.ProbeHost), instale a sonda (monitor\50-Sonda.ps1 -Install)." -ForegroundColor Cyan
