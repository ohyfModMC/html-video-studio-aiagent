@echo off
REM ============================================================
REM  html-video-studio  ->  other AI agents (Claude Code / Cursor / generic)
REM  Usage:  double-click, or: install-agents.cmd
REM  Does NOT copy the engine: it only links SKILL.md / USAGE.md into the
REM  places those tools look for instructions. Safe to re-run.
REM ============================================================
setlocal EnableExtensions EnableDelayedExpansion
set "STUDIO=%~dp0"
if "%STUDIO:~-1%"=="\" set "STUDIO=%STUDIO:~0,-1%"
echo Studio: %STUDIO%
echo.

REM ---- 1. Claude Code: user-level skill (read by every project) ----
set "CC=%USERPROFILE%\.claude"
set "CCSKILL=%CC%\skills\html-video-studio"
if not exist "%CC%\" (
  echo [note] %CC% not found yet - creating the skill directory anyway.
  echo        Open Claude Code once before, if you want the app to create its config.
)
if not exist "%CCSKILL%\" mkdir "%CCSKILL%" 2>nul

REM Blocking test, because `mklink` reports failure when the link already exists.
if exist "%CCSKILL%\SKILL.md" (
  for %%I in ("%CCSKILL%\SKILL.md") do set "ATTR=%%~aI"
  set "ISLINK=no"
  echo !ATTR! | findstr /i "l" >nul && set "ISLINK=yes"
  if "!ISLINK!"=="yes" (
    echo linked: %CCSKILL%\SKILL.md  -^>  %STUDIO%\SKILL.md  ^(already in place^)
  ) else (
    echo exists: %CCSKILL%\SKILL.md  ^(a real copy - refreshing with the latest SKILL.md^)
    copy /y "%STUDIO%\SKILL.md" "%CCSKILL%\SKILL.md" >nul 2>&1
    echo copied: %CCSKILL%\SKILL.md
  )
) else (
  mklink "%CCSKILL%\SKILL.md" "%STUDIO%\SKILL.md" >nul 2>&1
  if errorlevel 1 (
    copy /y "%STUDIO%\SKILL.md" "%CCSKILL%\SKILL.md" >nul 2>&1
    if errorlevel 1 (
      echo [fail] could not write %CCSKILL%\SKILL.md
    ) else (
      echo copied: %CCSKILL%\SKILL.md   ^(no symlink rights - re-copy after editing SKILL.md^)
    )
  ) else (
    echo linked: %CCSKILL%\SKILL.md  -^>  %STUDIO%\SKILL.md
  )
)
echo.

REM ---- 2. Generic agents: CLAUDE.md in the studio root -> AGENTS.md ----
if not exist "%STUDIO%\CLAUDE.md" (
  >"%STUDIO%\CLAUDE.md" echo @AGENTS.md
  echo created %STUDIO%\CLAUDE.md  ^(points at AGENTS.md^)
) else (
  echo exists: %STUDIO%\CLAUDE.md
)
echo.

REM ---- 3. Report ----
echo Done. What each tool reads:
echo   Claude Code      %%USERPROFILE%%\.claude\skills\html-video-studio\SKILL.md   ^(auto^)
echo   Claude Code      %STUDIO%\CLAUDE.md ^(auto when working in this folder^)
echo   Cursor           .cursor\rules\html-video-studio.mdc ^(copy from agents\cursor^)
echo   Codex / others   %STUDIO%\AGENTS.md ^(auto when working in this folder^)
echo   Any agent        agents\claude-code\html-video-studio.md ^(paste or point to it^)
echo.
echo In Claude Code: type /skills ^(should list html-video-studio^), then just ask:
echo   "use html-video-studio to render examples/avg-demo/tiny.json"
echo.
echo Smoke test for any agent:
echo   node %STUDIO%\bin\render.mjs check
echo   node %STUDIO%\bin\render.mjs render examples\avg-demo\tiny.json
endlocal
