# 编译桌面壳：需要 .NET Framework 4 自带的 csc.exe
# 用法：powershell -ExecutionPolicy Bypass -File build.ps1
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
if (!(Test-Path $csc)) { Write-Error "缺少 csc.exe（需要 .NET Framework 4.x）"; exit 1 }

$srcDir = $PSScriptRoot
$outDir = Join-Path (Split-Path $srcDir -Parent) "dist"
New-Item -ItemType Directory -Force $outDir | Out-Null
$out = Join-Path $outDir "VanBotDesktop.exe"
$icon = Join-Path $srcDir "app.ico"
$files = Get-ChildItem (Join-Path $srcDir "*.cs") | ForEach-Object { $_.FullName }
$refs = @("/r:System.Management.dll")

& $csc /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 $refs /win32icon:"$icon" /out:"$out" $files
if ($LASTEXITCODE -ne 0) { Write-Error "编译失败"; exit 1 }

Write-Host "已生成: $out"