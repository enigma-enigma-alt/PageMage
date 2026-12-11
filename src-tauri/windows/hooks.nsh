; PageMage installer hooks (NSIS).
; File associations are optional: the installer asks, and silent installs
; never change them. The "Edit with PageMage" context-menu entry and the
; "Open with" registration are added for the current user only.

!macro NSIS_HOOK_POSTINSTALL
  ; Application registration so Windows lists PageMage in "Open with".
  WriteRegStr HKCU "Software\Classes\Applications\PageMage.exe\shell\open\command" "" '"$INSTDIR\PageMage.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\PageMage.exe\SupportedTypes" ".pdf" ""
  WriteRegStr HKCU "Software\Classes\Applications\PageMage.exe\SupportedTypes" ".docx" ""
  WriteRegStr HKCU "Software\Classes\PageMage.Document\DefaultIcon" "" '"$INSTDIR\PageMage.exe",0'
  WriteRegStr HKCU "Software\Classes\PageMage.Document\shell\open\command" "" '"$INSTDIR\PageMage.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\.pdf\OpenWithProgids" "PageMage.Document" ""
  WriteRegStr HKCU "Software\Classes\.docx\OpenWithProgids" "PageMage.Document" ""

  ; Right-click "Edit with PageMage" on PDF and DOCX files.
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\PageMage.Edit" "" "Edit with PageMage"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\PageMage.Edit" "Icon" '"$INSTDIR\PageMage.exe",0'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\PageMage.Edit\command" "" '"$INSTDIR\PageMage.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.docx\shell\PageMage.Edit" "" "Edit with PageMage"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.docx\shell\PageMage.Edit" "Icon" '"$INSTDIR\PageMage.exe",0'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.docx\shell\PageMage.Edit\command" "" '"$INSTDIR\PageMage.exe" "%1"'

  ; Optional default association (never forced; skipped for silent installs).
  IfSilent pm_skip_assoc
  MessageBox MB_YESNO|MB_ICONQUESTION "Make PageMage the default app for PDF and DOCX files?$\r$\n$\r$\nYou can change this later in Windows Settings > Default apps." /SD IDNO IDNO pm_skip_assoc
    WriteRegStr HKCU "Software\Classes\.pdf" "" "PageMage.Document"
    WriteRegStr HKCU "Software\Classes\.docx" "" "PageMage.Document"
    ; Windows 10/11 may still ask the user to confirm the default in Settings.
  pm_skip_assoc:
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\Applications\PageMage.exe"
  DeleteRegKey HKCU "Software\Classes\PageMage.Document"
  DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "PageMage.Document"
  DeleteRegValue HKCU "Software\Classes\.docx\OpenWithProgids" "PageMage.Document"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\PageMage.Edit"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.docx\shell\PageMage.Edit"
  ReadRegStr $0 HKCU "Software\Classes\.pdf" ""
  StrCmp $0 "PageMage.Document" 0 +2
    DeleteRegValue HKCU "Software\Classes\.pdf" ""
  ReadRegStr $0 HKCU "Software\Classes\.docx" ""
  StrCmp $0 "PageMage.Document" 0 +2
    DeleteRegValue HKCU "Software\Classes\.docx" ""
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
