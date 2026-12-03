# Musilocal installer for Windows.
#   irm https://raw.githubusercontent.com/sebas-developer/musilocal/main/install.ps1 | iex
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = 'sebas-developer/musilocal'
$dir = Join-Path $env:LOCALAPPDATA 'Programs\musilocal'
$url = "https://github.com/$repo/releases/latest/download/musilocal-windows-x64.zip"

Write-Host ""
Write-Host "  musilocal - windows-x64"
Write-Host ""
Write-Host "  downloading $url"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$zip = Join-Path $env:TEMP 'musilocal.zip'
Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
Expand-Archive -Path $zip -DestinationPath $dir -Force
Remove-Item $zip
Write-Host "  installed to $dir\musilocal.exe"

# Add to the user PATH
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($userPath -split ';') -contains $dir)) {
  [Environment]::SetEnvironmentVariable('Path', ($userPath.TrimEnd(';') + ";$dir"), 'User')
  $env:Path += ";$dir"
  Write-Host "  added to your PATH (open a new terminal to use it)"
}

# Playback uses mpv; tags and covers use ffmpeg.
$need = @()
if (-not (Get-Command mpv -ErrorAction SilentlyContinue) -and -not (Test-Path "$env:ProgramFiles\mpv\mpv.exe")) { $need += @{ name = 'mpv'; id = 'shinchiro.mpv' } }
if (-not (Get-Command ffprobe -ErrorAction SilentlyContinue)) { $need += @{ name = 'ffmpeg'; id = 'Gyan.FFmpeg' } }
if ($need.Count -gt 0) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    foreach ($p in $need) {
      Write-Host "  installing $($p.name) with winget"
      winget install --id $p.id --exact --silent --accept-package-agreements --accept-source-agreements | Out-Null
    }
  } else {
    Write-Host "  musilocal needs: $(($need | ForEach-Object { $_.name }) -join ', ')"
    Write-Host "  install them with winget or scoop (scoop install mpv ffmpeg)"
  }
}

Write-Host ""
Write-Host "  run: musilocal"
Write-Host "  tip: for the full icon set, use WezTerm or a Nerd Font, or set MUSILOCAL_ICONS=unicode"
Write-Host ""
