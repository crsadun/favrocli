# Installs this command line tool on Windows from the unzipped folder: checks
# Node.js, copies the files, puts the folder on the PATH and tests the result.
#
#   install.cmd                        double-click it, or run it from a terminal
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Dir <folder>] [-Yes] [-NoPath]
#
# -Yes accepts every default. -NoPath skips the PATH change, for a test run.
# This installer ships with favrocli. It finds the tool from the
# .cjs file next to it. Keep this file ASCII: Windows PowerShell 5.1 reads a
# file without a BOM as ANSI.
[CmdletBinding()]
param(
  [string]$Dir,
  [switch]$Yes,
  [switch]$NoPath
)

$ErrorActionPreference = 'Stop'
$MinNode = 20
$Source = $PSScriptRoot

$bundle = Get-ChildItem -Path $Source -Filter '*.cjs' | Select-Object -First 1
if (-not $bundle) {
  Write-Host 'No .cjs file next to install.ps1. Run the installer from the unzipped folder.'
  exit 1
}
$Tool = $bundle.BaseName
$Package = "${Tool}cli"

$NextSteps = @{
  favro = @(
    'Log in with your Favro email and a personal API token.',
    '  In Favro, click your avatar, then My profile > API tokens, and create a token.',
    '  Then run: favro login'
  )
}

function Ask([string]$Question, [string]$Default) {
  if ($Yes) { return $Default }
  $answer = Read-Host "$Question [$Default]"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
  return $answer.Trim()
}

function Confirm-Step([string]$Question) {
  if ($Yes) { return $true }
  $answer = Read-Host "$Question [Y/n]"
  return [string]::IsNullOrWhiteSpace($answer) -or $answer -match '^\s*(y|yes|j|ja)\s*$'
}

# whoami works in Constrained Language Mode too, where .NET calls can fail.
# S-1-16-12288 is the High Mandatory Level: an elevated process.
function Test-Administrator {
  return [bool]((whoami.exe /groups) -match 'S-1-16-12288')
}

function Get-NodeMajor {
  $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $node) { return 0 }
  $version = & $node.Source --version 2>$null
  if ($version -match '^v(\d+)\.') { return [int]$Matches[1] }
  return 0
}

function Update-SessionPath {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
    [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Install-Node {
  $major = Get-NodeMajor
  if ($major -ge $MinNode) {
    Write-Host "Node.js $(node --version) found."
    return
  }
  if ($major -gt 0) {
    Write-Host "Node.js $(node --version) is too old. $Package needs Node.js $MinNode or newer."
  } else {
    Write-Host "Node.js is not installed. $Package needs Node.js $MinNode or newer."
  }
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget -and (Confirm-Step 'Install Node.js LTS with winget now?')) {
    Write-Host 'Windows can ask for administrator rights (UAC) during the Node.js install.'
    & $winget.Source install --id OpenJS.NodeJS.LTS --exact --accept-source-agreements --accept-package-agreements
    Update-SessionPath
    if ((Get-NodeMajor) -ge $MinNode) {
      Write-Host "Node.js $(node --version) installed."
      return
    }
    Write-Host 'The winget install did not give a usable Node.js.'
  }
  Write-Host 'Install Node.js LTS from https://nodejs.org/en/download, then run this installer again.'
  Write-Host 'The Node.js installer needs administrator rights. Ask your IT support if you do not have them.'
  exit 1
}

# The policy that an ordinary PowerShell window uses. The installer itself runs
# with -ExecutionPolicy Bypass, so the Process scope does not count here.
function Get-PersistentExecutionPolicy {
  try {
    foreach ($scope in 'MachinePolicy', 'UserPolicy', 'CurrentUser', 'LocalMachine') {
      $policy = Get-ExecutionPolicy -Scope $scope
      if ($policy -ne 'Undefined') { return "$policy" }
    }
  } catch {
    # Without the answer, assume the strictest policy: it only drops the .ps1.
  }
  return 'Restricted'
}

function Copy-Tool([string]$Target, [bool]$WithPs1) {
  $files = @("$Tool.cjs", "$Tool.cmd", $Tool, 'README.md', 'INSTALL.md', 'CHANGELOG.md')
  if ($WithPs1) { $files += "$Tool.ps1" }
  $sameFolder = (Resolve-Path $Source).Path.TrimEnd('\') -ieq $Target.TrimEnd('\')
  try {
    New-Item -ItemType Directory -Force -Path $Target | Out-Null
    if (-not $sameFolder) {
      foreach ($name in $files) {
        $from = Join-Path $Source $name
        if (Test-Path $from) { Copy-Item -Force -Path $from -Destination (Join-Path $Target $name) }
      }
    }
    $ps1 = Join-Path $Target "$Tool.ps1"
    if (-not $WithPs1 -and (Test-Path $ps1)) { Remove-Item -Force $ps1 }
    # A file from a downloaded zip carries a "from the internet" mark.
    Get-ChildItem -Path $Target -File | Unblock-File
  } catch {
    Write-Host "Could not write to $Target."
    Write-Host "  $($_.Exception.Message)"
    Write-Host 'Choose a folder that you can write to, for example one in your user profile.'
    Write-Host "Or run the installer as administrator: right-click install.cmd > Run as administrator."
    exit 1
  }
}

# Edits the registry value directly. [Environment]::SetEnvironmentVariable
# writes REG_SZ, and that breaks every %VARIABLE% entry already in the PATH.
function Add-ToPath([string]$Key, [string]$Folder) {
  $raw = (Get-Item -Path $Key).GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  $entries = @($raw -split ';' | Where-Object { $_ -ne '' })
  $wanted = $Folder.TrimEnd('\')
  foreach ($entry in $entries) {
    if ([Environment]::ExpandEnvironmentVariables($entry).TrimEnd('\') -ieq $wanted) { return $false }
  }
  Set-ItemProperty -Path $Key -Name Path -Value (($entries + $wanted) -join ';') -Type ExpandString
  return $true
}

# Tells Explorer that the environment changed, so a terminal opened from the
# Start menu gets the new PATH without a new login.
function Send-EnvironmentChange {
  try {
    $signature = '[DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
    $native = Add-Type -MemberDefinition $signature -Name NativeMethods -Namespace InstallerEnvironment -PassThru
    $result = [UIntPtr]::Zero
    [void]$native::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
    return $true
  } catch {
    return $false
  }
}

function Fail([string]$Message) {
  Write-Host ''
  Write-Host "The test failed: $Message"
  exit 1
}

# --- 1. Node.js --------------------------------------------------------------
Write-Host "Installing $Package."
Write-Host ''
Install-Node

# --- 2. Copy -----------------------------------------------------------------
$isAdmin = Test-Administrator
if (-not $Dir) { $Dir = Ask 'Install folder' "C:\tools\$Package" }
$Target = [IO.Path]::GetFullPath($Dir)

$policy = Get-PersistentExecutionPolicy
$withPs1 = $policy -notin 'Restricted', 'AllSigned'
Copy-Tool $Target $withPs1
Write-Host "Copied $Package to $Target."
if (-not $withPs1) {
  Write-Host "The PowerShell execution policy is $policy, so the installer leaves out $Tool.ps1."
  Write-Host "PowerShell then runs $Tool.cmd, which works the same."
}

# --- 3. PATH -----------------------------------------------------------------
if ($NoPath) {
  Write-Host 'Skipped the PATH change (-NoPath).'
} else {
  $scope = 'User'
  if ($isAdmin) {
    Write-Host ''
    Write-Host 'You run the installer as administrator.'
    Write-Host 'If this is a separate administrator account, choose M: U changes the PATH of that account, not yours.'
    $answer = Ask 'Add the folder to the PATH for all users (M) or only for this account (U)?' 'U'
    if ($answer -match '^\s*m') { $scope = 'Machine' }
  } else {
    Write-Host ''
    Write-Host 'You run the installer without administrator rights.'
    Write-Host 'It adds the folder to your own PATH (User). That is enough for you.'
    Write-Host 'To add it for all users, run install.cmd as administrator.'
  }
  $key = if ($scope -eq 'Machine') {
    'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
  } else {
    'HKCU:\Environment'
  }
  try {
    if (Add-ToPath $key $Target) {
      Write-Host "Added $Target to the $scope PATH."
    } else {
      Write-Host "The $scope PATH has $Target already."
    }
  } catch {
    Write-Host "Could not change the $scope PATH: $($_.Exception.Message)"
    Write-Host 'Run install.cmd as administrator, or choose U.'
    exit 1
  }
  $broadcast = Send-EnvironmentChange
}

# --- 4. Test -----------------------------------------------------------------
Write-Host ''
Write-Host 'Testing the install...'
$launcher = Join-Path $Target "$Tool.cmd"
& $launcher version
if ($LASTEXITCODE -ne 0) { Fail "$Tool version returned exit code $LASTEXITCODE." }
# Out-Null, not *> $null: Windows PowerShell 5.1 turns a redirected stderr
# line into an error, and $ErrorActionPreference = 'Stop' then ends the script.
& $launcher help --llm | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "$Tool help --llm returned exit code $LASTEXITCODE." }

if (-not $NoPath) {
  # A new terminal reads the PATH from the registry, so test with that PATH.
  $saved = $env:Path
  try {
    Update-SessionPath
    $found = Get-Command "$Tool.cmd" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  } finally {
    $env:Path = $saved
  }
  if (-not $found) { Fail "a new terminal does not find $Tool on the PATH." }
  $foundDir = (Split-Path -Parent $found.Source).TrimEnd('\')
  if ($foundDir -ine $Target.TrimEnd('\')) {
    Write-Host "Warning: a new terminal finds another $Tool first: $($found.Source)"
    Write-Host "Remove that folder from the PATH, or call $launcher with the full path."
  }
}
Write-Host 'The test passed.'

# --- 5. Next steps -----------------------------------------------------------
Write-Host ''
Write-Host "$Package is installed in $Target."
if (-not $NoPath) {
  if ($broadcast) {
    Write-Host 'Open a new terminal window. A window that is open now keeps the old PATH.'
  } else {
    Write-Host 'Log off and on again, then open a new terminal window. The old PATH stays until then.'
  }
}
Write-Host "Then check the install with: $Tool version"
Write-Host ''
if ($NextSteps.ContainsKey($Tool)) { $NextSteps[$Tool] | ForEach-Object { Write-Host $_ } }
Write-Host ''
Write-Host "For every option, run: $Tool help"
Write-Host 'For an LLM agent (Claude Code, Copilot, Codex), write this in its instructions:'
Write-Host "  Use the $Tool command. Run `"$Tool help --llm`" first: it is the contract."
