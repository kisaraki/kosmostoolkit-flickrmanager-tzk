; Remove only identified 0.1.x portable executables, after installing the replacement.
; Registry-based upgrades of tzKflickrmanager use the Tauri NSIS upgrade flow.
!macro CleanupPortable ROOT
  Push $0
  Push $1
  StrCpy $0 "${ROOT}\Personal Album Index.exe"
  ${If} ${FileExists} "$0"
  System::Call 'Kernel32::SetEnvironmentVariableW(w "TZK_OLD_EXE",w r0)i.r1'
  ${If} $1 != 0
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "try { $$f = Get-Item -LiteralPath $$env:TZK_OLD_EXE -ErrorAction Stop; $$v = $$f.VersionInfo; if (($$f.Attributes -band 1024) -or $$f.PSIsContainer -or $$v.ProductName -ne $\'Personal Album Index$\' -or $$v.CompanyName -ne $\'personal$\' -or $$v.FileVersion -notlike $\'0.1.*$\') {exit 0}; Remove-Item -LiteralPath $$f.FullName -ErrorAction Stop } catch {exit 1}"'
  Pop $1
  Pop $0
  StrCmp $1 0 +2
  MessageBox MB_ICONEXCLAMATION|MB_OK "Could not remove Personal Album Index. Close the old app and run setup again." /SD IDOK
  ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro CleanupPortable "$EXEDIR"
  !insertmacro CleanupPortable "$EXEDIR\Windows-x64"
  !insertmacro CleanupPortable "$INSTDIR"
  !insertmacro CleanupPortable "$LOCALAPPDATA\FlickrManager"
  !insertmacro CleanupPortable "$LOCALAPPDATA\Personal Album Index"
  System::Call 'Kernel32::SetEnvironmentVariableW(w "TZK_OLD_EXE",p 0)'
!macroend
