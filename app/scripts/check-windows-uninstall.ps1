param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$EvidenceDir,
  [string]$Fixture = "$env:RUNNER_TEMP\ds-uninstall-check"
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'Run this destructive check only on a fresh GitHub-hosted Windows runner.'
}
$version = $env:NEXT_VERSION
$Installer = (Get-Item -LiteralPath $Installer).FullName
$expected = Join-Path (Split-Path $PSScriptRoot) "dist-next\DS-SuperAgent-$version-win-x64.exe"
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $Installer -ne $expected) { throw 'Expected the NEXT_VERSION installer in dist-next.' }
$Fixture = (Get-Item -LiteralPath $Fixture).FullName.TrimEnd('\')
if ($Fixture -ne (Join-Path $env:RUNNER_TEMP 'ds-uninstall-check')) { throw 'Expected the pre-seeded ds-uninstall-check runner fixture.' }
if ((node --version) -notmatch '^v24\.') { throw 'Use Node 24.' }
$fixtureScript = Join-Path $PSScriptRoot 'uninstall-fixture.mjs'
$EvidenceDir = (New-Item -ItemType Directory -Force -Path $EvidenceDir).FullName
$program = Join-Path $env:LOCALAPPDATA 'Programs\DS SuperAgent'
$exe = Join-Path $program 'DS SuperAgent.exe'
$uninstaller = Join-Path $program 'Uninstall DS SuperAgent.exe'
$wizardText = @{
  1033 = @{
    label = 'Delete local DS SuperAgent user data'; warning = 'cannot be undone'; finish = 'Finish|Close'
    keep = 'Local user data is kept for reinstallation.'; delete = 'Local user data has been cleared.'
  }
  2052 = @{
    label = '删除 DS SuperAgent 的本机用户数据'; warning = '不可撤销'; finish = '完成|关闭'
    keep = '已保留本机用户数据，重新安装后可继续使用。'; delete = '本机用户数据已清除。'
  }
}

function Get-Installation {
  $entries = @(Get-ChildItem -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
    ForEach-Object { Get-ItemProperty -LiteralPath $_.PSPath } | Where-Object DisplayName -Like 'DS SuperAgent*')
  [ordered]@{
    executable = Test-Path -LiteralPath $exe -PathType Leaf
    uninstaller = Test-Path -LiteralPath $uninstaller -PathType Leaf
    registrations = $entries.Count
    version = $entries[0].DisplayVersion
    currentUser = $entries[0].UninstallString -eq ('"{0}" /currentuser' -f $uninstaller)
  }
}

function Assert-Installed($state) {
  if (!$state.executable -or !$state.uninstaller -or $state.registrations -ne 1 -or !$state.currentUser -or $state.version -ne $version) {
    throw "Expected the updated per-user installation of DS SuperAgent $version."
  }
}

function Wait-For($description, [scriptblock]$probe, $seconds = 45) {
  $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
  do {
    $value = & $probe
    if ($value) { return $value }
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "Timed out waiting for $description."
}

function Invoke-Checked($file, $arguments, [switch]$RunAsNode) {
  $start = [Diagnostics.ProcessStartInfo]::new($file, $arguments)
  if ($RunAsNode) { $start.Environment['ELECTRON_RUN_AS_NODE'] = '1' }
  $process = [Diagnostics.Process]::Start($start)
  if (!$process.WaitForExit(300000)) { throw "Timed out running $file." }
  if ($process.ExitCode -ne 0) { throw "$file exited with $($process.ExitCode)." }
  $process.ExitCode
}

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class NsisPage {
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32")] public static extern IntPtr GetDlgItem(IntPtr dialog, int id);
  [DllImport("user32")] public static extern bool GetWindowRect(IntPtr window, [Out] int[] rect);
  [DllImport("user32")] static extern bool PostMessageW(IntPtr window, int msg, IntPtr w, IntPtr l);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, int msg, int w, StringBuilder l, int flags, int ms, out IntPtr result);
  [DllImport("user32")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, int flags);

  public static int Owner(IntPtr window) {
    int pid;
    GetWindowThreadProcessId(window, out pid);
    return pid;
  }
  public static string ClassName(IntPtr window) {
    var name = new StringBuilder(80);
    GetClassName(window, name, name.Capacity);
    return name.ToString();
  }
  public static IntPtr Dialog(int[] pids) {
    IntPtr dialog = IntPtr.Zero;
    EnumWindows((window, data) => {
      if (Array.IndexOf(pids, Owner(window)) < 0 || !Ready(window) || ClassName(window) != "#32770") return true;
      dialog = window;
      return false;
    }, IntPtr.Zero);
    return dialog;
  }
  public static IntPtr[] Controls(IntPtr dialog) {
    var controls = new List<IntPtr>();
    EnumChildWindows(dialog, (child, data) => {
      if (IsWindowVisible(child)) controls.Add(child);
      return true;
    }, IntPtr.Zero);
    return controls.ToArray();
  }
  // GetWindowText cannot read controls in another process.
  static int Read(IntPtr window, int message, StringBuilder text) {
    IntPtr result;
    if (SendMessageTimeout(window, message, text == null ? 0 : text.Capacity, text, 2, 2000, out result) == IntPtr.Zero)
      throw new TimeoutException("Cannot read NSIS control.");
    return result.ToInt32();
  }
  public static string Text(IntPtr window) {
    var text = new StringBuilder(4096);
    Read(window, 0x000D, text); // WM_GETTEXT
    return text.ToString();
  }
  public static int Check(IntPtr button) { return Read(button, 0x00F0, null); } // BM_GETCHECK
  public static bool Ready(IntPtr button) { return IsWindowVisible(button) && IsWindowEnabled(button); }
  public static void Click(IntPtr button) {
    if (!Ready(button) || !PostMessageW(button, 0x00F5, IntPtr.Zero, IntPtr.Zero)) // BM_CLICK
      throw new InvalidOperationException("Cannot click NSIS button.");
  }
}
'@

function Save-Page($dialog, $name) {
  try {
    Add-Type -AssemblyName System.Drawing
    $rect = [int[]]::new(4)
    if (![NsisPage]::GetWindowRect($dialog, $rect)) { return }
    $image = [Drawing.Bitmap]::new(($rect[2] - $rect[0]), ($rect[3] - $rect[1]), [Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $graphics = [Drawing.Graphics]::FromImage($image)
    $dc = $graphics.GetHdc()
    try { $printed = [NsisPage]::PrintWindow($dialog, $dc, 0) } finally { $graphics.ReleaseHdc($dc) }
    if ($printed) {
      $image.Save((Join-Path $EvidenceDir "$name.png"), [Drawing.Imaging.ImageFormat]::Png)
      return "$name.png"
    }
  } catch { Write-Warning 'NSIS window capture unavailable.' } finally {
    if ($graphics) { $graphics.Dispose() }
    if ($image) { $image.Dispose() }
  }
}

function Get-PromptType($window) {
  # Error captions and bodies can contain paths. Return only fixed categories.
  if ([NsisPage]::Text($window) -match 'NSIS Error') { return 'NSIS Error' }
  if ([NsisPage]::Ready([NsisPage]::GetDlgItem($window, 4))) { return 'Retry/Cancel' }
  if ([NsisPage]::Ready([NsisPage]::GetDlgItem($window, 6))) { return 'Yes/No' }
  $ok = [NsisPage]::GetDlgItem($window, 1)
  if ([NsisPage]::Ready($ok) -and [NsisPage]::Text($ok) -match '^(OK|确定|确认)$') { return 'OK' }
}

function Get-Controls($window) {
  foreach ($child in [NsisPage]::Controls($window)) {
    $text = [NsisPage]::Text($child)
    if ($text) { [pscustomobject]@{ handle = $child; text = $text } }
  }
}

function Open-Wizard($arguments, $text) {
  $launcher = [Diagnostics.Process]::Start($uninstaller, $arguments)
  # NSIS starts a copy in TEMP. Only inspect the launcher and its own child windows.
  Wait-For "the first NSIS page with '$($text.label)' and '$($text.warning)'" {
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($launcher.Id)" -Property ProcessId -OperationTimeoutSec 5
    $handle = [NsisPage]::Dialog(@($launcher.Id) + @($children | Select-Object -ExpandProperty ProcessId))
    if ($handle -eq [IntPtr]::Zero) { return }
    $prompt = Get-PromptType $handle
    if ($prompt) { throw "Unexpected NSIS dialog (#32770, $prompt)." }
    $controls = @(Get-Controls $handle)
    $choices = @($controls | Where-Object { $_.text.Equals($text.label) -and [NsisPage]::ClassName($_.handle) -eq 'Button' })
    if ($choices.Count -ne 1 -or ![NsisPage]::Ready([NsisPage]::GetDlgItem($handle, 1))) { return }
    if ($controls.text -match $text.warning) { [pscustomobject]@{ dialog = $handle; choice = $choices[0]; visibleText = @($controls.text) } }
  }
}

function Invoke-Wizard($action, $language, $report) {
  $text = $wizardText[$language]
  $report.arguments = "/currentuser /LANG=$language"
  $firstPage = Open-Wizard $report.arguments $text
  $report.page = [ordered]@{ language = $language; visibleText = $firstPage.visibleText }
  $page = $report.page
  $checkbox = $firstPage.choice.handle
  $page.checkbox = $firstPage.choice.text
  $dialog = $firstPage.dialog
  $owner = [Diagnostics.Process]::GetProcessById([NsisPage]::Owner($dialog))
  $null = $owner.Handle
  $page.screenshot = Save-Page $dialog $report.step
  $page.defaultChecked = [NsisPage]::Check($checkbox) -eq 1
  if (!$page.defaultChecked -or ![NsisPage]::Ready($checkbox)) { throw 'Expected an enabled, checked option on the first page.' }
  if ($action -eq 'keep') {
    [NsisPage]::Click($checkbox)
    $null = Wait-For 'the checkbox to clear' { [NsisPage]::Check($checkbox) -eq 0 } 5
    $page.uncheckedScreenshot = Save-Page $dialog "$($report.step)-unchecked"
  }
  $page.checkedBeforeClick = [NsisPage]::Check($checkbox) -eq 1
  if ($page.checkedBeforeClick -ne ($action -ne 'keep')) { throw 'Unexpected checkbox state before submission.' }
  $buttonId = if ($action -eq 'cancel') { 2 } else { 1 }
  $button = [NsisPage]::GetDlgItem($dialog, $buttonId)
  $page.clicked = [NsisPage]::Text($button)
  [NsisPage]::Click($button)
  $null = Wait-For 'the NSIS wizard to exit' {
    if ($owner.HasExited) { return $true }
    $window = [NsisPage]::Dialog(@($owner.Id))
    if ($window -eq [IntPtr]::Zero) { return }
    if ($window -ne $dialog) {
      $prompt = Get-PromptType $window
      if (!$prompt) { $prompt = 'unexpected modal' }
      if ($action -ne 'cancel' -or $prompt -ne 'Yes/No') { throw "Unexpected NSIS dialog (#32770, $prompt)." }
      [NsisPage]::Click([NsisPage]::GetDlgItem($window, 6))
    } elseif ($action -ne 'cancel' -and [NsisPage]::Ready($button) -and [NsisPage]::Text($button) -match $text.finish) {
      $report.finishText = @((Get-Controls $dialog).text)
      [NsisPage]::Click($button)
    }
  } 300
  $report.exitCode = $owner.ExitCode
  if ($owner.ExitCode -ne 0 -and !($action -eq 'cancel' -and $owner.ExitCode -eq 1)) { throw 'Unexpected wizard exit code.' }
  if ($action -ne 'cancel' -and $report.finishText -cnotcontains $text[$action]) {
    throw "The $language completion page did not confirm the $action result."
  }
}

function Test-Step($step, $action, $check, $language, [switch]$VerifyLocations) {
  $report = [ordered]@{ step = $step; action = $action; expectedVersion = $version; fixture = $check; result = 'failed' }
  try {
    if ($action -notin 'install', 'updated') { Assert-Installed (Get-Installation) }
    $installing = $action -in 'install', 'overwrite'
    if ($installing) {
      $report.arguments = if ($action -eq 'overwrite') { '/currentuser /S --delete-app-data' } else { '/currentuser /S' }
      $report.exitCode = Invoke-Checked $Installer $report.arguments
    } elseif ($action -in 'silent', 'conflict') {
      $report.arguments = if ($action -eq 'conflict') { '/currentuser /S /KEEP_APP_DATA --updated --delete-app-data' } else { '/currentuser /S' }
      $report.launcherExitCode = Invoke-Checked $uninstaller $report.arguments
    } elseif ($action -ne 'updated') {
      Invoke-Wizard $action $language $report
    }
    if ($installing -or $action -in 'updated', 'cancel') {
      $report.installation = Get-Installation
      Assert-Installed $report.installation
    } else {
      $null = Wait-For 'removal of the app and its HKCU entry' {
        $report.installation = Get-Installation
        !$report.installation.executable -and !$report.installation.uninstaller -and !$report.installation.registrations
      } 300
    }
    $mode = $check
    if ($action -eq 'updated') {
      # quitAndInstall requests a second launch through the Windows shell.
      # Close only that runner installation before selecting the offline profile.
      $relaunched = @(Get-Process -Name 'DS SuperAgent' -ErrorAction SilentlyContinue | Where-Object Path -EQ $exe)
      $report.relaunchedProcesses = $relaunched.Count
      foreach ($process in $relaunched) {
        if (!$process.HasExited) { $process.Kill() }
        if (!$process.WaitForExit(15000)) { throw 'The updated app did not exit.' }
      }
      $report.desktopPreferencesCreated = Test-Path -LiteralPath (Join-Path $env:APPDATA 'DS SuperAgent\Preferences')
      $mode = 'activate'
    }
    $fixtureArgs = '"{0}" {1} "{2}"' -f $fixtureScript, $mode, $Fixture
    if ($VerifyLocations) {
      $report.fixtureExitCode = Invoke-Checked $exe "$fixtureArgs --check-locations" -RunAsNode
      $report.locations = if ($check -eq 'kept') { 'saved data and workspace resumed' } else { 'welcome shown and cancelled' }
    } else {
      $report.fixtureExitCode = Invoke-Checked 'node.exe' $fixtureArgs
    }
    $report.result = 'passed'
  } catch {
    $report.error = $_.Exception.Message
    throw
  } finally {
    [IO.File]::WriteAllText((Join-Path $EvidenceDir "$step.json"), ($report | ConvertTo-Json -Depth 5))
    Write-Host "$step $check $($report.result)"
  }
}

Test-Step '01-auto-update' updated kept
Test-Step '02-silent' silent kept
Test-Step '03-reinstall' install kept
Test-Step '04-overwrite' overwrite kept
Test-Step '05-conflicting-flags' conflict kept
Test-Step '06-reinstall-after-conflict' install kept
Test-Step '07-cancel' cancel kept 1033
Test-Step '08-unchecked' keep kept 2052
Test-Step '09-reinstall-kept' install kept -VerifyLocations
Test-Step '10-default-delete' delete cleared 1033
Test-Step '11-reinstall-cleared' install cleared -VerifyLocations
Test-Step '12-cleanup' silent cleared
