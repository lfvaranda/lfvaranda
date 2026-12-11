<#
.SYNOPSIS
    Copia a pasta pki-lab para C:\pki-lab de uma ou mais VMs Windows usando "az vm run-command"
    (plano de controle do Azure; nao precisa de rede, IP publico nem internet na VM).
.DESCRIPTION
    Compacta o kit, envia em partes base64 e extrai na VM. Use para levar/atualizar os scripts.
    Para os ARTEFATOS da PKI (req, crt, crl, backup da CA) use o disk-transfer, como na producao.
.EXAMPLE
    ./04-Enviar-Kit.ps1 -ResourceGroup rg-pkilab -Vm LAB-DC01, LAB-WEB01, CA-SUB01, CA-SUB02, CA-ROOT, LAB-CLI01
#>
#Requires -Version 7.2
param(
    [Parameter(Mandatory)][string]$ResourceGroup,
    [Parameter(Mandatory)][string[]]$Vm,
    [int]$ChunkKB = 24
)
$ErrorActionPreference = 'Stop'

$kitDir = Split-Path $PSScriptRoot -Parent
$zip = Join-Path ([IO.Path]::GetTempPath()) 'pki-lab-kit.zip'
Remove-Item $zip -ErrorAction SilentlyContinue
Compress-Archive -Path $kitDir -DestinationPath $zip
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($zip))
$size = $ChunkKB * 1024
$chunks = for ($i = 0; $i -lt $b64.Length; $i += $size) { $b64.Substring($i, [Math]::Min($size, $b64.Length - $i)) }
Write-Host "Kit: $([int]((Get-Item $zip).Length / 1KB)) KB, $($chunks.Count) parte(s)" -ForegroundColor Cyan

function Invoke-RunCommand([string]$Name, [string]$Script) {
    $out = & az vm run-command invoke -g $ResourceGroup -n $Name --command-id RunPowerShellScript --scripts $Script --query 'value[].message' -o tsv --only-show-errors
    if ($LASTEXITCODE -ne 0) { throw "run-command falhou em $Name" }
    $out
}

foreach ($name in $Vm) {
    Write-Host "==> $name" -ForegroundColor Cyan
    Invoke-RunCommand $name "Remove-Item C:\Windows\Temp\pki-lab-kit.b64 -ErrorAction SilentlyContinue" | Out-Null
    $n = 0
    foreach ($c in $chunks) {
        $n++
        Invoke-RunCommand $name "[IO.File]::AppendAllText('C:\Windows\Temp\pki-lab-kit.b64', '$c')" | Out-Null
        Write-Host "   parte $n/$($chunks.Count)"
    }
    $extract = @'
$b = [Convert]::FromBase64String([IO.File]::ReadAllText('C:\Windows\Temp\pki-lab-kit.b64'))
[IO.File]::WriteAllBytes('C:\Windows\Temp\pki-lab-kit.zip', $b)
Expand-Archive 'C:\Windows\Temp\pki-lab-kit.zip' -DestinationPath 'C:\' -Force
Remove-Item 'C:\Windows\Temp\pki-lab-kit.zip', 'C:\Windows\Temp\pki-lab-kit.b64'
"OK: " + (Get-ChildItem C:\pki-lab -Recurse -File).Count + " arquivos em C:\pki-lab"
'@
    Invoke-RunCommand $name $extract
}
Remove-Item $zip
