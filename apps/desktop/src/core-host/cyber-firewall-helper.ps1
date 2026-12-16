param(
  [Parameter(Mandatory = $true)][string]$RequestFile,
  [Parameter(Mandatory = $true)][string]$ResultFile
)
$ErrorActionPreference = 'Stop'
try {
  $req = Get-Content -LiteralPath $RequestFile -Raw | ConvertFrom-Json
  $ip = [string]$req.ip
  $parsed = $null
  if (-not [System.Net.IPAddress]::TryParse($ip, [ref]$parsed)) { throw 'IP tidak valid' }
  if ([System.Net.IPAddress]::IsLoopback($parsed)) { throw 'IP lokal dilindungi' }
  $tag = $ip -replace '[^A-Za-z0-9]', '-'
  $expected = @("DAMAR-BLOCK-$tag-IN", "DAMAR-BLOCK-$tag-OUT")
  $rules = @($req.rules)
  if ($rules.Count -ne 2 -or $rules[0] -ne $expected[0] -or $rules[1] -ne $expected[1]) { throw 'Nama aturan tidak cocok' }
  $changed = @()
  if ($req.action -eq 'block') {
    $directions = @('Inbound', 'Outbound')
    for ($i = 0; $i -lt 2; $i++) {
      $existing = Get-NetFirewallRule -DisplayName $expected[$i] -ErrorAction SilentlyContinue
      if (-not $existing) {
        New-NetFirewallRule -DisplayName $expected[$i] -Direction $directions[$i] -Action Block -RemoteAddress $ip -Profile Any -Enabled True | Out-Null
        $changed += $expected[$i]
      } else {
        Enable-NetFirewallRule -DisplayName $expected[$i] | Out-Null
      }
    }
  } elseif ($req.action -eq 'unblock') {
    foreach ($name in $expected) {
      $existing = Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
      if ($existing) {
        Remove-NetFirewallRule -DisplayName $name
        $changed += $name
      }
    }
  } else {
    throw 'Aksi tidak dikenal'
  }
  $verified = @(Get-NetFirewallRule -DisplayName 'DAMAR-BLOCK-*' -ErrorAction SilentlyContinue |
    Where-Object { $expected -contains $_.DisplayName } |
    Select-Object -ExpandProperty DisplayName)
  [pscustomobject]@{
    ok = $true
    action = [string]$req.action
    ip = $ip
    rules = $expected
    changed = $changed
    verifiedRules = $verified
    at = (Get-Date).ToUniversalTime().ToString('o')
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ResultFile -Encoding UTF8
  exit 0
} catch {
  [pscustomobject]@{
    ok = $false
    error = $_.Exception.Message
    at = (Get-Date).ToUniversalTime().ToString('o')
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ResultFile -Encoding UTF8
  exit 1
}
