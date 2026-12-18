; The Prism Host installer for Windows, which `build-installer.ts` compiles with NSIS's makensis.
; It passes the version, the folder of files to install, the license and the installer's path
; as VERSION, FILE_VERSION, PAYLOAD, LICENSE and OUTFILE.
;
; It installs Prism Host as a Windows service and never touches a photo library. Uninstalling
; keeps the host's data, so installing again keeps its keys and paired devices.

Unicode true
!ifdef FAST_COMPRESS
  ; Pull request checks compile the script to check it and discard the installer, so skip LZMA.
  SetCompress off
!else
  SetCompressor /SOLID lzma
!endif
RequestExecutionLevel admin

!include "MUI2.nsh"
!include "x64.nsh"

!define SERVICE "$INSTDIR\PrismHostService.exe"
; The data and log folders, which PrismHostService.xml names too: %ProgramData%, which NSIS calls
; $APPDATA once `SetShellVarContext all` picks the folders shared by every user.
!define DATA_ROOT "$APPDATA\Prism Host"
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

; The last page offers to show the setup code, which the Prism desktop app asks for.
!define MUI_FINISHPAGE_TITLE "Prism Host is running"
!define MUI_FINISHPAGE_TEXT "Prism Host runs as a Windows service, also with nobody signed in.$\r$\n$\r$\nTo set it up, choose it in Prism on your computer and enter its setup code. Show Setup Code in the Start menu shows it again later."
; Through a function, since MUI's own run option puts the program and its arguments inside one
; double-quoted string, which the quoted script path would end early.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION ShowSetupCode
!define MUI_FINISHPAGE_RUN_TEXT "Show the setup code"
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

Function ShowSetupCode
  Exec '"${POWERSHELL}" ${SCRIPT_ARGS} "$INSTDIR\show-setup-code.ps1"'
FunctionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext all
FunctionEnd

Section "Prism Host"
  ; An update stops the running service first, since Windows can't replace a running program.
  ${If} ${FileExists} "${SERVICE}"
    nsExec::ExecToLog '"${SERVICE}" stop'
    nsExec::ExecToLog '"${SERVICE}" uninstall'
  ${EndIf}

  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; The host's keys live in its data folder, so only the service's account (LocalService,
  ; S-1-5-19), SYSTEM (S-1-5-18) and administrators (S-1-5-32-544) may open it. The numbers are
  ; the accounts' fixed IDs, which work in every language of Windows.
  CreateDirectory "${DATA_ROOT}\data"
  CreateDirectory "${DATA_ROOT}\logs"
  nsExec::ExecToLog 'icacls "${DATA_ROOT}" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M'

  ; Devices on the network reach the host on TCP 8443 and discover it via mDNS on UDP 5353.
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${FIREWALL_RULE}" dir=in action=allow protocol=TCP localport=8443 program="$INSTDIR\runtime\node.exe"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${FIREWALL_RULE}" dir=in action=allow protocol=UDP localport=5353 program="$INSTDIR\runtime\node.exe"'

  nsExec::ExecToLog '"${SERVICE}" install'
  nsExec::ExecToLog '"${SERVICE}" start'

  CreateDirectory "$SMPROGRAMS\Prism Host"
  CreateShortcut "$SMPROGRAMS\Prism Host\Show Setup Code.lnk" "${POWERSHELL}" '${SCRIPT_ARGS} "$INSTDIR\show-setup-code.ps1"'
  CreateShortcut "$SMPROGRAMS\Prism Host\Reset Ownership.lnk" "${POWERSHELL}" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\reset-ownership.ps1"'
  CreateShortcut "$SMPROGRAMS\Prism Host\Uninstall Prism Host.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayName" "Prism Host"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "Publisher" "Prism"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog '"${SERVICE}" stop'
  nsExec::ExecToLog '"${SERVICE}" uninstall'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  RMDir /r "$SMPROGRAMS\Prism Host"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "${UNINSTALL_KEY}"
SectionEnd
