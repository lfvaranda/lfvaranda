<#
.SYNOPSIS
    Coleta SOMENTE LEITURA da configuracao de uma CA de PRODUCAO, para espelhar no lab.

.DESCRIPTION
    Execute em cada CA de producao (root offline e emissoras), em PowerShell elevado.
    NAO exporta chave privada, NAO altera nada. Gera uma pasta com:
      - certutil -getreg (CA, CSP, policy, exit), -cainfo, -catemplates
      - dump do certificado da CA (algoritmo, tamanho de chave, validade, extensoes)
      - export do registro da CA (.reg, sem segredos), CAPolicy.inf
      - contagem de certificados emitidos/revogados, tamanho do banco, CertEnroll local
      - (opcional) CSV dos certificados emitidos e objetos de PKI no AD

    Use o resultado para ajustar o LabConfig.ps1 (chave, hash, provedor, periodos, URLs)
    e para saber quais templates e integracoes precisam existir no lab.

.EXAMPLE
    .\00-Coleta-Producao.ps1 -ExportIssued -IncludeAD
#>
[CmdletBinding()]
param(
    [string]$OutputPath = ".\coleta-$env:COMPUTERNAME-$(Get-Date -Format yyyyMMdd-HHmm)",
    [switch]$ExportIssued,   # CSV de todos os emitidos (pode demorar em bancos grandes)
    [switch]$IncludeAD       # lista objetos em CN=Public Key Services e o NTAuth (requer maquina no dominio)
)

$ErrorActionPreference = 'Continue'
$cfgKey = 'HKLM:\SYSTEM\CurrentControlSet\Services\CertSvc\Configuration'

New-Item -ItemType Directory -Path $OutputPath -Force | Out-Null
$OutputPath = (Resolve-Path $OutputPath).Path

function Save-Output([string]$Name, [scriptblock]$Block) {
    $file = Join-Path $OutputPath $Name
    try   { & $Block *>&1 | ForEach-Object { "$_" } | Out-File $file -Encoding utf8 }
    catch { "ERRO: $_" | Out-File $file -Encoding utf8 }
    Write-Host "  - $Name"
}

$ca = (Get-ItemProperty $cfgKey -ErrorAction SilentlyContinue).Active
if (-not $ca) { throw 'Nenhuma CA encontrada neste servidor.' }
Write-Host "Coletando CA '$ca' em $OutputPath" -ForegroundColor Cyan

Save-Output 'sistema.txt' {
    Get-CimInstance Win32_OperatingSystem | Format-List Caption, Version, BuildNumber, OSLanguage, LastBootUpTime
    Get-CimInstance Win32_ComputerSystem  | Format-List Name, Domain, PartOfDomain
    Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 15 | Format-Table HotFixID, InstalledOn -AutoSize
}
Save-Output 'features.txt'       { Get-WindowsFeature | Where-Object Installed | Format-Table Name, DisplayName -AutoSize }
Save-Output 'getreg-ca.txt'      { certutil -getreg CA }
Save-Output 'getreg-csp.txt'     { certutil -getreg CA\CSP }
Save-Output 'getreg-encryptioncsp.txt' { certutil -getreg CA\EncryptionCSP }
Save-Output 'getreg-policy.txt'  { certutil -getreg policy }
Save-Output 'getreg-exit.txt'    { certutil -getreg exit }
Save-Output 'cainfo.txt'         { certutil -cainfo }
Save-Output 'catemplates.txt'    { certutil -catemplates }
Save-Output 'store-my.txt'       { certutil -store My }
Save-Output 'ca-cert.txt' {
    $tmp = Join-Path $env:TEMP 'lab-ca-cert.cer'
    certutil -f -ca.cert $tmp | Out-Null
    certutil -dump $tmp
    Remove-Item $tmp -ErrorAction SilentlyContinue
}
Save-Output 'auditoria.txt'      { auditpol /get /subcategory:'{0CCE9221-69AE-11D9-BED3-505054503030}' }
Save-Output 'banco.txt' {
    $c = Get-ItemProperty $cfgKey
    $c | Format-List DBDirectory, DBLogDirectory, DBSystemDirectory, DBTempDirectory
    Get-ChildItem $c.DBDirectory -ErrorAction SilentlyContinue | Format-Table Name, Length, LastWriteTime -AutoSize
}
Save-Output 'certenroll-local.txt' {
    Get-ChildItem "$env:windir\System32\CertSrv\CertEnroll" | Format-Table Name, Length, LastWriteTime -AutoSize
}
Save-Output 'iis.txt' {
    if (Get-Service W3SVC -ErrorAction SilentlyContinue) {
        & "$env:windir\system32\inetsrv\appcmd.exe" list site
        & "$env:windir\system32\inetsrv\appcmd.exe" list vdir
        & "$env:windir\system32\inetsrv\appcmd.exe" list app
    } else { 'IIS nao instalado' }
}

Write-Host '  - contagem.txt (pode demorar em bancos grandes)'
$issued  = & certutil -view -restrict 'Disposition=20' -out 'RequestID' csv 2>$null
$revoked = & certutil -view -restrict 'Disposition=21' -out 'RequestID' csv 2>$null
@(
    "Emitidos (Disposition=20): $([Math]::Max(0, @($issued  | Where-Object { $_ -match '\S' }).Count - 1))"
    "Revogados (Disposition=21): $([Math]::Max(0, @($revoked | Where-Object { $_ -match '\S' }).Count - 1))"
) | Out-File (Join-Path $OutputPath 'contagem.txt') -Encoding utf8

if ($ExportIssued) {
    Write-Host '  - emitidos.csv'
    $issuedCsv = Join-Path $OutputPath 'emitidos.csv'
    & certutil -view -restrict 'Disposition=20' -out 'RequestID,RequesterName,CommonName,NotBefore,NotAfter,CertificateTemplate,SerialNumber' csv 2>$null |
        Out-File $issuedCsv -Encoding utf8

    # Quem USA a PKI: certificados ainda validos por template e por solicitante. E a base para
    # decidir quais consumidores reproduzir no lab (web, VPN, Wi-Fi, smart card, SCEP/NDES...).
    Write-Host '  - resumo-por-template.csv / resumo-por-solicitante.csv'
    $now = Get-Date
    $rows = Import-Csv $issuedCsv -Header RequestID, Requester, CommonName, NotBefore, NotAfter, Template, Serial | Select-Object -Skip 1 | ForEach-Object {
        $na = [datetime]::MinValue
        [void][datetime]::TryParse($_.NotAfter, [Globalization.CultureInfo]::CurrentCulture, [Globalization.DateTimeStyles]::None, [ref]$na)
        $_ | Add-Member -NotePropertyName NotAfterDate -NotePropertyValue $na -PassThru
    }
    $valid = @($rows | Where-Object { $_.NotAfterDate -gt $now })
    $rows | Group-Object Template | ForEach-Object {
        $v = @($_.Group | Where-Object { $_.NotAfterDate -gt $now })
        [pscustomobject]@{
            Template      = $_.Name
            EmitidosTotal = $_.Count
            Validos       = $v.Count
            VenceEm90d    = @($v | Where-Object { $_.NotAfterDate -lt $now.AddDays(90) }).Count
            UltimoVence   = if ($v) { ($v.NotAfterDate | Measure-Object -Maximum).Maximum.ToString('yyyy-MM-dd') } else { '' }
        }
    } | Sort-Object Validos -Descending | Export-Csv (Join-Path $OutputPath 'resumo-por-template.csv') -NoTypeInformation -Encoding UTF8
    $valid | Group-Object Requester | Sort-Object Count -Descending | Select-Object -First 50 |
        ForEach-Object { [pscustomobject]@{ Solicitante = $_.Name; Validos = $_.Count; Templates = (($_.Group.Template | Select-Object -Unique) -join '; ') } } |
        Export-Csv (Join-Path $OutputPath 'resumo-por-solicitante.csv') -NoTypeInformation -Encoding UTF8
}

# Registro da CA (sem segredos) e CAPolicy.inf
& reg.exe export "HKLM\SYSTEM\CurrentControlSet\Services\CertSvc\Configuration\$ca" (Join-Path $OutputPath 'CAConfig.reg') /y | Out-Null
Write-Host '  - CAConfig.reg'
if (Test-Path "$env:windir\CAPolicy.inf") { Copy-Item "$env:windir\CAPolicy.inf" $OutputPath; Write-Host '  - CAPolicy.inf' }

if ($IncludeAD) {
    Save-Output 'ad-public-key-services.txt' {
        $cfgNC = ([ADSI]'LDAP://RootDSE').configurationNamingContext
        $base  = [ADSI]"LDAP://CN=Public Key Services,CN=Services,$cfgNC"
        $s = New-Object DirectoryServices.DirectorySearcher($base, '(objectClass=*)')
        $s.PageSize = 500
        [void]$s.PropertiesToLoad.Add('distinguishedName'); [void]$s.PropertiesToLoad.Add('objectClass'); [void]$s.PropertiesToLoad.Add('dNSHostName')
        $s.FindAll() | ForEach-Object {
            $cls = ($_.Properties['objectclass'] | Select-Object -Last 1)
            '{0,-28} {1} {2}' -f $cls, $_.Properties['distinguishedname'][0], ($_.Properties['dnshostname'] -join '')
        }
    }
    Save-Output 'ad-ntauth.txt' { certutil -enterprise -store NTAuth }
}

# Alertas rapidos
$policy = Get-ItemProperty "$cfgKey\$ca\PolicyModules\CertificateAuthority_MicrosoftDefault.Policy" -ErrorAction SilentlyContinue
if ($policy -and ($policy.EditFlags -band 0x00040000)) {
    Write-Host 'ALERTA: EDITF_ATTRIBUTESUBJECTALTNAME2 habilitado (vulnerabilidade ESC6). Nao replique na CA nova.' -ForegroundColor Yellow
}
Write-Host "Concluido: $OutputPath" -ForegroundColor Green
