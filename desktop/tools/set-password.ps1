# Sets the password that AI agents use to connect. Asks for it, so it never lands in the command history.
param([string]$Password = $env:DAYMARK_NEW_PASSWORD)
if (-not $Password) {
    $secure = Read-Host 'New connection password (at least 8 characters)' -AsSecureString
    $Password = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}
$base = 'http://127.0.0.1:18780'
$key = (Invoke-RestMethod "$base/api/pair" -Method Post -Headers @{ 'X-Daymark-Pair' = '1' }).key
$body = [Text.Encoding]::UTF8.GetBytes((@{ password = $Password } | ConvertTo-Json -Compress))
Invoke-RestMethod "$base/api/password" -Method Put -Headers @{ Authorization = "Bearer $key" } -ContentType 'application/json' -Body $body | Out-Null
Write-Host 'Password saved. Agents that were connected have to log in again.'
