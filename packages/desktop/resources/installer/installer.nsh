# NovaWay owns the interactive installer window. The original electron-builder
# installer and uninstaller still handle every /S invocation, registry entry,
# payload extraction, shortcut, and update. No NSIS wizard page is opened.
!include "LogicLib.nsh"
!tempfile NOVAWAY_SETUP_PAYLOAD
!system 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${__FILEDIR__}\..\..\installer-ui\build.ps1" -OutputFile "${NOVAWAY_SETUP_PAYLOAD}"' = 0

!macro NovaWaySetupEnv key value
  System::Call 'kernel32::SetEnvironmentVariableW(w "NOVAWAY_SETUP_${key}",w "${value}")i'
!macroend

!macro NovaWayRunSetupUi
  !insertmacro NovaWaySetupEnv EXE "$EXEPATH"
  !insertmacro NovaWaySetupEnv APP_EXE "${APP_EXECUTABLE_FILENAME}"
  !insertmacro NovaWaySetupEnv REG_KEY "${INSTALL_REGISTRY_KEY}"
  !insertmacro NovaWaySetupEnv UNINSTALL_KEY "${UNINSTALL_REGISTRY_KEY}"
  !insertmacro NovaWaySetupEnv PRODUCT "${PRODUCT_NAME}"
  !insertmacro NovaWaySetupEnv VERSION "${VERSION}"
  !insertmacro NovaWaySetupEnv FOLDER "${APP_FILENAME}"
  !insertmacro NovaWaySetupEnv GUID "${APP_GUID}"
  InitPluginsDir
  # Do not hold a working-directory lock on the tree the worker may remove.
  SetOutPath "$TEMP"
  File /oname=$PLUGINSDIR\novaway-setup-ui.exe "${NOVAWAY_SETUP_PAYLOAD}"
  !delfile "${NOVAWAY_SETUP_PAYLOAD}"
  ClearErrors
  ExecWait '"$PLUGINSDIR\novaway-setup-ui.exe"' $R7
  ${if} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Could not open NovaWay Setup."
    SetErrorLevel 2
    Quit
  ${endif}
!macroend

!macro preInit
  !ifndef BUILD_UNINSTALLER
    ${ifNot} ${Silent}
      !insertmacro check64BitAndSetRegView
      ${if} ${isUpdated}
        !insertmacro NovaWaySetupEnv MODE "update"
      ${else}
        !insertmacro NovaWaySetupEnv MODE "install"
      ${endif}
      ${if} ${isForceRun}
        !insertmacro NovaWaySetupEnv FORCE_RUN "1"
      ${else}
        !insertmacro NovaWaySetupEnv FORCE_RUN "0"
      ${endif}
      ${if} ${isNoDesktopShortcut}
        !insertmacro NovaWaySetupEnv NO_SHORTCUT "1"
      ${else}
        !insertmacro NovaWaySetupEnv NO_SHORTCUT "0"
      ${endif}
      ${GetParameters} $R0
      StrCpy $R1 ""
      ClearErrors
      ${GetOptions} $R0 "/allusers" $R2
      ${ifNot} ${Errors}
        StrCpy $R1 "all"
      ${else}
        ClearErrors
        ${GetOptions} $R0 "/currentuser" $R2
        ${ifNot} ${Errors}
          StrCpy $R1 "user"
        ${endif}
      ${endif}
      !insertmacro NovaWaySetupEnv SCOPE "$R1"
      !insertmacro GetDParameter $R1
      !insertmacro NovaWaySetupEnv DIR "$R1"
      ${StdUtils.GetParameter} $R1 "package-file" ""
      !insertmacro NovaWaySetupEnv PACKAGE "$R1"
      !insertmacro NovaWayRunSetupUi

      # A completed host can request launch. Resolve the installed executable
      # using the engine's registration instead of trusting a path from the UI.
      ${if} $R7 == 10
      ${orIf} $R7 == 11
        ${if} $R7 == 11
          ReadRegStr $R1 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
        ${else}
          ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
        ${endif}
        ${if} $R1 != ""
        ${andIf} ${FileExists} "$R1\${APP_EXECUTABLE_FILENAME}"
          StrCpy $R2 ""
          ${if} ${isUpdated}
            StrCpy $R2 "--updated"
          ${endif}
          ${StdUtils.ExecShellAsUser} $0 "$R1\${APP_EXECUTABLE_FILENAME}" "open" "$R2"
        ${endif}
        StrCpy $R7 0
      ${endif}
      SetErrorLevel $R7
      Quit
    ${endif}
  !endif
!macroend

!macro customUnInit
  !ifdef BUILD_UNINSTALLER
    ${ifNot} ${Silent}
      !insertmacro NovaWaySetupEnv MODE "remove"
      !insertmacro NovaWaySetupEnv DIR "$INSTDIR"
      !insertmacro NovaWaySetupEnv FORCE_RUN "0"
      !insertmacro NovaWaySetupEnv NO_SHORTCUT "0"
      !insertmacro NovaWaySetupEnv PACKAGE ""
      ${if} $installMode == "all"
        !insertmacro NovaWaySetupEnv SCOPE "all"
      ${else}
        !insertmacro NovaWaySetupEnv SCOPE "user"
      ${endif}
      !insertmacro NovaWayRunSetupUi
      SetErrorLevel $R7
      Quit
    ${endif}
  !endif
!macroend

# Refresh existing shell links after replacing the old application files.
!macro customInstall
  ${if} ${isUpdated}
    # 只在快捷方式还存在时重建:用户自己删掉图标的话不擅自复活
    ${if} ${FileExists} "$newDesktopLink"
      ${ifNot} ${isNoDesktopShortcut}
        Delete "$newDesktopLink"
        CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${endIf}
    ${endIf}
    # 开始菜单快捷方式同理,一并重建
    ${if} ${FileExists} "$newStartMenuLink"
      Delete "$newStartMenuLink"
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${endIf}
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
    # The host launches after its completion state. Direct quiet updates keep
    # their existing launch behavior (electron-builder handles --force-run).
    ${StdUtils.TestParameter} $R0 "novaway-ui-worker"
    ${if} $R0 != "true"
    ${andIfNot} ${isForceRun}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
    ${endif}
  ${endIf}
!macroend

# Clean NovaWay user data on uninstall, but not during a standard update.
!macro customUnInstall
  StrCpy $R1 "0"
  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R2
  ${ifNot} ${Errors}
    StrCpy $R1 "1"
  ${else}
    ${ifNot} ${isUpdated}
      StrCpy $R1 "1"
    ${endif}
  ${endif}

  ${if} $R1 == "1"
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "$APPDATA\\${APP_ID}"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}
!macroend
