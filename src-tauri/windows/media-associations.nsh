; Registers Vibo as an "Open with" choice for the audio and video it plays
; (`scanner::AUDIO_EXTENSIONS` / `VIDEO_EXTENSIONS`) and for the radio station
; files it opens (`station_file::STATION_FILE_EXTENSIONS`; the lists below are pinned
; to those by `media_open::tests`). Never as the default: Tauri's own
; `fileAssociations` would write each `.ext`'s default value (APP_ASSOCIATE),
; quietly taking mp3 & co. from whatever handled them. This writes only
; OpenWithProgids, the app's SupportedTypes and its Capabilities (which lists
; Vibo under Settings -> Default apps, where the user can choose it).
;
; Installer hook: wired in tauri.windows.conf.json (bundle.windows.nsis.installerHooks).

!macro VIBO_MEDIA_CLASS CLASS DESC
  WriteRegStr SHCTX "Software\Classes\${CLASS}" "" "${DESC}"
  WriteRegStr SHCTX "Software\Classes\${CLASS}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "Software\Classes\${CLASS}\shell" "" "open"
  WriteRegStr SHCTX "Software\Classes\${CLASS}\shell\open" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\${CLASS}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
!macroend

!macro VIBO_OPEN_WITH EXT CLASS
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${CLASS}" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${EXT}" ""
  WriteRegStr SHCTX "Software\Viboplr\Capabilities\FileAssociations" ".${EXT}" "${CLASS}"
!macroend

!macro VIBO_REMOVE_OPEN_WITH EXT CLASS
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${CLASS}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro VIBO_MEDIA_CLASS "Viboplr.Audio" "Audio file"
  !insertmacro VIBO_MEDIA_CLASS "Viboplr.Video" "Video file"
  !insertmacro VIBO_MEDIA_CLASS "Viboplr.Station" "Radio station or playlist"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr SHCTX "Software\Viboplr\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Viboplr\Capabilities" "ApplicationDescription" "Music and video player"
  WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}" "Software\Viboplr\Capabilities"
  !insertmacro VIBO_OPEN_WITH "mp3" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "flac" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "aac" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "m4a" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "wav" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "opus" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "alac" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "wma" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "ogg" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "oga" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "spx" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "aiff" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "aif" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "aifc" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "ape" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "wv" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "tta" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "dsf" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "dff" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "mpc" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "mka" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "caf" "Viboplr.Audio"
  !insertmacro VIBO_OPEN_WITH "mp4" "Viboplr.Video"
  !insertmacro VIBO_OPEN_WITH "m4v" "Viboplr.Video"
  !insertmacro VIBO_OPEN_WITH "mov" "Viboplr.Video"
  !insertmacro VIBO_OPEN_WITH "webm" "Viboplr.Video"
  !insertmacro VIBO_OPEN_WITH "mkv" "Viboplr.Video"
  !insertmacro VIBO_OPEN_WITH "avi" "Viboplr.Video"
  !insertmacro VIBO_OPEN_WITH "wmv" "Viboplr.Video"
  !insertmacro VIBO_OPEN_WITH "pls" "Viboplr.Station"
  !insertmacro VIBO_OPEN_WITH "m3u" "Viboplr.Station"
  System::Call "shell32::SHChangeNotify(i,i,i,i) (0x08000000, 0x1000, 0, 0)"
!macroend

; An update runs the old uninstaller with /UPDATE before the new install
; writes everything again; leave the keys alone then.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
  !insertmacro VIBO_REMOVE_OPEN_WITH "mp3" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "flac" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "aac" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "m4a" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "wav" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "opus" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "alac" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "wma" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "ogg" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "oga" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "spx" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "aiff" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "aif" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "aifc" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "ape" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "wv" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "tta" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "dsf" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "dff" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "mpc" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "mka" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "caf" "Viboplr.Audio"
  !insertmacro VIBO_REMOVE_OPEN_WITH "mp4" "Viboplr.Video"
  !insertmacro VIBO_REMOVE_OPEN_WITH "m4v" "Viboplr.Video"
  !insertmacro VIBO_REMOVE_OPEN_WITH "mov" "Viboplr.Video"
  !insertmacro VIBO_REMOVE_OPEN_WITH "webm" "Viboplr.Video"
  !insertmacro VIBO_REMOVE_OPEN_WITH "mkv" "Viboplr.Video"
  !insertmacro VIBO_REMOVE_OPEN_WITH "avi" "Viboplr.Video"
  !insertmacro VIBO_REMOVE_OPEN_WITH "wmv" "Viboplr.Video"
  !insertmacro VIBO_REMOVE_OPEN_WITH "pls" "Viboplr.Station"
  !insertmacro VIBO_REMOVE_OPEN_WITH "m3u" "Viboplr.Station"
    DeleteRegKey SHCTX "Software\Classes\Viboplr.Audio"
    DeleteRegKey SHCTX "Software\Classes\Viboplr.Video"
    DeleteRegKey SHCTX "Software\Classes\Viboplr.Station"
    DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
    DeleteRegValue SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}"
    DeleteRegKey SHCTX "Software\Viboplr"
    System::Call "shell32::SHChangeNotify(i,i,i,i) (0x08000000, 0x1000, 0, 0)"
  ${EndIf}
!macroend
