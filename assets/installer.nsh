# Extends the assisted NSIS installer of electron-builder. The hooks are
# documented at https://www.electron.build/nsis#custom-nsis-script.
#
# In-app updates start the setup with "--updated --force-run". They only show
# the progress page and then restart Lumberjack, without a single click.

!macro customHeader
  ManifestDPIAware true

  !ifndef BUILD_UNINSTALLER
    LangString welcomeTitle ${LANG_ENGLISH} "Welcome to ${PRODUCT_NAME}"
    LangString welcomeTitle ${LANG_GERMAN} "Willkommen bei ${PRODUCT_NAME}"
    LangString welcomeText ${LANG_ENGLISH} "Open log files, follow live sources and find what matters, even in large datasets.$\r$\n$\r$\nThis wizard installs version ${VERSION}. Existing settings are kept.$\r$\n$\r$\nClick Next to continue."
    LangString welcomeText ${LANG_GERMAN} "Log-Dateien öffnen, Live-Quellen verfolgen und auch in großen Datenmengen schnell das Wichtige finden.$\r$\n$\r$\nDieser Assistent installiert Version ${VERSION}. Vorhandene Einstellungen bleiben erhalten.$\r$\n$\r$\nKlicken Sie auf Weiter, um fortzufahren."
    LangString updatingTitle ${LANG_ENGLISH} "Updating ${PRODUCT_NAME}"
    LangString updatingTitle ${LANG_GERMAN} "${PRODUCT_NAME} wird aktualisiert"
    LangString updatingText ${LANG_ENGLISH} "Installing version ${VERSION}. ${PRODUCT_NAME} then restarts automatically."
    LangString updatingText ${LANG_GERMAN} "Version ${VERSION} wird installiert. ${PRODUCT_NAME} startet danach automatisch neu."
  !endif
!macroend

!macro customWelcomePage
  Function welcomePagePre
    # The elevated instance continues where the first one stopped.
    ${if} ${isUpdated}
    ${orIf} ${UAC_IsInnerInstance}
      Abort
    ${endIf}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE welcomePagePre
  !define MUI_WELCOMEPAGE_TITLE "$(welcomeTitle)"
  !define MUI_WELCOMEPAGE_TEXT "$(welcomeText)"
  !insertmacro MUI_PAGE_WELCOME
!macroend

# An update keeps the scope of the existing installation. The page only appears
# if Lumberjack is installed both for the user and for the whole machine.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      ${if} $hasPerUserInstallation == "1"
      ${andIf} $hasPerMachineInstallation == "0"
        StrCpy $isForceCurrentInstall "1"
      ${elseIf} $hasPerUserInstallation == "0"
      ${andIf} $hasPerMachineInstallation == "1"
        ${ifNot} ${UAC_IsAdmin}
          ShowWindow $HWNDPARENT ${SW_HIDE}
          !insertmacro UAC_RunElevated
          # Bring the installed version back if the user declines the elevation.
          ${if} $0 != 0
            ${StdUtils.ExecShellAsUser} $0 "$perMachineInstallationFolder\${APP_EXECUTABLE_FILENAME}" "open" ""
          ${endIf}
          !insertmacro quitSuccess
        ${endIf}
        StrCpy $isForceMachineInstall "1"
      ${endIf}
    ${endIf}
  !endif
!macroend

!macro customPageAfterChangeDir
  Function installFilesShow
    ${if} ${isUpdated}
      !insertmacro MUI_HEADER_TEXT "$(updatingTitle)" "$(updatingText)"
    ${endIf}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_SHOW installFilesShow
!macroend

!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function finishPagePre
    ${if} ${isUpdated}
    ${andIf} ${isForceRun}
      HideWindow
      Call StartApp
      !insertmacro quitSuccess
    ${endIf}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE finishPagePre
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION StartApp
  !insertmacro MUI_PAGE_FINISH
!macroend
