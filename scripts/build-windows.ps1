#requires -Version 7
$ErrorActionPreference = "Stop"
if (-not $IsWindows) { throw "This script requires a Windows host with MSVC C++ Build Tools, Rustup, Node.js and WebView2." }
Push-Location (Join-Path $PSScriptRoot "..")
$previousToolchain = $env:RUSTUP_TOOLCHAIN
try {
  $env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-msvc"
  & rustup run $env:RUSTUP_TOOLCHAIN cargo --version
  if ($LASTEXITCODE -ne 0) { throw "Install the stable x64 MSVC Rust toolchain and retry." }
  & npm.cmd run rebuild
  if ($LASTEXITCODE -ne 0) { throw "Windows rebuild failed." }
} finally {
  $env:RUSTUP_TOOLCHAIN = $previousToolchain
  Pop-Location
}
