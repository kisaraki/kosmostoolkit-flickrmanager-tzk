#requires -Version 7
$ErrorActionPreference = "Stop"
if (-not $IsWindows) { throw "This script requires a Windows host with MSVC C++ Build Tools, Rustup, Node.js and WebView2." }
Push-Location (Join-Path $PSScriptRoot "..")
try {
  $env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-msvc"
  & rustup run $env:RUSTUP_TOOLCHAIN cargo --version
  if ($LASTEXITCODE -ne 0) { throw "Install the stable x64 MSVC Rust toolchain and retry." }
  & npm.cmd ci
  if ($LASTEXITCODE -ne 0) { throw "Installing npm dependencies failed." }
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw "TypeScript or Vite build failed." }
  & npm.cmd test
  if ($LASTEXITCODE -ne 0) { throw "Tests failed." }
  & npm.cmd run app:windows
  if ($LASTEXITCODE -ne 0) { throw "Tauri Windows build failed." }
} finally {
  Pop-Location
}
