# Windows PowerShell installer for Sorf.
# Interactive in a terminal; agent-friendly with --config <file> or flags.
# Also works via irm ... | iex: clones Sorf if the script is not inside the repo.
$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:SORF_REPO_URL) { $env:SORF_REPO_URL } else { "https://github.com/mars-shal/Sorf.git" }
$DestDir = if ($env:SORF_DIR) { $env:SORF_DIR } else { Join-Path $HOME "Sorf" }
$ScriptDir = if ($MyInvocation.MyCommand.Path) { Split-Path -Parent $MyInvocation.MyCommand.Path } else { (Get-Location).Path }

if (-not (Test-Path (Join-Path $ScriptDir "installer\wizard.ts"))) {
  Write-Host "Sorf installer: repository files not found - fetching from $RepoUrl ..."
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "ERROR: git is required to clone Sorf. Install Git for Windows, or download the repo manually and run .\install.ps1 inside it." -ForegroundColor Red
    exit 1
  }
  if (-not (Test-Path (Join-Path $DestDir "installer\wizard.ts"))) {
    if (Test-Path (Join-Path $DestDir ".git")) {
      Push-Location $DestDir
      try { & git pull --ff-only } finally { Pop-Location }
    } else {
      & git clone $RepoUrl $DestDir
    }
  }
  $clonedInstaller = Join-Path $DestDir "install.ps1"
  if (-not (Test-Path $clonedInstaller)) {
    Write-Host "ERROR: cloned repository is missing install.ps1" -ForegroundColor Red
    exit 1
  }
  & powershell -NoProfile -ExecutionPolicy Bypass -File $clonedInstaller @args
  exit $LASTEXITCODE
}

$Root = $ScriptDir
Set-Location $Root

$AllArgs = @($args)
$SkipDeps = $AllArgs -contains "--skip-deps"
$NoInstallMode = $false
foreach ($a in $AllArgs) {
  if ($a -in @("--help", "-h", "--list-tools", "--list-themes", "--list-providers", "--print-config", "--dry-run")) {
    $NoInstallMode = $true
  }
}

$env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  if ($NoInstallMode) {
    Write-Host "Bun is required to run the installer. Install it first:"
    Write-Host "  powershell -c `"irm bun.sh/install.ps1 | iex`""
    Write-Host "then rerun: .\install.ps1 $($AllArgs -join ' ')"
    exit 0
  }
  Write-Host "Bun not found - installing Bun to $env:USERPROFILE\.bun ..."
  try {
    Invoke-RestMethod https://bun.sh/install.ps1 | Invoke-Expression
  } catch {
    Write-Host "ERROR: Bun installation failed. Install Bun from https://bun.sh and rerun." -ForegroundColor Red
    exit 1
  }
  $env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"
  if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    Write-Host "ERROR: Bun was installed but is not on PATH. Open a new terminal or add $env:USERPROFILE\.bun\bin to PATH." -ForegroundColor Red
    exit 1
  }
}

if (-not $SkipDeps -and -not $NoInstallMode) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host "ERROR: Node.js 18+ (npm) is required for the desktop UI. Install Node from https://nodejs.org and rerun." -ForegroundColor Red
    Write-Host "Or rerun with --skip-deps if you want to configure first."
    exit 1
  }
  if (-not (Test-Path (Join-Path $Root "node_modules"))) {
    Write-Host "Installing backend dependencies with bun..."
    & bun install
  }
  $UiDir = Join-Path $Root "beatrice"
  if ((Test-Path $UiDir) -and -not (Test-Path (Join-Path $UiDir "node_modules"))) {
    Write-Host "Installing desktop UI dependencies with npm..."
    Push-Location $UiDir
    try { & npm install --no-audit --no-fund } finally { Pop-Location }
  }
}

& bun run (Join-Path $Root "installer\wizard.ts") --root $Root @AllArgs
exit $LASTEXITCODE
