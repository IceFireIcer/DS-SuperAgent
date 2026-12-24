import { spawnSync } from 'node:child_process'

export function captureProductWindow(path, processId, deviceScaleFactor) {
  const outputPath = path.replaceAll("'", "''")
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Drawing',
    "Add-Type -TypeDefinition @'",
    'using System;',
    'using System.Runtime.InteropServices;',
    '[StructLayout(LayoutKind.Sequential)]',
    'public struct NativeWindowRect { public int Left; public int Top; public int Right; public int Bottom; }',
    'public static class NativeWindowCapture {',
    '  [DllImport("user32.dll", SetLastError = true)]',
    '  public static extern bool GetWindowRect(IntPtr handle, out NativeWindowRect bounds);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);',
    '}',
    "'@",
    '$process = Get-Process -Id ' + processId,
    "if ($process.MainWindowTitle -ne 'DS SuperAgent' -or $process.MainWindowHandle -eq 0) { throw 'Product window not available' }",
    '[NativeWindowCapture]::ShowWindow($process.MainWindowHandle, 9) | Out-Null',
    '[NativeWindowCapture]::SetForegroundWindow($process.MainWindowHandle) | Out-Null',
    'Start-Sleep -Milliseconds 250',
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
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) throw new Error('Could not capture the native product window.')
  const line = result.stdout.trim().split(/\r?\n/u).at(-1)
  try { return JSON.parse(line) }
  catch { throw new Error('The native product-window capture returned invalid metadata.') }
}
