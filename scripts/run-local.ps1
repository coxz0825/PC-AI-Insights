# 在本机跑采集（方案二：绕过 GitHub Actions 的机房 IP 封锁）
# 用法示例：
#   .\scripts\run-local.ps1                      # 自动模式（每月1号全量，其余补缺）
#   .\scripts\run-local.ps1 -Mode monthly_full   # 强制全量
#   .\scripts\run-local.ps1 -Brands 华为,小米     # 只跑指定品牌
#   .\scripts\run-local.ps1 -Headful             # 开真浏览器，肉眼看着它抓（首次调接口时用）
param(
    [ValidateSet('auto', 'monthly_full', 'daily_missing')]
    [string]$Mode = 'auto',
    [string]$Brands = 'all',
    [switch]$Headful
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

Write-Host "== 本机采集 ==" -ForegroundColor Cyan
Write-Host "仓库: $repo"
Write-Host "模式: $Mode | 品牌: $Brands | 可视化: $($Headful.IsPresent)"

# API Key 优先取环境变量；没有则回落到云端 settings/config 里已保存的 Key
if (-not $env:GEMINI_API_KEY -and -not $env:DEEPSEEK_API_KEY) {
    Write-Host "提示: 未设置 GEMINI_API_KEY / DEEPSEEK_API_KEY，将尝试使用云端【研报模型配置】里保存的 Key。" -ForegroundColor Yellow
}

if (-not (Test-Path (Join-Path $repo 'node_modules\playwright'))) {
    Write-Host "首次运行，安装 Playwright（约 1-2 分钟）..." -ForegroundColor Yellow
    npm init -y | Out-Null
    npm install playwright
    npx playwright install chromium
    npx playwright install-deps chromium
}

$env:SCRAPE_MODE = $Mode
$env:TARGET_BRANDS = $Brands
$env:HEADLESS = if ($Headful) { 'false' } else { 'true' }

node price_scraper.js
exit $LASTEXITCODE
