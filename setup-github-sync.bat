@echo off
setlocal enableextensions
chcp 65001 >nul
title Kewbox - GitHub sync setup

cd /d "%~dp0"
if exist "%~dp0kewbox-node\package.json" cd /d "%~dp0kewbox-node"

where git >nul 2>nul
if errorlevel 1 (
    echo.
    echo ERROR: Git was not found.
    echo Install "Git for Windows" from https://git-scm.com/download/win
    echo ^(keep the default options^), then run this file again.
    echo.
    pause
    exit /b 1
)

if not exist "data" mkdir "data"

echo.
echo ==========================================
echo    KEWBOX - GITHUB SYNC SETUP
echo ==========================================
echo.
echo 1. On github.com create a NEW *PRIVATE* repository (for example "kewbox-data").
echo    Do NOT add README / .gitignore / license - it must be empty.
echo 2. Paste its address below, for example:
echo    https://github.com/YOUR-NAME/kewbox-data.git
echo.
set "REPO="
set /p "REPO=Repository URL: "
if "%REPO%"=="" (
    echo No address entered. Nothing was changed.
    pause
    exit /b 1
)

cd data
if not exist ".git" git init -b main
git remote remove origin >nul 2>nul
git remote add origin "%REPO%"
findstr /x /c:"*.tmp" ".gitignore" >nul 2>nul || >> ".gitignore" echo *.tmp
findstr /x /c:"kewbox.db*" ".gitignore" >nul 2>nul || >> ".gitignore" echo kewbox.db*
findstr /x /c:"_backup-*/" ".gitignore" >nul 2>nul || >> ".gitignore" echo _backup-*/
findstr /x /c:"_autobackup-*/" ".gitignore" >nul 2>nul || >> ".gitignore" echo _autobackup-*/
git rm -r --cached --ignore-unmatch -q kewbox.db kewbox.db-wal kewbox.db-shm >nul 2>nul

set "HAS="
set "BRANCH=main"
for /f "delims=" %%A in ('git ls-remote --heads origin data 2^>nul') do set "BRANCH=data"
if /i not "%BRANCH%"=="main" set "HAS=1"
for /f "delims=" %%A in ('git ls-remote --heads origin main 2^>nul') do set "HAS=1"

if defined HAS goto :existing

echo.
echo The repository is empty - uploading your current data...
git add -A
git -c user.name=Kewbox -c user.email=kewbox@localhost commit -m "Kewbox initial" >nul 2>nul
git push -u origin main
if errorlevel 1 goto :failed
echo.
echo DONE. Your data is on GitHub now.
echo Open Kewbox ^> Profile ^> "Sync now" (or use sync-github.bat).
pause
exit /b 0

:existing
echo.
echo This repository ALREADY contains Kewbox data ^(from another computer^).
echo Download it and REPLACE the data in the local "data" folder?
echo   Y = replace local data with the data from GitHub
echo   N = cancel ^(nothing changes^)
choice /c YN /n /m "Your choice [Y/N]: "
if errorlevel 2 (
    echo Cancelled.
    pause
    exit /b 1
)
git fetch origin %BRANCH%
if errorlevel 1 goto :failed
git checkout -f -B %BRANCH% origin/%BRANCH%
git branch --set-upstream-to=origin/%BRANCH% %BRANCH% >nul 2>nul
echo.
echo DONE. Data downloaded from GitHub. Restart Kewbox.
pause
exit /b 0

:failed
echo.
echo ERROR: git could not talk to GitHub.
echo - check the repository address and that you have access to it;
echo - a Windows / browser sign-in window may have appeared - complete it and run this file again.
echo.
pause
exit /b 1
