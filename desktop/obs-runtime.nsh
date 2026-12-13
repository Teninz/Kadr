!macro customInstall
  SetRegView 64
  ClearErrors
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  ${If} $0 != 1
    ExecWait '"$INSTDIR\resources\ObsRuntime\VC_redist.x64.exe" /install /passive /norestart'
  ${EndIf}
!macroend
