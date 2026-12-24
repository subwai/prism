; The Prism Host installer for Windows, which `build-installer.ts` compiles with NSIS's makensis.
; It passes the version, the folder of files to install, the license and the installer's path
; as VERSION, FILE_VERSION, PAYLOAD, LICENSE and OUTFILE.
;
; It installs Prism Host as a Windows service alongside its desktop app and never touches a
; photo library. Uninstalling keeps the host's data, so installing again keeps its keys and paired
; devices.

Unicode true
!ifdef FAST_COMPRESS
  ; Pull request checks compile the script to check it and discard the installer, so skip LZMA.
  SetCompress off
!else
  SetCompressor /SOLID lzma
!endif
RequestExecutionLevel admin

!include "FileFunc.nsh"
!include "MUI2.nsh"
!include "x64.nsh"

!define SERVICE "$INSTDIR\PrismHostService.exe"
!define DESKTOP_APP_EXE "$INSTDIR\desktop\Prism Host.exe"
; The data, control and log folders, which PrismHostService.xml names too: %ProgramData%, which
; NSIS calls $APPDATA once `SetShellVarContext all` picks the folders shared by every user.
!define DATA_ROOT "$APPDATA\Prism Host"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define RUN_VALUE "Prism Host"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PrismHost"
!define FIREWALL_RULE "Prism Host"
!define POWERSHELL "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
!define SCRIPT_ARGS '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File'

Name "Prism Host ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\Prism Host"

VIProductVersion "${FILE_VERSION}"
VIAddVersionKey "ProductName" "Prism Host"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "Prism Host installer"
VIAddVersionKey "LegalCopyright" "GPL-3.0-only"

; The last page offers to launch the desktop app, which shows status, setup code and settings.
!define MUI_FINISHPAGE_TITLE "Prism Host is running"
!define MUI_FINISHPAGE_TEXT "Prism Host runs as a Windows service, also with nobody signed in.$\r$\n$\r$\nOpen Prism Host from the system tray or Start menu to view status, copy the setup code, and adjust settings."
; Through a function, since MUI's own run option puts the program and its arguments inside one
; double-quoted string.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchDesktopApp
!define MUI_FINISHPAGE_RUN_TEXT "Launch Prism Host in the system tray"
!insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Prism Host needs 64-bit Windows."
    Abort
  ${EndIf}
  SetRegView 64
  SetShellVarContext all
FunctionEnd

Function LaunchDesktopApp
  Exec '"${DESKTOP_APP_EXE}"'
FunctionEnd

Function .onInstSuccess
  ; Silent updates triggered by "Restart to Update" pass --force-run so the tray app reopens.
  IfSilent 0 done
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "--force-run" $1
  IfErrors done
  Exec '"${DESKTOP_APP_EXE}"'
  done:
FunctionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext all
FunctionEnd

Section "Prism Host"
  ; An update stops the running desktop app and service first, since Windows can't replace running files.
  nsExec::ExecToLog 'taskkill /IM "Prism Host.exe" /F'
  ${If} ${FileExists} "${SERVICE}"
    nsExec::ExecToLog '"${SERVICE}" stop'
    nsExec::ExecToLog '"${SERVICE}" uninstall'
  ${EndIf}
  ; Earlier builds kept the desktop app in a folder named tray, so an update removes that copy.
  RMDir /r "$INSTDIR\tray"

  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; The host's keys live in its data folder, so only the service's account (LocalService,
  ; S-1-5-19), SYSTEM (S-1-5-18) and administrators (S-1-5-32-544) may open it. The numbers are
  ; the accounts' fixed IDs, which work in every language of Windows.
  CreateDirectory "${DATA_ROOT}\data"
  CreateDirectory "${DATA_ROOT}\logs"
  CreateDirectory "${DATA_ROOT}\control"
  nsExec::ExecToLog 'icacls "${DATA_ROOT}" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M'
  ; Only the control folder grants read access to the locally signed-in user (INTERACTIVE, S-1-5-4)
  ; so the desktop app can read control.json without ever gaining access to data\host.db.
  nsExec::ExecToLog 'icacls "${DATA_ROOT}\control" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M *S-1-5-4:(OI)(CI)R'

  ; Devices on the network reach the host on TCP 8443 and discover it via mDNS on UDP 5353.
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${FIREWALL_RULE}" dir=in action=allow protocol=TCP localport=8443 program="$INSTDIR\runtime\node.exe"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${FIREWALL_RULE}" dir=in action=allow protocol=UDP localport=5353 program="$INSTDIR\runtime\node.exe"'

  nsExec::ExecToLog '"${SERVICE}" install'
  nsExec::ExecToLog '"${SERVICE}" start'

  CreateDirectory "$SMPROGRAMS\Prism Host"
  CreateShortcut "$SMPROGRAMS\Prism Host\Prism Host.lnk" "${DESKTOP_APP_EXE}"
  CreateShortcut "$SMPROGRAMS\Prism Host\Show Setup Code.lnk" "${POWERSHELL}" '${SCRIPT_ARGS} "$INSTDIR\show-setup-code.ps1"'
  CreateShortcut "$SMPROGRAMS\Prism Host\Reset Ownership.lnk" "${POWERSHELL}" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\reset-ownership.ps1"'
  CreateShortcut "$SMPROGRAMS\Prism Host\Uninstall Prism Host.lnk" "$INSTDIR\Uninstall.exe"

  ; Start the desktop app automatically when a desktop user signs in.
  WriteRegStr HKLM "${RUN_KEY}" "${RUN_VALUE}" '"${DESKTOP_APP_EXE}"'

  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayName" "Prism Host"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "Publisher" "Prism"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /IM "Prism Host.exe" /F'
  nsExec::ExecToLog '"${SERVICE}" stop'
  nsExec::ExecToLog '"${SERVICE}" uninstall'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  DeleteRegValue HKLM "${RUN_KEY}" "${RUN_VALUE}"
  RMDir /r "$SMPROGRAMS\Prism Host"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "${UNINSTALL_KEY}"
SectionEnd
