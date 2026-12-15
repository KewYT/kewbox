@echo off
setlocal enableextensions
chcp 65001 >nul
title Kewbox - GitHub sync
cd /d "%~dp0"
if exist "%~dp0kewbox-node\package.json" cd /d "%~dp0kewbox-node"
if not exist "data\.git" (
    echo Not set up yet. Run setup-github-sync.bat first.
    pause
    exit /b 1
)
cd data
echo Syncing Kewbox data with GitHub...
git rm -r --cached --ignore-unmatch -q kewbox.db kewbox.db-wal kewbox.db-shm >nul 2>nul
git add -A
git -c user.name=Kewbox -c user.email=kewbox@localhost commit -m "Kewbox sync" >nul 2>nul
for /f "delims=" %%B in ('git rev-parse --abbrev-ref HEAD') do set "BRANCH=%%B"
if not defined BRANCH set "BRANCH=main"
git pull --rebase --autostash origin %BRANCH%
if errorlevel 1 (
    git rebase --abort >nul 2>nul
    echo.
    echo CONFLICT: data changed both here and on GitHub. Nothing was lost.
    echo Open Kewbox ^> Profile and choose which side to keep, or see SYNC-GITHUB.md.
    pause
    exit /b 1
)
git push -u origin HEAD
if errorlevel 1 (
    echo.
    echo ERROR: could not push to GitHub.
    pause
    exit /b 1
)
echo.
echo Done.
timeout /t 3 >nul
