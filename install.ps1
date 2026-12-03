# Fare LaTeX Editor'ü bu bilgisayara kurar: programı %LOCALAPPDATA%\Programs\Fare LaTeX Editor içine kopyalar,
# Masaüstü ve Başlat menüsü kısayolları oluşturur. Yönetici izni gerekmez.
# Kullanım:  powershell -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = 'Stop'
$name = 'Fare LaTeX Editor'
$src = Join-Path $PSScriptRoot 'target\release\fare-latex-editor.exe'
if (-not (Test-Path $src)) {
    Write-Host 'Program derleniyor (cargo build --release)...'
    Push-Location $PSScriptRoot
    cargo build --release
    Pop-Location
}
Get-Process 'Fare LaTeX Editor', 'fare-latex-editor', 'LocalTeX', 'localtex' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 300

$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')

# Eski adla (LocalTeX) yapılmış kurulumu kaldır
foreach ($old in @((Join-Path $desktop 'LocalTeX.lnk'), (Join-Path $programs 'LocalTeX.lnk'), (Join-Path $env:LOCALAPPDATA 'Programs\LocalTeX'))) {
    if (Test-Path $old) { Remove-Item $old -Recurse -Force }
}

$dir = Join-Path $env:LOCALAPPDATA "Programs\$name"
New-Item -ItemType Directory -Force $dir | Out-Null
$exe = Join-Path $dir "$name.exe"
Copy-Item $src $exe -Force

$shell = New-Object -ComObject WScript.Shell
foreach ($lnk in @((Join-Path $desktop "$name.lnk"), (Join-Path $programs "$name.lnk"))) {
    $s = $shell.CreateShortcut($lnk)
    $s.TargetPath = $exe
    $s.WorkingDirectory = $dir
    $s.IconLocation = "$exe,0"
    $s.Description = "$name - Yerel LaTeX editörü"
    $s.Save()
}
Write-Host "Kuruldu: $exe"
Write-Host "Masaüstü ve Başlat menüsünde `"$name`" kısayolu oluşturuldu."
