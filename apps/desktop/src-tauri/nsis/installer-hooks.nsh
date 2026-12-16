!macro NSIS_HOOK_PREUNINSTALL
  ; Do not stop the background daemon when NSIS runs /UPDATE during app auto-update.
  ${If} $UpdateMode <> 1
    ${If} ${Silent}
      nsExec::Exec '"$INSTDIR\gg.exe" desktop-uninstall-cleanup --force'
      Pop $0
      ${If} $0 != 0
        DetailPrint "gonggong desktop-uninstall-cleanup --force failed with exit code $0"
        SetErrorLevel $0
        Abort
      ${EndIf}
    ${Else}
      nsExec::Exec '"$INSTDIR\gg.exe" desktop-uninstall-cleanup'
      Pop $0
      ${If} $0 == 2
        ${If} $LANGUAGE == 2052
          MessageBox MB_ICONQUESTION|MB_OKCANCEL "检测到共工后台任务、终端或在线预览仍在运行。继续卸载将停止后台客户端并中断这些连接，是否继续卸载？" IDOK retry_cleanup
        ${Else}
          MessageBox MB_ICONQUESTION|MB_OKCANCEL "Gonggong background tasks, terminals, or live previews are currently running. Continuing uninstall will stop the background daemon. Continue anyway?" IDOK retry_cleanup
        ${EndIf}
        Abort
      ${ElseIf} $0 != 0
        Goto cleanup_error_prompt
      ${Else}
        Goto cleanup_done
      ${EndIf}
      retry_cleanup:
      nsExec::Exec '"$INSTDIR\gg.exe" desktop-uninstall-cleanup --force'
      Pop $0
      ${If} $0 != 0
        cleanup_error_prompt:
        ${If} $LANGUAGE == 2052
          MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "未能完全停止或清理共工桌面后台进程（退出码 $0）。请确认没有残余 gg 进程占用后重试，或取消卸载。" IDRETRY retry_cleanup
        ${Else}
          MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "Could not stop or clean up the Gonggong desktop background daemon (exit code $0). Ensure no gg process is locking files and retry, or cancel uninstall." IDRETRY retry_cleanup
        ${EndIf}
        Abort
      ${EndIf}
      cleanup_done:
    ${EndIf}
  ${EndIf}
!macroend
