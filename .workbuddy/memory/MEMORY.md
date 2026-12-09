# PosterLayoutEditor 项目长期备忘

## 用户明确的工作方式（必须遵守）
- **不要自动 `git push`**：只有用户明说「推送」时才推送到 GitHub。平时改完代码，最多本地 `git commit` 都不必，等用户确认。
- **推送前必须先跑测试**：每次改完代码、commit/推送之前，先跑 `node .workbuddy/tmp/run-tests.mjs`（统一回归入口，含 pad/numcolor/pixcolor/size/zoom/ov/align/undo/fest/fold/multi/bg/bgpan 全套；全绿才允许 commit+push）。
- 用户 GitHub：JessieTAT，仓库 https://github.com/JessieTAT/PosterLayoutEditor （main）
- 本机推送需代理：`git config http.proxy http://127.0.0.1:7897`（系统 env 里的 52998 不可用，直连超时）

## 项目定位
零依赖纯静态海报排版工具：`index.html` + `css/style.css` + `js/render.js`（Canvas 渲染引擎）+ `js/app.js`（界面）。
classic script，双击 html 可跑；预览与导出共用渲染逻辑，导出 2× PNG。
