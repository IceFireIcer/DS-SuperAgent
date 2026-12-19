; Install for the current user only: the installer skips the page that asks
; "for all users or only for me" and never asks for administrator rights.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The LANG_* symbols exist only after addLangs, which runs just before this
; hook; a LangString for a language the build does not load would create a
; phantom language table (makensis warning 6040, treated as error).
!macro customHeader
  !ifdef BUILD_UNINSTALLER
    ; electron-builder otherwise handles --delete-app-data after customUnInstall
    ; with a recursive AppData removal, even on a silent upgrade.
    !ifdef DELETE_APP_DATA_ON_UNINSTALL
      !error "Use the verified product cleanup for uninstall"
    !endif
    !define /redef GetOptions "!insertmacro dsbUninstallOption"
    LangString dsbUnTitle ${LANG_ENGLISH} "Uninstall DS SuperAgent"
    LangString dsbUnTitle ${LANG_SIMPCHINESE} "卸载 DS SuperAgent"
    LangString dsbUnIntro ${LANG_ENGLISH} "Choose what to remove, then click Uninstall."
    LangString dsbUnIntro ${LANG_SIMPCHINESE} "请选择卸载时是否同时删除本机用户数据。"
    LangString dsbDeleteLabel ${LANG_ENGLISH} "Delete local DS SuperAgent user data"
    LangString dsbDeleteLabel ${LANG_SIMPCHINESE} "删除 DS SuperAgent 的本机用户数据"
    LangString dsbDeleteHelp ${LANG_ENGLISH} "This permanently deletes settings, sign-in information, session history, memories and in-app backups. This cannot be undone.$\r$\n$\r$\nClear the checkbox to keep your data for a future installation. Project files are kept."
    LangString dsbDeleteHelp ${LANG_SIMPCHINESE} "将永久删除设置、登录信息、会话记录、记忆和应用内备份。此操作不可撤销。$\r$\n$\r$\n取消勾选可保留数据，重新安装后继续使用。项目文件会保留。"
    LangString dsbQuitFirst ${LANG_ENGLISH} "Quit DS SuperAgent from the system tray and close its background processes, then retry. Cancel to return to the uninstall options."
    LangString dsbQuitFirst ${LANG_SIMPCHINESE} "请从系统托盘退出 DS SuperAgent 并关闭相关后台进程，然后重试。点击“取消”返回卸载选项。"
    LangString dsbIncomplete ${LANG_ENGLISH} "Some data could not be verified or removed. Close programs using these locations and check folder permissions.$\r$\n$\r$\n$dsbRemaining$\r$\n$\r$\nRetry cleanup? Choose No to keep the remaining data and finish uninstalling."
    LangString dsbIncomplete ${LANG_SIMPCHINESE} "部分数据无法核实或删除。请关闭占用以下位置的程序并检查目录权限。$\r$\n$\r$\n$dsbRemaining$\r$\n$\r$\n是否重试清理？选择“否”将保留剩余数据并完成卸载。"
    LangString dsbKept ${LANG_ENGLISH} "Local user data is kept for reinstallation."
    LangString dsbKept ${LANG_SIMPCHINESE} "已保留本机用户数据，重新安装后可继续使用。"
    LangString dsbCleared ${LANG_ENGLISH} "Local user data has been cleared."
    LangString dsbCleared ${LANG_SIMPCHINESE} "本机用户数据已清除。"
    LangString dsbPartial ${LANG_ENGLISH} "Cleanup was incomplete. The remaining data was kept."
    LangString dsbPartial ${LANG_SIMPCHINESE} "清理未完成，已保留剩余数据。"
    LangString dsbLocations ${LANG_ENGLISH} "Full list of remaining locations:"
    LangString dsbLocations ${LANG_SIMPCHINESE} "剩余位置的完整清单："
  !else
    ; Pass --updated and /KEEP_APP_DATA to the previous uninstaller on both
    ; the copied and in-place paths, including a failed installation attempt.
    !define /redef isDeleteAppData "0 == 1"
  !endif
  !ifdef LANG_SIMPCHINESE
    LangString dsbInstDirNotWritable ${LANG_SIMPCHINESE} "无法写入「$dsbCheckTarget」。请换一个位置。"
  !endif
  !ifdef LANG_ENGLISH
    LangString dsbInstDirNotWritable ${LANG_ENGLISH} "Cannot write to $dsbCheckTarget. Choose another location."
  !endif
!macroend

!macro dsbUninstallOption params option out
  !if "${option}" == "--delete-app-data"
    StrCpy ${out} ""
    SetErrors
  !else
    !insertmacro GetOptionsCall "${params}" "${option}" ${out}
  !endif
!macroend

!macro customUnInit
  StrCpy $dsbDelete 0
  StrCpy $dsbCanDelete 0
  ${GetParameters} $R0
  ${GetOptions} $R0 "/LANG=" $R1
  ${If} $R1 == ${LANG_ENGLISH}
  ${OrIf} $R1 == ${LANG_SIMPCHINESE}
    StrCpy $LANGUAGE $R1
  ${EndIf}
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
  ${AndIf} $installMode == "CurrentUser"
    ${GetOptions} $R0 "/KEEP_APP_DATA" $R1
    ${If} ${Errors}
      ${GetOptions} $R0 "--keep-app-data" $R1
      ${If} ${Errors}
        StrCpy $dsbCanDelete 1
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; The assisted installer's customUninstallPage runs after files are removed.
; Use its welcome slot for the last interactive choice before the progress page.
!macro customUnWelcomePage
  Var /GLOBAL dsbCanDelete
  Var /GLOBAL dsbCheckbox
  Var /GLOBAL dsbDelete
  Var /GLOBAL dsbRemaining
  Var /GLOBAL dsbResult
  !define MUI_FINISHPAGE_TEXT "$dsbResult"
  UninstPage custom un.dsbConfirm un.dsbConfirmLeave

  Function un.dsbConfirm
    ; NSIS applies the language selected in un.onInit after that function returns.
    StrCpy $dsbResult "$(dsbKept)"
    !insertmacro MUI_HEADER_TEXT "$(dsbUnTitle)" "$(dsbUnIntro)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Quit
    ${EndIf}
    GetDlgItem $0 $HWNDPARENT 1
    ${NSD_SetText} $0 "$(^UninstallBtn)"
    ${NSD_CreateCheckbox} 0 6u 100% 18u "$(dsbDeleteLabel)"
    Pop $dsbCheckbox
    ${If} $dsbCanDelete == 1
      ${NSD_Check} $dsbCheckbox
      ${NSD_CreateLabel} 12u 28u -12u 100u "$(dsbDeleteHelp)"
    ${Else}
      EnableWindow $dsbCheckbox 0
      ${NSD_CreateLabel} 12u 28u -12u 100u "$(dsbKept)"
    ${EndIf}
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function un.dsbConfirmLeave
    ${NSD_GetState} $dsbCheckbox $dsbDelete
    ${If} $dsbCanDelete == 1
    ${AndIf} $dsbDelete == ${BST_CHECKED}
      ; Let the desktop stop its Host and jobs before the builder can force-quit it.
      dsbWaitForExit:
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
      ${If} $0 != 603
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(dsbQuitFirst)" IDRETRY dsbWaitForExit
        Abort
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

!macro customUnInstall
  ${IfNot} ${Silent}
  ${AndIf} $dsbCanDelete == 1
  ${AndIf} $dsbDelete == ${BST_CHECKED}
    InitPluginsDir
    dsbRetryCleanup:
    Delete "$PLUGINSDIR\remaining.txt"
    System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", w "1") i.r0'
    ${If} $0 == 1
      ClearErrors
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\resources\app.asar\src\uninstall-data.mjs" "$APPDATA" "$PLUGINSDIR\remaining.txt"' $0
      ${If} ${Errors}
        StrCpy $0 1
      ${EndIf}
    ${Else}
      StrCpy $0 1
    ${EndIf}
    ${If} $0 == 0
      StrCpy $dsbResult "$(dsbCleared)"
    ${Else}
      StrCpy $dsbRemaining ""
      FileOpen $1 "$PLUGINSDIR\remaining.txt" r
      ${IfNot} ${Errors}
        ${Do}
          FileReadUTF16LE $1 $2
          ${If} ${Errors}
            ${ExitDo}
          ${EndIf}
          StrCpy $dsbRemaining "$dsbRemaining$2"
          StrLen $3 $dsbRemaining
          ${If} $3 > 700
            ; A long location can exceed the message box's string budget.
            GetTempFileName $4
            CopyFiles /SILENT "$PLUGINSDIR\remaining.txt" "$4"
            ${IfNot} ${Errors}
              StrCpy $dsbRemaining "$(dsbLocations)$\r$\n$4"
            ${EndIf}
            ${ExitDo}
          ${EndIf}
        ${Loop}
        FileClose $1
      ${EndIf}
      ${If} $dsbRemaining == ""
        StrCpy $dsbRemaining "$APPDATA\${PRODUCT_NAME}"
      ${EndIf}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION "$(dsbIncomplete)" IDYES dsbRetryCleanup
      StrCpy $dsbResult "$(dsbPartial)"
    ${EndIf}
  ${EndIf}
!macroend

; #626: the installer never asks for administrator rights, so a folder the user
; cannot write to only fails halfway through the install, with a misleading
; error. A content-less page between the directory page and the install checks
; that the chosen folder can be created and written to, and sends the user back
; to the directory page when it cannot.
!macro customPageAfterChangeDir
  !ifdef allowToChangeInstallationDirectory
    Var /GLOBAL dsbCheckTarget

    ; The builder's default instFilesPre appends APP_FILENAME when the chosen path
    ; lacks the new product name. An upgrade must keep the registered folder instead.
    !define /redef MUI_PAGE_CUSTOMFUNCTION_PRE dsbInstFilesPre

    Function dsbResolveInstDir
      StrCpy $dsbCheckTarget $INSTDIR
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $0 != ""
      ${AndIf} $0 == $INSTDIR
        Return
      ${EndIf}
      Push $INSTDIR
      Call instFilesPre
      StrCpy $dsbCheckTarget $INSTDIR
      Pop $INSTDIR
    FunctionEnd

    Function dsbInstFilesPre
      Call dsbResolveInstDir
      StrCpy $INSTDIR $dsbCheckTarget
    FunctionEnd

    Page custom dsbCheckInstDir

    Function dsbCheckInstDir
      ${if} ${isUpdated}
        Abort
      ${endif}

      ; Probe the same destination that the install page will use.
      Call dsbResolveInstDir

      ; $R1: the nearest ancestor that exists. Folders this check creates are
      ; removed again below, and only as far up as this ancestor.
      StrCpy $R1 $dsbCheckTarget
      ${Do}
        ${If} ${FileExists} "$R1"
          ${ExitDo}
        ${EndIf}
        ${StdUtils.GetParentPath} $R2 "$R1"
        ${If} $R2 == ""
        ${OrIf} $R2 == $R1
          ${ExitDo}
        ${EndIf}
        StrCpy $R1 $R2
      ${Loop}

      ; what the install does right after this: create the folder, write files
      StrCpy $R3 0
      ${IfNot} ${FileExists} "$dsbCheckTarget"
        ClearErrors
        CreateDirectory "$dsbCheckTarget"
        ${If} ${Errors}
          StrCpy $R3 1
        ${EndIf}
      ${EndIf}
      ${If} $R3 == 0
        ClearErrors
        GetTempFileName $R2 "$dsbCheckTarget"
        ${If} ${Errors}
        ${OrIf} $R2 == ""
          StrCpy $R3 1
        ${Else}
          ; updates replace files, so a folder must also allow deleting them
          ClearErrors
          Delete "$R2"
          ${If} ${Errors}
            StrCpy $R3 1
          ${EndIf}
        ${EndIf}
      ${EndIf}

      StrCpy $R4 $dsbCheckTarget
      ${DoWhile} $R4 != $R1
        RMDir "$R4"
        ${StdUtils.GetParentPath} $R2 "$R4"
        ${If} $R2 == ""
        ${OrIf} $R2 == $R4
          ${ExitDo}
        ${EndIf}
        StrCpy $R4 $R2
      ${Loop}

      ${If} $R3 != 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(dsbInstDirNotWritable)"
        SendMessage $HWNDPARENT 0x408 -1 0
      ${EndIf}
      Abort
    FunctionEnd
  !endif
!macroend
