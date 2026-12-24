# Sorf installer for Windows PowerShell.
# Interactive in a terminal (styled with Charm gum); agent-friendly with --config or flags.
# Works via irm ... | iex: installs gum and clones Sorf when not already inside the repo.
$ErrorActionPreference = "Stop"

$ScriptArgs = @($args)
$RepoUrl = if ($env:SORF_REPO_URL) { $env:SORF_REPO_URL } else { "https://github.com/mars-shal/Sorf.git" }
$DestDir = if ($env:SORF_DIR) { $env:SORF_DIR } else { Join-Path $HOME "Sorf" }
$ScriptDir = if ($MyInvocation.MyCommand.Path) { Split-Path -Parent $MyInvocation.MyCommand.Path } else { (Get-Location).Path }

$NoInstallMode = $false
$SkipDeps = $false
$NonInteractive = $false
$HasConfig = $false
$ForceInteractive = $false
foreach ($a in $ScriptArgs) {
  if ($a -in @("--help", "-h", "--list-tools", "--list-themes", "--list-providers", "--print-config", "--dry-run")) { $NoInstallMode = $true }
  if ($a -eq "--skip-deps") { $SkipDeps = $true }
  if ($a -in @("--non-interactive", "--yes", "-y")) { $NonInteractive = $true }
  if ($a -eq "--config") { $HasConfig = $true }
  if ($a -eq "--interactive") { $ForceInteractive = $true }
}

$WantsTui = (-not $NoInstallMode) -and (-not $NonInteractive) -and (-not ($HasConfig -and (-not $ForceInteractive))) -and ($env:SORF_NO_GUM -ne "1") -and ($env:SORF_FORCE_GUM -eq "1" -or [Environment]::UserInteractive)
$script:UseGum = $false
$script:BannerShown = ($env:SORF_BANNER_SHOWN -eq "1")

function Fail([string]$Message) {
  if ($script:UseGum) {
    & gum style --foreground 196 --border normal --border-foreground 196 --padding "0 1" --margin "0 1" "Install failed" $Message 2>$null
  } else {
    Write-Host ""
    Write-Host "ERROR: $Message" -ForegroundColor Red
  }
  exit 1
}

function Write-Section([string]$Title) {
  if ($script:UseGum) {
    Write-Host ""
    & gum style --foreground 212 --bold "◆  $Title"
  } else {
    Write-Host ""
    Write-Host "-- $Title ----"
  }
}

function Show-Banner {
  if ($script:BannerShown) { return }
  if ($script:UseGum) {
    & gum style --foreground 212 --border double --border-foreground 212 --padding "1 4" --margin "1 2" --width 66 --align center "S O R F" "Local-first desktop assistant" "Installer"
  } else {
    Write-Host ""
    Write-Host "Sorf installer - local-first desktop assistant"
    Write-Host ""
  }
  $script:BannerShown = $true
  $env:SORF_BANNER_SHOWN = "1"
}

function Ensure-Gum {
  $existing = Get-Command gum -ErrorAction SilentlyContinue
  if ($existing) { return $true }

  $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
  $gumDir = Join-Path $localAppData "Programs\gum"
  $gumExe = Join-Path $gumDir "gum.exe"
  if (Test-Path $gumExe) {
    $env:PATH = "$gumDir;$env:PATH"
    return $true
  }

  Write-Host "Installing gum (Charm CLI) for the installer UI..."
  try {
    $tag = if ($env:GUM_VERSION) { $env:GUM_VERSION } else { "" }
    if (-not $tag) {
      try {
        $release = Invoke-RestMethod -Uri "https://api.github.com/repos/charmbracelet/gum/releases/latest" -Headers @{ "User-Agent" = "sorf-installer" } -TimeoutSec 20
        $tag = [string]$release.tag_name
      } catch {}
    }
    if (-not $tag) { $tag = "v2.0.2" }
    $ver = $tag.TrimStart("v")
    $arch = if ([Environment]::Is64BitOperatingSystem) { "x86_64" } else { "i386" }
    $url = "https://github.com/charmbracelet/gum/releases/download/$tag/gum_${ver}_Windows_${arch}.zip"
    $tmp = Join-Path $env:TEMP "sorf-gum-$ver"
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    $zip = Join-Path $tmp "gum.zip"
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 90
    Expand-Archive -Path $zip -DestinationPath $tmp -Force
    $found = Get-ChildItem -Path $tmp -Filter "gum.exe" -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) {
      New-Item -ItemType Directory -Path $gumDir -Force | Out-Null
      Copy-Item $found.FullName $gumExe -Force
      $env:PATH = "$gumDir;$env:PATH"
      try {
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $parts = @()
        if ($userPath) { $parts = @($userPath -split ";" | Where-Object { $_ }) }
        if (-not ($parts -contains $gumDir)) {
          [Environment]::SetEnvironmentVariable("Path", (@($gumDir) + $parts) -join ";", "User")
        }
      } catch {}
      Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
      return $true
    }
  } catch {
    Write-Host "Portable gum download failed: $($_.Exception.Message)"
  }

  # Fallbacks: winget / scoop
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    try {
      & winget install --id charmbracelet.gum --exact --silent --accept-package-agreements --accept-source-agreements 2>$null | Out-Null
    } catch {}
    $found = Get-ChildItem -Path (Join-Path $localAppData "Microsoft\WinGet\Packages") -Filter "gum.exe" -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) {
      $env:PATH = "$(Split-Path -Parent $found.FullName);$env:PATH"
      return $true
    }
  }
  if (Get-Command scoop -ErrorAction SilentlyContinue) {
    try { & scoop install gum 2>$null | Out-Null } catch {}
  }
  return [bool](Get-Command gum -ErrorAction SilentlyContinue)
}

if ($WantsTui) {
  if (Ensure-Gum) { $script:UseGum = $true }
}
if (-not $script:UseGum -and (Get-Command gum -ErrorAction SilentlyContinue) -and ($env:SORF_NO_GUM -ne "1")) {
  $script:UseGum = [bool]($env:SORF_FORCE_GUM -eq "1" -or $WantsTui)
}

Show-Banner

# --- fetch repository if running via irm | iex or outside checkout ----------
if (-not (Test-Path (Join-Path $ScriptDir "installer\wizard.ts"))) {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Fail "git is required to clone Sorf. Install Git for Windows, or download the repo manually and run .\install.ps1 inside it."
  }
  Write-Section "Fetching Sorf"
  if (Test-Path (Join-Path $DestDir "installer\wizard.ts")) {
    Write-Host "Using existing checkout at $DestDir"
  } elseif (Test-Path (Join-Path $DestDir ".git")) {
    & git -C $DestDir pull --ff-only
  } else {
    & git clone $RepoUrl $DestDir
    if ($LASTEXITCODE -ne 0) { Fail "git clone $RepoUrl failed." }
  }
  $clonedInstaller = Join-Path $DestDir "install.ps1"
  if (-not (Test-Path $clonedInstaller)) { Fail "Cloned repository is missing install.ps1" }
  $env:SORF_BANNER_SHOWN = "1"
  & powershell -NoProfile -ExecutionPolicy Bypass -File $clonedInstaller @ScriptArgs
  exit $LASTEXITCODE
}

$Root = $ScriptDir
Set-Location $Root
$env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"

# --- Bun runtime ------------------------------------------------------------
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  if ($NoInstallMode) {
    Write-Host "Bun is required to run the installer. Install it first:"
    Write-Host "  powershell -c `"irm bun.sh/install.ps1 | iex`""
    Write-Host "then rerun: .\install.ps1 $($ScriptArgs -join ' ')"
    exit 0
  }
  Write-Section "Runtime"
  Write-Host "Installing Bun runtime..."
  try {
    Invoke-RestMethod https://bun.sh/install.ps1 | Invoke-Expression
  } catch {
    Fail "Bun installation failed. Install Bun from https://bun.sh and rerun."
  }
  $env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"
  if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    Fail "Bun was installed but is not on PATH. Open a new terminal or add $env:USERPROFILE\.bun\bin to PATH."
  }
}

# --- dependencies -----------------------------------------------------------
if (-not $SkipDeps -and -not $NoInstallMode) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Fail "Node.js 18+ (npm) is required for the desktop UI. Install Node from https://nodejs.org and rerun. Or rerun with --skip-deps to configure first."
  }
  Write-Section "Dependencies"
  if (-not (Test-Path (Join-Path $Root "node_modules"))) {
    Write-Host "Installing backend dependencies (bun)..."
    & bun install
    if ($LASTEXITCODE -ne 0) { Fail "bun install failed." }
  }
  $UiDir = Join-Path $Root "beatrice"
  if ((Test-Path $UiDir) -and -not (Test-Path (Join-Path $UiDir "node_modules"))) {
    Write-Host "Installing desktop UI dependencies (npm)..."
    Push-Location $UiDir
    try {
      & npm install --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) { Fail "npm install in beatrice failed." }
    } finally { Pop-Location }
  }
}

& bun run (Join-Path $Root "installer\wizard.ts") --root $Root @ScriptArgs
exit $LASTEXITCODE
