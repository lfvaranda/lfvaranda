<#
.SYNOPSIS
    Cria ou move o alias DNS de uma emissora (CNAME + SPNs HOST/<alias>) para outro servidor.
    Rode no LAB-DC01 como Domain Admin.
.DESCRIPTION
    Um CNAME sozinho nao basta para a CA: o enrollment por DCOM/RPC (certreq, certsrv.msc,
    NDES, Intune Connector, scripts com "alias\Nome da CA") autentica por Kerberos usando o
    nome DIGITADO. Sem o SPN HOST/<alias> na conta do servidor de destino, o cliente cai em
    NTLM (ou falha, se NTLM estiver restrito).
    O script:
      1. remove os SPNs HOST/<alias> de quem os tiver (ex.: CA-SUB01) e grava no destino;
      2. recria o CNAME com TTL curto, apontando para o destino;
      3. testa resolucao e, se informado o nome da CA, o "certutil -ping" pelo alias.
    Se o alias for o HOSTNAME ANTIGO (CNAME CA-SUB01 -> CA22-SUB01), use -AliasIsOldHostname:
    o registro A antigo e removido e a conta antiga perde os SPNs HOST (desabilite-a depois).
.EXAMPLE
    .\44-Alias-CA.ps1 -Alias ca01 -Target CA-SUB01                       # cria (estado atual, 2016)
    .\44-Alias-CA.ps1 -Alias ca01 -Target CA22-SUB01                     # virada para o 2022
    .\44-Alias-CA.ps1 -Alias ca01 -Target CA22-SUB01 -CAName 'PKILAB Issuing CA 01'
#>
#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory)][string]$Alias,
    [Parameter(Mandatory)][string]$Target,
    [string]$CAName,
    [TimeSpan]$Ttl = (New-TimeSpan -Minutes 5),
    [switch]$AliasIsOldHostname
)
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'
Import-Module ActiveDirectory, DnsServer

$zone       = $Lab.DomainFqdn
$aliasShort = ($Alias -split '\.')[0]
$aliasFqdn  = "$aliasShort.$zone"
$targetFqdn = "$(($Target -split '\.')[0]).$zone"
$spns       = @("HOST/$aliasShort", "HOST/$aliasFqdn")
if (-not $CAName -and $Lab.CaAliases.Contains($aliasShort)) { $CAName = $Lab.CaAliases[$aliasShort].CAName }

$targetComputer = Get-ADComputer -Identity ($Target -split '\.')[0] -Properties servicePrincipalName

if ($AliasIsOldHostname) {
    Write-Step "Alias = hostname antigo: liberando '$aliasShort'"
    $old = Get-ADComputer -Filter "Name -eq '$aliasShort'" -Properties servicePrincipalName -ErrorAction SilentlyContinue
    if ($old) {
        $oldHost = @($old.servicePrincipalName | Where-Object { $_ -in $spns })
        if ($oldHost) { Set-ADComputer $old -ServicePrincipalNames @{ Remove = $oldHost } }
        Write-Warn "SPNs HOST removidos de $($old.Name). Desabilite a conta antiga: Disable-ADAccount '$($old.DistinguishedName)'"
    }
    Get-DnsServerResourceRecord -ZoneName $zone -Name $aliasShort -RRType A -ErrorAction SilentlyContinue |
        Remove-DnsServerResourceRecord -ZoneName $zone -Force
    Write-Ok "Registro A de $aliasShort removido (garanta que a VM antiga esta desligada)."
} elseif (Get-ADComputer -Filter "Name -eq '$aliasShort'" -ErrorAction SilentlyContinue) {
    throw "Ja existe um computador chamado '$aliasShort'. Se o alias e o hostname antigo, use -AliasIsOldHostname."
}

Write-Step "SPNs $($spns -join ', ') -> $($targetComputer.Name)"
foreach ($spn in $spns) {
    Get-ADObject -LDAPFilter "(servicePrincipalName=$spn)" -Properties servicePrincipalName |
        Where-Object DistinguishedName -ne $targetComputer.DistinguishedName |
        ForEach-Object {
            Set-ADObject $_ -Remove @{ servicePrincipalName = $spn }
            Write-Ok "Removido $spn de $($_.Name)"
        }
}
$missing = @($spns | Where-Object { $_ -notin $targetComputer.servicePrincipalName })
if ($missing) { Set-ADComputer $targetComputer -ServicePrincipalNames @{ Add = $missing } }
Write-Ok "SPNs gravados em $($targetComputer.Name)"

Write-Step "CNAME $aliasFqdn -> $targetFqdn (TTL $Ttl)"
Get-DnsServerResourceRecord -ZoneName $zone -Name $aliasShort -RRType CName -ErrorAction SilentlyContinue |
    Remove-DnsServerResourceRecord -ZoneName $zone -Force
Add-DnsServerResourceRecordCName -ZoneName $zone -Name $aliasShort -HostNameAlias $targetFqdn -TimeToLive $Ttl
Write-Ok 'CNAME atualizado.'

Write-Step 'Testes'
Clear-DnsClientCache
$r = Resolve-DnsName $aliasFqdn -DnsOnly -ErrorAction SilentlyContinue | Where-Object Type -eq 'A' | Select-Object -First 1
if ($r) { Write-Ok "$aliasFqdn resolve para $($r.IPAddress) ($($r.Name))" } else { Write-Fail "$aliasFqdn nao resolve" }
if ($CAName) {
    $res = Invoke-Native certutil.exe @('-config', "$aliasFqdn\$CAName", '-ping') -AllowFail -Quiet
    if ($res.ExitCode -eq 0) { Write-Ok "certutil -ping via alias: $aliasFqdn\$CAName" }
    else { Write-Warn "certutil -ping via alias falhou (a CA de destino ja esta no ar?)" }
}
Write-Host ''
Write-Host "Nos clientes: ipconfig /flushdns e klist purge (ou aguarde o TTL de $Ttl e o vencimento dos tickets)." -ForegroundColor Cyan
Write-Host 'HTTPS pelo alias (Web Enrollment, CES/CEP) exige o alias no SAN do certificado do IIS da CA.' -ForegroundColor Cyan
