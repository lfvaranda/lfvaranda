<#
    LabConfig.ps1 - parametros e funcoes comuns do laboratorio de migracao de PKI
    (AD CS Windows Server 2016 -> 2022: 1 root offline + 2 emissoras enterprise).

    AJUSTE ESTE ARQUIVO PARA ESPELHAR A PRODUCAO: tamanho de chave, hash, provedor
    (CSP legado x KSP), periodos de validade/CRL e o FORMATO das URLs de CDP/AIA.
    Use a saida do 00-Coleta-Producao.ps1 como referencia. Mantenha os NOMES de lab
    (dominio, CAs, servidores) diferentes dos de producao.

    Todos os scripts fazem dot-source deste arquivo:  . "$PSScriptRoot\..\LabConfig.ps1"
#>

$Lab = [ordered]@{
    # 'Azure' : o IP privado e o DNS sao definidos na NIC/VNet do Azure (nunca dentro do Windows).
    # 'OnPrem': os scripts fixam IP/DNS dentro da VM (Hyper-V, VMware, Proxmox).
    Platform      = 'Azure'

    # 'Enxuto'  : 7 VMs = LAB-DC01 + as 3 CAs de hoje (2016) + as 3 novas (2022).
    #             O LAB-DC01 acumula AD/DNS, IIS (CDP/AIA e sites de teste) e a sonda Windows.
    # 'Completo': acrescenta LAB-WEB01 (IIS), LAB-CLI01 (sonda Windows) e LAB-LNX01 (sonda Linux).
    # Use o mesmo valor aqui e no azure\01-Criar-Lab.ps1 -Perfil.
    Perfil        = 'Enxuto'

    DomainFqdn    = 'pkilab.local'
    DomainNetbios = 'PKILAB'
    ForestMode    = 'WinThreshold'      # 2016. Use o mesmo nivel funcional da producao.
    DomainMode    = 'WinThreshold'
    PrefixLength  = 24
    DnsServer     = '10.10.10.10'

    # Pasta usada como "pendrive" entre a root offline e a rede (disco de transferencia).
    TransferPath  = 'T:\'

    # Publicacao HTTP de CDP/AIA:  http://pki.pkilab.local/CertEnroll/...
    PkiAlias      = 'pki'
    WebServer     = 'LAB-WEB01'        # no perfil Enxuto vira LAB-DC01 (ver logo abaixo do bloco)
    WebFolder     = 'C:\PKI\CertEnroll'
    WebShare      = 'PKI'

    # Hostname -> IP privado (no Azure, o 01-Criar-Lab.ps1 usa esta tabela na NIC).
    # Desenho: servidores 2022 com HOSTNAME NOVO; so o NOME DA CA e mantido.
    Hosts = [ordered]@{
        'LAB-DC01'   = '10.10.10.10'
        'LAB-WEB01'  = '10.10.10.20'   # so no perfil Completo: IIS (CDP/AIA + app01, app02, mtls)
        'CA-SUB01'   = '10.10.10.31'   # emissora 01 - 2016 (origem)
        'CA-SUB02'   = '10.10.10.32'   # emissora 02 - 2016 (origem)
        'CA22-SUB01' = '10.10.10.41'   # emissora 01 - 2022 (destino, hostname novo)
        'CA22-SUB02' = '10.10.10.42'   # emissora 02 - 2022 (destino, hostname novo)
        'CA22-SUB03' = '10.10.10.43'   # opcional: estrategia B (emissora nova sob a mesma root)
        'LAB-CLI01'  = '10.10.10.50'   # so no perfil Completo: cliente Windows (sonda, autoenrollment, mTLS)
        'LAB-LNX01'  = '10.10.10.60'   # Completo, ou Enxuto com -ComLinux: cliente Linux (sonda OpenSSL/curl)
    }
    RootHosts = [ordered]@{            # sub-rede isolada (NSG nega tudo), acesso so via Bastion
        'CA-ROOT'    = '10.10.99.10'   # root - 2016 (origem)
        'CA22-ROOT'  = '10.10.99.11'   # root - 2022 (destino, hostname novo)
    }

    # Alias DNS (CNAME) de cada emissora: e por ele que aplicacoes/pessoas chegam na CA.
    # Na virada, o 44-Alias-CA.ps1 aponta o CNAME e move os SPNs HOST/<alias> para o servidor novo.
    CaAliases = [ordered]@{
        'ca01' = @{ CAName = 'PKILAB Issuing CA 01'; Target = 'CA-SUB01' }
        'ca02' = @{ CAName = 'PKILAB Issuing CA 02'; Target = 'CA-SUB02' }
    }

    # Aplicacoes consumidoras publicadas no servidor web (31-Consumidores.ps1) e testadas pela sonda.
    #   Alias = qual emissora emite o certificado do site;  ClientCert = exige certificado de cliente (mTLS)
    Apps = [ordered]@{
        'app01' = @{ Alias = 'ca01'; ClientCert = $false }
        'app02' = @{ Alias = 'ca02'; ClientCert = $false }
        'mtls'  = @{ Alias = 'ca01'; ClientCert = $true  }
    }

    Root = [ordered]@{
        HostName            = 'CA-ROOT'          # hostname da root 2016 (o %2 das URLs LDAP ja emitidas aponta para ele)
        NewHostName         = 'CA22-ROOT'        # hostname da root 2022
        CAName              = 'PKILAB Root CA'
        DNSuffix            = ''                 # ex.: 'O=PKILAB,C=BR' - copie o padrao da producao
        KeyLength           = 4096
        Hash                = 'SHA256'
        Provider            = 'RSA#Microsoft Software Key Storage Provider'   # CSP legado: 'Microsoft Strong Cryptographic Provider'
        ValidityYears       = 20                 # validade do certificado da root
        IssuedValidityYears = 10                 # validade maxima dos certificados das emissoras
        CrlPeriodUnits      = 52;  CrlPeriod   = 'Weeks'
        CrlDeltaUnits       = 0;   CrlDelta    = 'Days'
        CrlOverlapUnits     = 12;  CrlOverlap  = 'Hours'
        CrlUrls = @(
            '1:C:\Windows\system32\CertSrv\CertEnroll\%3%8%9.crl'
            '10:ldap:///CN=%7%8,CN=%2,CN=CDP,CN=Public Key Services,CN=Services,%6%10'
            '2:http://{PKI}/CertEnroll/%3%8%9.crl'
        )
        AiaUrls = @(
            '1:C:\Windows\system32\CertSrv\CertEnroll\%1_%3%4.crt'
            '2:ldap:///CN=%7,CN=AIA,CN=Public Key Services,CN=Services,%6%11'
            '2:http://{PKI}/CertEnroll/%1_%3%4.crt'
        )
    }

    Sub = [ordered]@{
        KeyLength            = 2048
        Hash                 = 'SHA256'
        Provider             = 'RSA#Microsoft Software Key Storage Provider'
        IssuedValidityYears  = 2
        CrlPeriodUnits       = 1;   CrlPeriod   = 'Weeks'
        CrlDeltaUnits        = 1;   CrlDelta    = 'Days'
        CrlOverlapUnits      = 12;  CrlOverlap  = 'Hours'
        LoadDefaultTemplates = $true
        # Padrao "parecido com o default da Microsoft": LDAP com %2 (hostname!) + HTTP via alias.
        # Se a producao usa http://%1/... (hostname do servidor), replique isso aqui.
        CrlUrls = @(
            '65:C:\Windows\system32\CertSrv\CertEnroll\%3%8%9.crl'
            '79:ldap:///CN=%7%8,CN=%2,CN=CDP,CN=Public Key Services,CN=Services,%6%10'
            '6:http://{PKI}/CertEnroll/%3%8%9.crl'
            '65:file://\\{WEB}\{SHARE}\%3%8%9.crl'
        )
        AiaUrls = @(
            '1:C:\Windows\system32\CertSrv\CertEnroll\%1_%3%4.crt'
            '3:ldap:///CN=%7,CN=AIA,CN=Public Key Services,CN=Services,%6%11'
            '2:http://{PKI}/CertEnroll/%1_%3%4.crt'
        )
    }
}

# Perfil Enxuto: o DC tambem e o servidor web (CDP/AIA, sites de teste) e o cliente da sonda.
if ($Lab.Perfil -eq 'Enxuto') {
    $Lab.WebServer = 'LAB-DC01'
    $Lab.ProbeHost = 'LAB-DC01'
} else {
    $Lab.ProbeHost = 'LAB-CLI01'
}

# ----------------------------------------------------------------------------
# Constantes
# ----------------------------------------------------------------------------
$CertSvcConfigKey      = 'HKLM:\SYSTEM\CurrentControlSet\Services\CertSvc\Configuration'
$AuditCertSvcGuid      = '{0CCE9221-69AE-11D9-BED3-505054503030}'   # subcategoria "Certification Services" (independe de idioma)
$EDITF_SAN2            = 0x00040000                                 # EDITF_ATTRIBUTESUBJECTALTNAME2 (ESC6)
$CRYPT_E_REVOKED       = '0x80092010'
$CATypeNames           = @{ 0 = 'EnterpriseRootCA'; 1 = 'EnterpriseSubordinateCA'; 3 = 'StandaloneRootCA'; 4 = 'StandaloneSubordinateCA' }

# ----------------------------------------------------------------------------
# Funcoes auxiliares
# ----------------------------------------------------------------------------
function Write-Step([string]$Message) {
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Ok([string]$Message)   { Write-Host "  [OK]    $Message" -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host "  [AVISO] $Message" -ForegroundColor Yellow }
function Write-Fail([string]$Message) { Write-Host "  [FALHA] $Message" -ForegroundColor Red }

# Executa um binario nativo (certutil, certreq, reg...), mostra a saida e falha se o exit code != 0.
function Invoke-Native {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$ArgumentList = @(),
        [switch]$AllowFail,
        [switch]$Quiet
    )
    $ErrorActionPreference = 'Continue'   # no PS 5.1, stderr de binario nativo + 'Stop' vira excecao
    if (-not $Quiet) { Write-Host "   > $FilePath $($ArgumentList -join ' ')" -ForegroundColor DarkGray }
    $output = & $FilePath @ArgumentList 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    if (-not $Quiet) { $output | ForEach-Object { Write-Host "     $_" } }
    if ($code -ne 0 -and -not $AllowFail) {
        throw "$FilePath terminou com codigo $code"
    }
    [pscustomobject]@{ Output = $output; ExitCode = $code }
}

function Get-LabDomainDN {
    'DC=' + (($Lab.DomainFqdn -split '\.') -join ',DC=')
}

function Get-LabPkiFqdn { "$($Lab.PkiAlias).$($Lab.DomainFqdn)" }
function Get-LabWebFqdn { "$($Lab.WebServer).$($Lab.DomainFqdn)" }
function Get-LabWebUnc  { "\\$(Get-LabWebFqdn)\$($Lab.WebShare)" }

function Get-LabLocalFqdn {
    $cs = Get-CimInstance Win32_ComputerSystem
    if ($cs.PartOfDomain) { "$($env:COMPUTERNAME).$($cs.Domain)".ToLower() } else { $env:COMPUTERNAME }
}

# Converte a lista de URLs do LabConfig no formato aceito pelo "certutil -setreg" (separador literal \n).
function Join-LabUrls([string[]]$Urls) {
    ($Urls | ForEach-Object {
        $_.Replace('{PKI}', (Get-LabPkiFqdn)).Replace('{WEB}', (Get-LabWebFqdn)).Replace('{SHARE}', $Lab.WebShare)
    }) -join '\n'
}

# Nome (localizado) de um grupo do dominio a partir do RID. 512 = Domain Admins, 515 = Domain Computers, 517 = Cert Publishers.
function Get-LabDomainGroupSid([int]$Rid) {
    $domainEntry = [ADSI]"LDAP://$($Lab.DomainFqdn)"
    $domainSid = New-Object System.Security.Principal.SecurityIdentifier($domainEntry.objectSid[0], 0)
    "$($domainSid.Value)-$Rid"
}

function Get-LabDomainGroupName([int]$Rid) {
    $sid = New-Object System.Security.Principal.SecurityIdentifier((Get-LabDomainGroupSid $Rid))
    $sid.Translate([System.Security.Principal.NTAccount]).Value
}

# Escapa um valor para uso em filtro LDAP (RFC 4515).
function ConvertTo-LdapFilterValue([string]$Value) {
    $Value.Replace('\', '\5c').Replace('*', '\2a').Replace('(', '\28').Replace(')', '\29')
}

function Get-WellKnownName([string]$Sid) {
    (New-Object System.Security.Principal.SecurityIdentifier($Sid)).Translate([System.Security.Principal.NTAccount]).Value
}

# OnPrem: IP fixo na primeira placa ativa + DNS do DC.  Azure: so confere (IP/DNS vem da NIC/VNet).
function Set-LabNetwork([string]$IPAddress) {
    $nic = Get-NetAdapter | Where-Object Status -eq 'Up' | Sort-Object ifIndex | Select-Object -First 1
    if (-not $nic) { throw 'Nenhuma placa de rede ativa encontrada.' }
    if ($Lab.Platform -eq 'Azure') {
        $ips = @(Get-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4).IPAddress
        $dns = @((Get-DnsClientServerAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4).ServerAddresses)
        if ($IPAddress -and $ips -notcontains $IPAddress) { Write-Warn "IP atual $($ips -join ',') difere do esperado $IPAddress (ajuste na NIC do Azure)." }
        if ($dns -notcontains $Lab.DnsServer) { Write-Warn "DNS atual $($dns -join ',') - configure a VNet com DNS $($Lab.DnsServer) e reinicie a VM." }
        else { Write-Ok "Azure: IP $($ips -join ','), DNS $($dns -join ',') (definidos pela VNet/NIC)" }
        return
    }
    $current = @(Get-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue)
    if ($current.IPAddress -notcontains $IPAddress) {
        Set-NetIPInterface -InterfaceIndex $nic.ifIndex -Dhcp Disabled
        $current | Remove-NetIPAddress -Confirm:$false -ErrorAction SilentlyContinue
        New-NetIPAddress -InterfaceIndex $nic.ifIndex -IPAddress $IPAddress -PrefixLength $Lab.PrefixLength | Out-Null
    }
    Set-DnsClientServerAddress -InterfaceIndex $nic.ifIndex -ServerAddresses $Lab.DnsServer
    Write-Ok "Rede: $($nic.Name) = $IPAddress/$($Lab.PrefixLength), DNS $($Lab.DnsServer)"
}

function Get-LabActiveCA {
    $active = (Get-ItemProperty $CertSvcConfigKey -ErrorAction SilentlyContinue).Active
    if (-not $active) { throw 'Nenhuma CA configurada neste servidor.' }
    $active
}

function Get-LabCAInfo {
    $ca  = Get-LabActiveCA
    $key = Get-ItemProperty (Join-Path $CertSvcConfigKey $ca)
    $policyKey = Join-Path $CertSvcConfigKey "$ca\PolicyModules\CertificateAuthority_MicrosoftDefault.Policy"
    $editFlags = (Get-ItemProperty $policyKey -ErrorAction SilentlyContinue).EditFlags
    [pscustomobject]@{
        CAName       = $ca
        CAType       = [int]$key.CAType
        CATypeName   = $CATypeNames[[int]$key.CAType]
        IsEnterprise = ([int]$key.CAType -in 0, 1)
        CAServerName = $key.CAServerName
        CACertCount  = @($key.CACertHash).Count
        EditFlags    = $editFlags
        Config       = "$(Get-LabLocalFqdn)\$ca"
    }
}

# Espera o servico da CA responder (ate $TimeoutSeconds).
function Wait-CertSvc([int]$TimeoutSeconds = 90) {
    $ErrorActionPreference = 'Continue'
    $ca = Get-LabActiveCA
    $config = "$(Get-LabLocalFqdn)\$ca"
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        & certutil.exe -config $config -ping 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) { Write-Ok "CA respondendo: $config"; return }
        Start-Sleep -Seconds 3
    } while ((Get-Date) -lt $deadline)
    throw "A CA '$config' nao respondeu em $TimeoutSeconds s."
}

# Conta registros no banco da CA. Disposition: 20 = emitido, 21 = revogado, 9 = pendente, 30 = falha, 31 = negado.
function Get-LabCertCount([int]$Disposition, [string]$Config) {
    $ErrorActionPreference = 'Continue'
    $arguments = @('-view', '-restrict', "Disposition=$Disposition", '-out', 'RequestID', 'csv')
    if ($Config) { $arguments = @('-config', $Config) + $arguments }
    $lines = & certutil.exe @arguments 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    [Math]::Max(0, @($lines | Where-Object { $_ -match '\S' }).Count - 1)
}

# Aplica no registro da CA os parametros do LabConfig (Tier = 'Root' ou 'Sub').
function Set-LabCaSettings {
    param([Parameter(Mandatory)][ValidateSet('Root', 'Sub')][string]$Tier)
    $c  = $Lab[$Tier]
    $dn = Get-LabDomainDN
    if ($Tier -eq 'Root') {
        # Necessario para a root standalone resolver %6/%10/%11 nas URLs LDAP.
        Invoke-Native certutil.exe @('-setreg', 'CA\DSConfigDN', "CN=Configuration,$dn") | Out-Null
        Invoke-Native certutil.exe @('-setreg', 'CA\DSDomainDN', $dn) | Out-Null
    }
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLPublicationURLs',   (Join-LabUrls $c.CrlUrls)) | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\CACertPublicationURLs', (Join-LabUrls $c.AiaUrls)) | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\ValidityPeriodUnits',   "$($c.IssuedValidityYears)") | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\ValidityPeriod',        'Years') | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLPeriodUnits',        "$($c.CrlPeriodUnits)") | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLPeriod',             $c.CrlPeriod) | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLDeltaPeriodUnits',   "$($c.CrlDeltaUnits)") | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLDeltaPeriod',        $c.CrlDelta) | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLOverlapPeriodUnits', "$($c.CrlOverlapUnits)") | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\CRLOverlapPeriod',      $c.CrlOverlap) | Out-Null
    Invoke-Native certutil.exe @('-setreg', 'CA\AuditFilter',           '127') | Out-Null
    Invoke-Native auditpol.exe @('/set', "/subcategory:$AuditCertSvcGuid", '/success:enable', '/failure:enable') | Out-Null
    Write-Ok "Parametros '$Tier' aplicados no registro da CA."
}

# Copia CRLs e certificados da pasta CertEnroll local para o compartilhamento do servidor web.
function Copy-LabCertEnrollToWeb {
    $src = Join-Path $env:windir 'System32\CertSrv\CertEnroll'
    $dst = Get-LabWebUnc
    if (-not (Test-Path $dst)) { Write-Warn "Compartilhamento $dst inacessivel - copie manualmente."; return }
    Get-ChildItem $src -File | Where-Object Extension -in '.crl', '.crt' | Copy-Item -Destination $dst -Force
    Write-Ok "CRLs/certificados copiados de $src para $dst"
}

function Assert-Admin {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Execute este script em um PowerShell elevado (Administrador).'
    }
}
