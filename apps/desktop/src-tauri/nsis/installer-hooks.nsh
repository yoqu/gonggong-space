!macro NSIS_HOOK_PREUNINSTALL
  ; Do not stop the background daemon when NSIS runs /UPDATE during app auto-update.
  ${If} $UpdateMode <> 1
    ${IfNot} ${Silent}
      nsExec::Exec '"$INSTDIR\gg.exe" desktop-uninstall-cleanup --check-busy'
      Pop $0
      ${If} $0 == 2
        ${If} $LANGUAGE == 2052
          MessageBox MB_ICONQUESTION|MB_OKCANCEL "检测到共工后台任务、终端或在线预览仍在运行。继续卸载将停止后台客户端并中断这些连接，是否继续卸载？" IDOK +2
        ${Else}
          MessageBox MB_ICONQUESTION|MB_OKCANCEL "Gonggong background tasks, terminals, or live previews are currently running. Continuing uninstall will stop the background daemon. Continue anyway?" IDOK +2
        ${EndIf}
        Abort
      ${EndIf}
    ${EndIf}
    nsExec::Exec '"$INSTDIR\gg.exe" desktop-uninstall-cleanup --force'
    Pop $0
  ${EndIf}
!macroend
