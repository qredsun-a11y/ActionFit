# run-https.ps1 —— MotionFit HTTPS 快速启动
# 用法：在 TraeGame 目录下执行 powershell -ExecutionPolicy Bypass -File run-https.ps1

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# 1) 找 Python
if (Get-Command python -ErrorAction SilentlyContinue)      { $py = "python" }
elseif (Get-Command py -ErrorAction SilentlyContinue)      { $py = "py" }
else { Write-Host "未检测到 Python，请先安装 Python 3"; exit 1 }
Write-Host "[OK] Python: $py"

# 2) 取本机局域网 IP
$ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
  $_.IPAddress -notmatch '^127\.|^169\.|^0\.|^1\.' -and $_.PrefixOrigin -ne 'WellKnown'
} | Select-Object -ExpandProperty IPAddress

if (-not $ips) { Write-Host "未检测到局域网 IP"; exit 1 }
$localIp = $ips[0]
Write-Host "[OK] 本机 IP: $localIp"

$certDir = Join-Path $PSScriptRoot ".certs"
New-Item -ItemType Directory -Force -Path $certDir | Out-Null
$certFile = Join-Path $certDir "cert.pem"
$keyFile  = Join-Path $certDir "key.pem"
$lastIpFile = Join-Path $certDir "last-ip.txt"

# 3) 判断是否需要重新生成证书
$need = (-not (Test-Path $certFile)) -or ((Test-Path $lastIpFile) -and ((Get-Content $lastIpFile) -ne $localIp))

if ($need) {
  Write-Host "生成自签证书..."
  & $py (Join-Path $PSScriptRoot "tools\gen-cert.py") $localIp $certFile $keyFile
  if ($LASTEXITCODE -ne 0) { Write-Host "证书生成失败"; exit 1 }
  $localIp | Out-File -FilePath $lastIpFile -Encoding ascii
  Write-Host "[OK] 证书完成"
} else {
  Write-Host "[OK] 复用已有证书"
}

# 4) 启动 HTTPS
$port = 8443
Write-Host ""
Write-Host "============================================="
Write-Host " MotionFit 已启动 HTTPS"
Write-Host ""
Write-Host " 本机:  https://localhost:$port"
Write-Host " 手机:  https://${localIp}:$port"
Write-Host ""
Write-Host " 手机首次访问需点 '高级 -> 继续' 信任证书"
Write-Host " 手机与电脑需在同一 WiFi"
Write-Host "============================================="
Write-Host ""

& $py (Join-Path $PSScriptRoot "tools\https-server.py") $port $certFile $keyFile $PSScriptRoot
