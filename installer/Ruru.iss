; Ruru Chess - Windows installer (Inno Setup 6.5+).
; Built by scripts/make-release.mjs: single installer with Stockfish as an optional wizard task.
;   ISCC /DAppVersion=3.0.0 /DStageDir=release\ruru\Ruru /DOutputDir=release\ruru installer\Ruru.iss
;   -> Ruru-Chess-Setup.exe
; AppId is kept from KnightBase so existing users upgrade in place without losing databases.
; Installs per-user without admin rights (%LOCALAPPDATA%\Programs\Ruru Chess) or system-wide if chosen.
; First-run choices and language are written to preset.json, read by the server
; (src/server/paths.ts -> readPreset). File is UTF-8 with BOM (for Greek strings).

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
; (numeric version for file metadata: "1.1.0" when AppVersion is "1.1.0 BETA")
#ifndef AppNumVersion
  #define AppNumVersion "0.0.0"
#endif
#ifndef StageDir
  #define StageDir "..\release\ruru\Ruru"
#endif
#ifndef OutputDir
  #define OutputDir "..\release\ruru"
#endif

[Setup]
AppId={{7B7FB69F-78B2-433D-B9F8-E473B110255B}
AppName=Ruru Chess
AppVersion={#AppVersion}
AppPublisher=Ruru Chess
#ifdef AppURL
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}
AppUpdatesURL={#AppURL}
#endif
VersionInfoVersion={#AppNumVersion}
VersionInfoProductName=Ruru Chess
VersionInfoDescription=Ruru Chess Setup
DefaultDirName={autopf}\Ruru Chess
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=Ruru-Chess-Setup
SetupIconFile=..\Ruru.ico
UninstallDisplayIcon={app}\Ruru.exe
UninstallDisplayName=Ruru Chess
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ShowLanguageDialog=auto
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "el"; MessagesFile: "compiler:Default.isl,Greek.isl"

[CustomMessages]
en.GroupEngine=Analysis engine, downloaded on first start:
el.GroupEngine=Μηχανή ανάλυσης, λήψη στην πρώτη εκκίνηση:
en.TaskStockfish=Stockfish (~80 MB, GPLv3)
el.TaskStockfish=Stockfish (~80 MB, GPLv3)

[Tasks]
Name: "stockfish"; Description: "{cm:TaskStockfish}"; GroupDescription: "{cm:GroupEngine}"
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; remove previous version's code completely (no leftover files)
Type: filesandordirs; Name: "{app}\src"
Type: filesandordirs; Name: "{app}\dist"
Type: filesandordirs; Name: "{app}\public"
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\vendor"
Type: filesandordirs; Name: "{app}\electron"
Type: filesandordirs; Name: "{app}\resources"
Type: filesandordirs; Name: "{app}\locales"
Type: files; Name: "{app}\preset.json"
Type: filesandordirs; Name: "{app}\reference"
; same app under its former name: remove its exe and shortcuts (keep user databases)
Type: files; Name: "{app}\KnightBase.exe"
Type: files; Name: "{autoprograms}\KnightBase.lnk"
Type: files; Name: "{autodesktop}\KnightBase.lnk"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Ruru Chess"; Filename: "{app}\Ruru.exe"; AppUserModelID: "com.ruruchess.ruru"
Name: "{autodesktop}\Ruru Chess"; Filename: "{app}\Ruru.exe"; AppUserModelID: "com.ruruchess.ruru"; Tasks: desktopicon

[Run]
; without skipifsilent: one-click update runs the installer silently (/SILENT) and relaunches the app afterwards;
; silent install on close passes /NORELAUNCH so Ruru stays closed after updating
Filename: "{app}\Ruru.exe"; Description: "{cm:LaunchProgram,Ruru Chess}"; Flags: nowait postinstall; Check: ShouldLaunchAfterInstall(False)
Filename: "{app}\node\node.exe"; Parameters: """{app}\src\server\main.ts"" --open"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,Ruru Chess}"; Flags: nowait postinstall runminimized; Check: ShouldLaunchAfterInstall(True)

[UninstallDelete]
; databases and settings (Documents\Ruru or Documents\KnightBase) are preserved
Type: files; Name: "{app}\preset.json"

[Code]
var
  Blocked: Boolean;

// Smart App Control (Windows 11) starts only programs that are signed or already well known to Microsoft, and Ruru.exe
// has no signature yet. node.exe has one, so where Windows does not let Ruru.exe start, the shortcuts open the same app
// through it, in a window of Edge.
function WindowsBlocksRuru: Boolean;
var
  State: Cardinal;
  ResultCode: Integer;
begin
  Result := False;
  if RegQueryDWordValue(HKLM, 'SYSTEM\CurrentControlSet\Control\CI\Policy', 'VerifiedAndReputablePolicyState', State) then
    if State = 1 then
      Result := not Exec(ExpandConstant('{app}\Ruru.exe'), '--can-start', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure OpenThroughNode(Link: String);
begin
  if FileExists(Link) then
    CreateShellLink(Link, 'Ruru Chess', ExpandConstant('{app}\node\node.exe'), ExpandConstant('"{app}\src\server\main.ts" --open'),
      ExpandConstant('{app}'), ExpandConstant('{app}\Ruru.ico'), 0, SW_SHOWMINNOACTIVE);
end;

// The app's own update window (electron/updater-splash.ps1) passes /NORELAUNCH too, since it opens Ruru.exe itself. It
// keeps its settings in this file while it is open.
function UpdateWindowIsOpen: Boolean;
var
  Found: TFindRec;
begin
  Result := FindFirst(AddBackslash(GetEnv('TEMP')) + 'ruru-updater-*.json', Found);
  if Result then
    FindClose(Found);
end;

function ShouldLaunchAfterInstall(ThroughNode: Boolean): Boolean;
var
  I: Integer;
begin
  Result := ThroughNode = Blocked;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/NORELAUNCH') = 0 then
    begin
      Result := ThroughNode and Blocked and UpdateWindowIsOpen;
      Exit;
    end;
end;

// First-run choices for the server: language and engine
procedure WritePreset;
var
  Json: String;
begin
  Json := '"language": "' + ActiveLanguage + '"';
  if WizardIsTaskSelected('stockfish') then
    Json := Json + ', "engine": "stockfish"';
  SaveStringToFile(ExpandConstant('{app}\preset.json'), '{' + Json + '}' + #13#10, False);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    WritePreset;
    Blocked := WindowsBlocksRuru;
    if Blocked then
    begin
      OpenThroughNode(ExpandConstant('{autoprograms}\Ruru Chess.lnk'));
      OpenThroughNode(ExpandConstant('{autodesktop}\Ruru Chess.lnk'));
    end;
  end;
end;

// The app may still be running (Ruru.exe / legacy RuruChess.exe / electron.exe / node.exe in its folder): stop before uninstall
function InitializeUninstall: Boolean;
var
  ResultCode: Integer;
begin
  Exec('powershell.exe', '-NoProfile -NonInteractive -Command "Get-Process Ruru,RuruChess,electron,node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq ''' +
    ExpandConstant('{app}\Ruru.exe') + ''' -or $_.Path -eq ''' +
    ExpandConstant('{app}\electron\runtime\RuruChess.exe') + ''' -or $_.Path -eq ''' +
    ExpandConstant('{app}\electron\runtime\electron.exe') + ''' -or $_.Path -eq ''' +
    ExpandConstant('{app}\node\node.exe') + ''' } | Stop-Process -Force"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := True;
end;

// Afterwards: remove app profiles (%LOCALAPPDATA%\Ruru\electron and any legacy browser profile),
// unless still used by another copy (e.g. portable)
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ResultCode: Integer;
begin
  if CurUninstallStep = usPostUninstall then
    Exec('powershell.exe', '-NoProfile -NonInteractive -Command "foreach ($n in ''Ruru'',''KnightBase'') { $d = Join-Path $env:LOCALAPPDATA $n; ' +
      '$b = Join-Path $d ''browser''; if ((Test-Path -LiteralPath $b) -and -not (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq ''msedge.exe'' -and $_.CommandLine -like (''*'' + $b + ''*'') })) { Remove-Item -LiteralPath $b -Recurse -Force -ErrorAction SilentlyContinue }; ' +
      '$e = Join-Path $d ''electron''; if ((Test-Path -LiteralPath $e) -and -not (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq ''Ruru.exe'' -or (($_.Name -eq ''RuruChess.exe'' -or $_.Name -eq ''electron.exe'') -and $_.CommandLine -like ''*electron*main.cjs*'') })) { Remove-Item -LiteralPath $e -Recurse -Force -ErrorAction SilentlyContinue }; ' +
      'if ((Test-Path -LiteralPath $d) -and -not (Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $d -Force -ErrorAction SilentlyContinue } }"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;
