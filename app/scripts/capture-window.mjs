import { spawnSync } from 'node:child_process'

function runPowerShell(script) {
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) throw new Error('Could not inspect the native product window.')
  const line = result.stdout.trim().split(/\r?\n/u).at(-1)
  try { return JSON.parse(line) }
  catch { throw new Error('The native product-window inspection returned invalid metadata.') }
}

const nativeWindowTypes = [
  'using System;',
  'using System.Runtime.InteropServices;',
  '[StructLayout(LayoutKind.Sequential)]',
  'public struct NativeWindowRect { public int Left; public int Top; public int Right; public int Bottom; }',
  'public static class NativeWindowCapture {',
  '  [DllImport("user32.dll", SetLastError = true)]',
  '  public static extern bool GetWindowRect(IntPtr handle, out NativeWindowRect bounds);',
  '  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr handle);',
  '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);',
  '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int width, int height, uint flags);',
  '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);',
  '  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);',
  '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);',
  '}',
]

function productWindowScript(processId, operation) {
  if (!Number.isInteger(processId) || processId <= 0) throw new TypeError('A valid product process ID is required.')
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition @'",
    ...nativeWindowTypes,
    "'@",
    '$process = Get-Process -Id ' + processId,
    "if ($process.MainWindowTitle -ne 'DS SuperAgent' -or $process.MainWindowHandle -eq 0) { throw 'Product window not available' }",
    ...operation,
    '$bounds = New-Object NativeWindowRect',
    "if (-not [NativeWindowCapture]::GetWindowRect($process.MainWindowHandle, [ref]$bounds)) { throw 'Window bounds unavailable' }",
    '$state = if ([NativeWindowCapture]::IsIconic($process.MainWindowHandle)) { "minimized" } elseif ([NativeWindowCapture]::IsZoomed($process.MainWindowHandle)) { "maximized" } else { "normal" }',
    '@{ left = $bounds.Left; top = $bounds.Top; width = $bounds.Right - $bounds.Left; height = $bounds.Bottom - $bounds.Top; windowState = $state } | ConvertTo-Json -Compress',
  ].join('\n')
}

export function getProductWindowBounds(processId) {
  return { bounds: runPowerShell(productWindowScript(processId, [])) }
}

export function setProductWindowBounds(processId, bounds) {
  const values = [bounds?.left, bounds?.top, bounds?.width, bounds?.height]
  if (!values.every(Number.isInteger) || bounds.width <= 0 || bounds.height <= 0) {
    throw new TypeError('Valid native product-window bounds are required.')
  }
  const operation = [
    'if ([NativeWindowCapture]::IsIconic($process.MainWindowHandle)) { throw \'Product window is minimized\' }',
    'if (-not [NativeWindowCapture]::SetWindowPos($process.MainWindowHandle, [IntPtr]::Zero, ' +
      bounds.left + ', ' + bounds.top + ', ' + bounds.width + ', ' + bounds.height + ', 0x0014)) { throw \'Window position unavailable\' }',
  ]
  return runPowerShell(productWindowScript(processId, operation))
}

export function dragProductWindow(processId, dx, dy) {
  if (![dx, dy].every(Number.isInteger)) throw new TypeError('Integer native drag offsets are required.')
  const operation = [
    '[NativeWindowCapture]::ShowWindow($process.MainWindowHandle, 9) | Out-Null',
    '[NativeWindowCapture]::SetForegroundWindow($process.MainWindowHandle) | Out-Null',
    '$dragBounds = New-Object NativeWindowRect',
    "if (-not [NativeWindowCapture]::GetWindowRect($process.MainWindowHandle, [ref]$dragBounds)) { throw 'Window bounds unavailable' }",
    '$startX = $dragBounds.Left + [math]::Floor(($dragBounds.Right - $dragBounds.Left) / 2)',
    '$startY = $dragBounds.Top + 20',
    '[NativeWindowCapture]::SetCursorPos($startX, $startY) | Out-Null',
    'Start-Sleep -Milliseconds 100',
    '[NativeWindowCapture]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)',
    '[NativeWindowCapture]::SetCursorPos($startX + ' + dx + ', $startY + ' + dy + ') | Out-Null',
    'Start-Sleep -Milliseconds 150',
    '[NativeWindowCapture]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)',
  ]
  return runPowerShell(productWindowScript(processId, operation))
}

export function captureProductWindow(path, processId, deviceScaleFactor) {
  const outputPath = path.replaceAll("'", "''")
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Drawing',
    "Add-Type -TypeDefinition @'",
    ...nativeWindowTypes.slice(0, 7),
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);',
    '}',
    "'@",
    '$process = Get-Process -Id ' + processId,
    "if ($process.MainWindowTitle -ne 'DS SuperAgent' -or $process.MainWindowHandle -eq 0) { throw 'Product window not available' }",
    '[NativeWindowCapture]::ShowWindow($process.MainWindowHandle, 9) | Out-Null',
    '[NativeWindowCapture]::SetForegroundWindow($process.MainWindowHandle) | Out-Null',
    'Start-Sleep -Milliseconds 250',
    "if ([NativeWindowCapture]::GetForegroundWindow() -ne $process.MainWindowHandle) { throw 'Product window did not receive foreground focus' }",
    '$bounds = New-Object NativeWindowRect',
    "if (-not [NativeWindowCapture]::GetWindowRect($process.MainWindowHandle, [ref]$bounds)) { throw 'Window bounds unavailable' }",
    '$width = $bounds.Right - $bounds.Left',
    '$height = $bounds.Bottom - $bounds.Top',
    "if ($width -lt 600 -or $height -lt 400) { throw 'Unexpected product window size' }",
    '$bitmap = New-Object System.Drawing.Bitmap($width, $height)',
    '$graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
    'try {',
    '  $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)',
    "  $bitmap.Save('" + outputPath + "', [System.Drawing.Imaging.ImageFormat]::Png)",
    '  $y = [math]::Min($height - 1, [math]::Max(0, [math]::Round(20 * ' + deviceScaleFactor + ')))',
    '  $samples = @(0.08, 0.22, 0.42, 0.62, 0.82) | ForEach-Object {',
    '    $pixel = $bitmap.GetPixel([math]::Min($width - 1, [math]::Round($width * $_)), $y)',
    "    '#{0:X2}{1:X2}{2:X2}' -f $pixel.R, $pixel.G, $pixel.B",
    '  }',
    "  @{ width = $width; height = $height; captionSamples = @($samples) } | ConvertTo-Json -Compress",
    '} finally { $graphics.Dispose(); $bitmap.Dispose() }',
  ].join('\n')
  return runPowerShell(script)
}
