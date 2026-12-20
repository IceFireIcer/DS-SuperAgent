function Find-ProductRegistration($root) {
  Get-ChildItem -LiteralPath "$root\Software\Microsoft\Windows\CurrentVersion\Uninstall" |
    ForEach-Object { Get-ItemProperty -LiteralPath $_.PSPath } |
    Where-Object DisplayName -Like 'DS SuperAgent*'
}

function Assert-KeptFiles($stage) {
  foreach ($file in ($env:KEPT_FILES -split '\|')) {
    if ((Get-Content -LiteralPath $file -Raw -ErrorAction Stop).Trim() -ne 'kept') {
      throw "$stage changed $file"
    }
  }
}
