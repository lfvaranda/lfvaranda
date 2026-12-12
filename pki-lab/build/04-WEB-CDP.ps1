<#
.SYNOPSIS
    Servidor web do lab (LAB-DC01 no perfil Enxuto, LAB-WEB01 no Completo): IIS publicando CDP/AIA em http://pki.<dominio>/CertEnroll e compartilhamento
    para as emissoras publicarem as CRLs automaticamente.
#>
#Requires -RunAsAdministrator
. "$PSScriptRoot\..\LabConfig.ps1"
$ErrorActionPreference = 'Stop'

Write-Step 'Instalando IIS'
Install-WindowsFeature Web-Server -IncludeManagementTools | Out-Null

Write-Step "Pasta $($Lab.WebFolder) e permissoes"
New-Item -ItemType Directory -Path $Lab.WebFolder -Force | Out-Null
$certPublishers = Get-LabDomainGroupName -Rid 517   # Cert Publishers (contem as contas de computador das CAs enterprise)
$domainAdmins   = Get-LabDomainGroupName -Rid 512
$everyone       = Get-WellKnownName 'S-1-1-0'

$acl  = Get-Acl $Lab.WebFolder
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($certPublishers, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -Path $Lab.WebFolder -AclObject $acl
Write-Ok "NTFS: '$certPublishers' com Modify"

if (-not (Get-SmbShare -Name $Lab.WebShare -ErrorAction SilentlyContinue)) {
    New-SmbShare -Name $Lab.WebShare -Path $Lab.WebFolder -ChangeAccess $certPublishers -FullAccess $domainAdmins -ReadAccess $everyone | Out-Null
}
Write-Ok "Compartilhamento $(Get-LabWebUnc)"

Write-Step 'Diretorio virtual /CertEnroll'
$appcmd = "$env:windir\system32\inetsrv\appcmd.exe"
& $appcmd list vdir 'Default Web Site/CertEnroll' | Out-Null
if ($LASTEXITCODE -ne 0) {
    Invoke-Native $appcmd @('add', 'vdir', '/app.name:Default Web Site/', '/path:/CertEnroll', "/physicalPath:$($Lab.WebFolder)") | Out-Null
}
Invoke-Native $appcmd @('set', 'config', 'Default Web Site/CertEnroll', '/section:system.webServer/directoryBrowse', '/enabled:true', '/commit:apphost') | Out-Null
# Delta CRL usa '+' no nome do arquivo: precisa de allowDoubleEscaping
Invoke-Native $appcmd @('set', 'config', 'Default Web Site/CertEnroll', '/section:system.webServer/security/requestFiltering', '/allowDoubleEscaping:true', '/commit:apphost') | Out-Null

Write-Step 'Teste HTTP'
Set-Content -Path (Join-Path $Lab.WebFolder 'teste+delta.txt') -Value 'ok'
try {
    $r = Invoke-WebRequest -Uri "http://$(Get-LabPkiFqdn)/CertEnroll/teste+delta.txt" -UseBasicParsing
    Write-Ok "HTTP $($r.StatusCode) em http://$(Get-LabPkiFqdn)/CertEnroll/"
} catch {
    Write-Fail "Falha no teste HTTP: $_  (verifique o CNAME '$($Lab.PkiAlias)' no DNS)"
}
Remove-Item (Join-Path $Lab.WebFolder 'teste+delta.txt') -ErrorAction SilentlyContinue
