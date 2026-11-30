@echo off
setlocal
pushd "%~dp0.." || exit /b 1

if /i "%~1"=="--package-only" goto package
call pnpm tauri build --no-bundle
if errorlevel 1 goto failed

:package
set "APP=%CD%\target\release\termhub.exe"
set "OUT=%CD%\target\installer-updated"
set "SETUP=%OUT%\TermHub_0.1.0_x64-setup.exe"
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if not exist "%APP%" (
    echo Application build missing: "%APP%"
    goto failed
)
if not exist "%CSC%" (
    echo C# compiler missing: "%CSC%"
    goto failed
)
if not exist "%OUT%\." mkdir "%OUT%"
if errorlevel 1 goto failed

"%CSC%" /nologo /target:winexe /platform:x64 /optimize+ "/out:%SETUP%" "/resource:%APP%,TermHub.exe" "/win32icon:%CD%\src-tauri\icons\icon.ico" /reference:System.Windows.Forms.dll /reference:Microsoft.CSharp.dll "%~dp0Setup.cs"
if errorlevel 1 goto failed

echo Installer created: "%SETUP%"
popd
exit /b 0

:failed
echo Installer build failed. See the error above.
popd
exit /b 1
