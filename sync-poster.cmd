@echo off
chcp 65001 >nul
rem PosterLab 补丁同步 · Windows 双击封装
rem 双击后运行 sync-poster.mjs；首次运行会提示输入 PosterLayoutEditor 仓库路径。
setlocal
set "HERE=%~dp0"
set "SCRIPT=%HERE%sync-poster.mjs"

where node >nul 2>nul
if errorlevel 1 goto :nonode

node -e "process.exit(Number(process.versions.node.split('.')[0])>=22?0:1)" >nul 2>nul
if errorlevel 1 goto :oldnode

if not exist "%SCRIPT%" goto :noscript

node "%SCRIPT%" %*
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" goto :failed
exit /b 0

:failed
echo.
echo 同步失败（退出码 %CODE%）。仓库未被改动，或已回滚到原分支。
pause
exit /b %CODE%

:nonode
echo 未找到 Node.js。本工具需要 Node.js 22 或更高版本。
echo 请先安装：https://nodejs.org
pause
exit /b 1

:oldnode
echo 当前 Node.js 版本过低（需要 ≥ 22）：
node -v
pause
exit /b 1

:noscript
echo 缺少 %SCRIPT%，请把 sync-poster.mjs 与 sync-poster.cmd 放在同一目录。
pause
exit /b 1
