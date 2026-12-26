Unicode true
ManifestDPIAware true
!include MUI2.nsh
!include x64.nsh
!include WinVer.nsh
!include FileFunc.nsh
; 由 build.mjs 傳入 -DVERSION
!define FULL_ZH "SofaReel 沙發放映室"
!define FULL_EN "SofaReel"
!define UN "Software\Microsoft\Windows\CurrentVersion\Uninstall\SofaReel"
!define VERB "Software\Classes\SystemFileAssociations\video\shell\SofaReel"
Name "$(FULL)"
OutFile "..\build\SofaReel-Setup.exe"
InstallDir "$PROGRAMFILES64\SofaReel"
RequestExecutionLevel admin
!ifdef FAST
  SetCompress off
!else
  SetCompressor /SOLID lzma
  SetCompressorDictSize 64
!endif
VIProductVersion ${VERSION}.0
VIAddVersionKey /LANG=1033 ProductName "${FULL_EN}"
VIAddVersionKey /LANG=1033 FileDescription "${FULL_EN} Setup"
VIAddVersionKey /LANG=1033 FileVersion "${VERSION}"
VIAddVersionKey /LANG=1033 LegalCopyright ""
VIAddVersionKey /LANG=1028 ProductName "${FULL_ZH}"
VIAddVersionKey /LANG=1028 FileDescription "${FULL_ZH} 安裝程式"
VIAddVersionKey /LANG=1028 FileVersion "${VERSION}"
VIAddVersionKey /LANG=1028 LegalCopyright ""
!define MUI_ICON app.ico
!define MUI_UNICON app.ico
!define MUI_WELCOMEFINISHPAGE_BITMAP side.bmp
!define MUI_UNWELCOMEFINISHPAGE_BITMAP side.bmp
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "$(WELCOME_TITLE)"
!define MUI_WELCOMEPAGE_TEXT "$(WELCOME_TEXT)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "$(RUN_NOW)"
!define MUI_FINISHPAGE_RUN_FUNCTION Launch
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
; 依 Windows 的顯示語言自動選擇；都不符合時用第一個（英文）
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "TradChinese"

!macro TEXT ID EN ZH
  LangString ${ID} ${LANG_ENGLISH} "${EN}"
  LangString ${ID} ${LANG_TRADCHINESE} "${ZH}"
!macroend
!insertmacro TEXT FULL "${FULL_EN}" "${FULL_ZH}"
!insertmacro TEXT WELCOME_TITLE "Install SofaReel" "安裝 ${FULL_ZH}"
!insertmacro TEXT WELCOME_TEXT "Pick a video on your PC, load subtitles, and watch it on your TV with Chromecast or Google TV.$\r$\n$\r$\nRequires Windows 10 or later, and Chrome or Edge.$\r$\n$\r$\nSetup adds a firewall rule so TVs on the same network can read the video.$\r$\n$\r$\nIf SofaReel is running, it will be closed first." "在電腦上選影片、載入字幕，用 Chromecast 或 Google TV 在電視上播放。$\r$\n$\r$\n需要 Windows 10 以上，以及 Chrome 或 Edge 瀏覽器。$\r$\n$\r$\n安裝時會設定防火牆，讓同一個網路裡的電視能讀取影片。$\r$\n$\r$\n如果沙發放映室正在執行，會先關閉它。"
!insertmacro TEXT RUN_NOW "Open SofaReel now" "立即開啟沙發放映室"
!insertmacro TEXT NEED_WIN10 "SofaReel requires 64-bit Windows 10 or later." "沙發放映室需要 64 位元的 Windows 10 以上版本。"
!insertmacro TEXT STILL_RUNNING "SofaReel is still running and can't be updated. Restart Windows and try again." "沙發放映室還在執行，無法安裝。請重新開機後再試一次。"
!insertmacro TEXT PLAY_WITH "Play with SofaReel" "用沙發放映室播放"
!insertmacro TEXT REMOVE_OLD "Removing the previous version" "移除舊版（客廳放映機）"
!insertmacro TEXT FIREWALL "Setting up the firewall (local network only)" "設定防火牆（只開放同一個區域網路）"
!insertmacro TEXT FIREWALL_FAILED "Firewall setup failed; the TV may not reach this PC" "防火牆設定失敗，電視可能連不到這台電腦"

!macro RemoveShortcuts
  Delete "$SMPROGRAMS\${FULL_ZH}.lnk"
  Delete "$DESKTOP\${FULL_ZH}.lnk"
  Delete "$SMPROGRAMS\${FULL_EN}.lnk"
  Delete "$DESKTOP\${FULL_EN}.lnk"
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "$(NEED_WIN10)" /SD IDOK
    Abort
  ${EndIf}
  SetRegView 64
FunctionEnd
Function un.onInit
  SetRegView 64
FunctionEnd
; 透過檔案總管開啟，避免播放器跟著安裝程式用系統管理員身分執行
Function Launch
  SetShellVarContext all
  Exec '"$WINDIR\explorer.exe" "$SMPROGRAMS\$(FULL).lnk"'
FunctionEnd

Section
  SetShellVarContext all
  ; 不可加 /T：一鍵更新時安裝程式是播放器的子程序，會連自己一起結束。
  ; 伺服器與 ffmpeg 在同一個 job 裡，圖示程式結束時會跟著結束
  nsExec::Exec 'taskkill /F /IM SofaReel.exe'
  Pop $0
  nsExec::Exec 'taskkill /F /IM SofaReelServer.exe'
  Pop $0
  ; 等舊程式真的放開檔案，避免只更新到一半
  StrCpy $1 0
  ${DoWhile} ${FileExists} "$INSTDIR\SofaReelServer.exe"
    ClearErrors
    FileOpen $2 "$INSTDIR\SofaReelServer.exe" a
    ${IfNot} ${Errors}
      FileClose $2
      ${ExitDo}
    ${EndIf}
    IntOp $1 $1 + 1
    ${If} $1 > 40
      MessageBox MB_ICONSTOP "$(STILL_RUNNING)" /SD IDOK
      Abort
    ${EndIf}
    Sleep 250
  ${Loop}
  ; 改名前的版本（CastPlayer 1.0、1.1）自動移除
  ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\CastPlayer" "UninstallString"
  ${If} $3 != ""
  ${AndIf} ${FileExists} "$PROGRAMFILES64\CastPlayer\Uninstall.exe"
    DetailPrint "$(REMOVE_OLD)"
    ExecWait '"$PROGRAMFILES64\CastPlayer\Uninstall.exe" /S _?=$PROGRAMFILES64\CastPlayer'
    Delete "$PROGRAMFILES64\CastPlayer\Uninstall.exe"
    RMDir "$PROGRAMFILES64\CastPlayer"
  ${EndIf}
  RMDir /r "$INSTDIR\app"
  SetOutPath "$INSTDIR"
  File /r "..\build\dist\*.*"
  SetOutPath "$INSTDIR"
  !insertmacro RemoveShortcuts ; Windows 換過語言時，捷徑名稱會不同
  CreateShortcut "$SMPROGRAMS\$(FULL).lnk" "$INSTDIR\SofaReel.exe" "" "$INSTDIR\app.ico"
  CreateShortcut "$DESKTOP\$(FULL).lnk" "$INSTDIR\SofaReel.exe" "" "$INSTDIR\app.ico"
  WriteRegStr HKLM "${VERB}" "" "$(PLAY_WITH)"
  WriteRegStr HKLM "${VERB}" "Icon" "$INSTDIR\app.ico"
  WriteRegStr HKLM "${VERB}\command" "" '"$INSTDIR\SofaReel.exe" "%1"'
  ; 網頁上的「重新開啟播放器」
  WriteRegStr HKLM "Software\Classes\sofareel" "" "URL:SofaReel"
  WriteRegStr HKLM "Software\Classes\sofareel" "URL Protocol" ""
  WriteRegStr HKLM "Software\Classes\sofareel\shell\open\command" "" '"$INSTDIR\SofaReel.exe" "%1"'
  DetailPrint "$(FIREWALL)"
  nsExec::Exec 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\SofaReelServer.exe"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="SofaReel" dir=in action=allow program="$INSTDIR\SofaReelServer.exe" protocol=TCP remoteip=localsubnet profile=any'
  Pop $0
  ${If} $0 != 0
    DetailPrint "$(FIREWALL_FAILED) ($0)"
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UN}" "DisplayName" "$(FULL)"
  WriteRegStr HKLM "${UN}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UN}" "DisplayIcon" "$INSTDIR\app.ico"
  WriteRegStr HKLM "${UN}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UN}" "NoModify" 1
  WriteRegDWORD HKLM "${UN}" "NoRepair" 1
  SectionGetSize 0 $0
  WriteRegDWORD HKLM "${UN}" "EstimatedSize" $0
SectionEnd

; 一鍵更新（/S /UPDATE）裝完後自動重新開啟
Function .onInstSuccess
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${IfNot} ${Errors}
    SetShellVarContext all
    Call Launch
  ${EndIf}
FunctionEnd

Section Uninstall
  SetShellVarContext all
  nsExec::Exec 'taskkill /F /IM SofaReel.exe'
  Pop $0
  nsExec::Exec 'taskkill /F /IM SofaReelServer.exe'
  Pop $0
  Sleep 500
  nsExec::Exec 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\SofaReelServer.exe"'
  Pop $0
  !insertmacro RemoveShortcuts
  DeleteRegKey HKLM "${VERB}"
  DeleteRegKey HKLM "Software\Classes\sofareel"
  DeleteRegKey HKLM "${UN}"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\licenses"
  Delete "$INSTDIR\SofaReel.exe"
  Delete "$INSTDIR\SofaReelServer.exe"
  Delete "$INSTDIR\ffmpeg.exe"
  Delete "$INSTDIR\ffprobe.exe"
  Delete "$INSTDIR\app.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  SetShellVarContext current
  RMDir /r "$LOCALAPPDATA\SofaReel"
  DeleteRegKey HKCU "Software\SofaReel"
SectionEnd
