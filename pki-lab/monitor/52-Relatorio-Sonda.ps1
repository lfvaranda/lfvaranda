<#
.SYNOPSIS
    Le os CSVs da sonda (Windows e Linux) e mostra, por teste e alvo: disponibilidade,
    janelas de falha (inicio, fim, duracao) e a menor folga de CRL observada.
.DESCRIPTION
    Use a mesma janela para comparar "antes", "durante" e "depois" da migracao:
      .\52-Relatorio-Sonda.ps1 -Path C:\PKI-Sonda -From '2026-12-15T13:00Z' -To '2026-12-15T18:00Z'
    Gera tambem um CSV com as janelas de falha (para anexar ao runbook).
#>
param(
    [string[]]$Path = @('C:\PKI-Sonda'),
    [datetime]$From = [datetime]::MinValue,
    [datetime]$To   = [datetime]::MaxValue,
    [string]$OutFile
)
$ErrorActionPreference = 'Stop'

$files = foreach ($p in $Path) { if (Test-Path $p -PathType Container) { Get-ChildItem $p -Filter 'sonda-*.csv' } else { Get-Item $p } }
if (-not $files) { throw "Nenhum sonda-*.csv em $($Path -join ', ')" }
$fromU = $From.ToUniversalTime(); $toU = $To.ToUniversalTime()

$data = foreach ($f in $files) {
    Import-Csv $f.FullName | ForEach-Object {
        $t = [datetime]::Parse($_.TimestampUtc, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal)
        if ($t -ge $fromU -and $t -le $toU) { $_ | Add-Member -NotePropertyName T -NotePropertyValue $t -PassThru }
    }
}
if (-not $data) { throw 'Nenhum registro no intervalo.' }
Write-Host ("Registros: {0}  de {1:yyyy-MM-dd HH:mm}Z a {2:yyyy-MM-dd HH:mm}Z" -f @($data).Count, ($data.T | Measure-Object -Minimum).Minimum, ($data.T | Measure-Object -Maximum).Maximum) -ForegroundColor Cyan

$summary = @(); $windows = @()
foreach ($g in ($data | Group-Object Host, Test, Target)) {
    $items = $g.Group | Sort-Object T
    $okCount = @($items | Where-Object Result -eq 'OK').Count
    $bad = @($items | Where-Object Result -in 'FAIL', 'WARN')

    # janelas de falha consecutivas
    $open = $null
    foreach ($i in $items) {
        if ($i.Result -in 'FAIL', 'WARN') {
            if (-not $open) { $open = [pscustomobject]@{ Host = $i.Host; Test = $i.Test; Target = $i.Target; Result = $i.Result; Inicio = $i.T; Fim = $i.T; Amostras = 0; Detalhe = $i.Detail } }
            $open.Fim = $i.T; $open.Amostras++
            if ($i.Result -eq 'FAIL') { $open.Result = 'FAIL' }
        } elseif ($open) { $windows += $open; $open = $null }
    }
    if ($open) { $windows += $open }

    $minCrl = $null
    if ($items[0].Test -in 'CRL', 'HTTPS-CRL') { $minCrl = ($items | Where-Object Value -ne '' | ForEach-Object { [double]::Parse($_.Value, [Globalization.CultureInfo]::InvariantCulture) } | Measure-Object -Minimum).Minimum }

    $summary += [pscustomobject]@{
        Host = $items[0].Host; Test = $items[0].Test; Target = $items[0].Target
        Checks = $items.Count
        'Disp%' = [Math]::Round(100 * $okCount / $items.Count, 2)
        Falhas = @($bad | Where-Object Result -eq 'FAIL').Count
        Avisos = @($bad | Where-Object Result -eq 'WARN').Count
        'MsMed' = [int](($items | ForEach-Object { [int]$_.Ms } | Measure-Object -Average).Average)
        'CRLminH' = $minCrl
    }
}

Write-Host ''
Write-Host '== Disponibilidade por teste ==' -ForegroundColor Cyan
$summary | Sort-Object Test, Target, Host | Format-Table -AutoSize | Out-Host

Write-Host '== Janelas de falha/aviso ==' -ForegroundColor Cyan
if ($windows) {
    $windows | Sort-Object Inicio | ForEach-Object {
        $_ | Add-Member -NotePropertyName Duracao -NotePropertyValue ('{0:hh\:mm}' -f ($_.Fim - $_.Inicio)) -PassThru
    } | Format-Table @{ n = 'InicioUtc'; e = { $_.Inicio.ToString('yyyy-MM-dd HH:mm') } }, @{ n = 'FimUtc'; e = { $_.Fim.ToString('yyyy-MM-dd HH:mm') } },
        Duracao, Result, Host, Test, Target, Amostras, @{ n = 'Detalhe'; e = { $_.Detalhe.Substring(0, [Math]::Min(90, $_.Detalhe.Length)) } } -AutoSize | Out-Host
} else { Write-Host 'Nenhuma falha no intervalo.' -ForegroundColor Green }
Write-Host '(Duracao = do primeiro ao ultimo ciclo com falha; some ~1 intervalo da sonda.)'

if ($OutFile) {
    $windows | Select-Object Host, Test, Target, Result, @{ n = 'InicioUtc'; e = { $_.Inicio.ToString('s') + 'Z' } }, @{ n = 'FimUtc'; e = { $_.Fim.ToString('s') + 'Z' } }, Amostras, Detalhe |
        Export-Csv $OutFile -NoTypeInformation -Encoding UTF8
    Write-Host "Janelas exportadas para $OutFile" -ForegroundColor Cyan
}
