# 变更说明

## 2026-12-07 缺陷修复

一次只读代码审查覆盖 `index.html`、`css/style.css`、`js/render.js`、`js/app.js`，确认 6 个缺陷。本轮按影响排序修复，逐项用真实浏览器验证，最后跑全量回归。产品功能没有新增，用户可见的变化是错误行为被纠正。

### 1. 标题字号显示错误（P0）

现象：magazine、minimal、festg 三个版式里，实际渲染 92 到 104px 的标题，界面数字框显示 24 到 27px，滑块量程被压到 24 到 44，用户无法把标题调大。

根因：`js/render.js` 的 `bestFit()` 第一次用下界 `lo` 调用 `makeBlock()`。`reflow()` 没有标记 `raw`，`makeBlock()` 把 `lo` 写进 `BASES.title`，名义字号被污染成 0.26 倍。

修复：`bestFit()` 开头先登记 `BASES[o.role] = o.size`，后续二分搜索不再覆盖。

验证：magazine 由「显示 24 / 实际 92」变为「显示 93 / 实际 92」，minimal 与 festg 同步恢复。三个版式的 `__titleF` 分别为 0.82、0.92、0.88。

### 2. 强调色不生效（P1）

现象：修改强调色后，双色遮罩和节日饰线保持固定橙色，不跟随设置。

根因：`buildPalette()` 把 accent 存成 `hsl(...)` 字符串。`hexA()` 只解析 hex，解析失败后回退到 `[255, 90, 60]`。受影响的位置是 duotone 遮罩两处、`festv` 侧饰线、`festg` 菱形饰线。

修复：`hexToRgb()` 新增 `hslToRgb()`，可解析 `hsl(h, s%, l%)` 字符串。

验证：强调色 `#1e6fff` 与 `#ff5a3c` 的 duotone 像素由几乎相同（`[105,57,6]` 对 `[105,61,8]`）变为明显不同（`[37,76,22]` 对 `[105,61,8]`）。

### 3. 锁定比例时宽度输入漂移（P1）

现象：锁定比例，在宽度框逐字输入 `1920`，高度按每敲一个数字重新计算，结果偏移。

根因：`js/app.js` 的 `bindSizeControls()` 每次 `input` 事件都用已经改过的 `designSize()` 当比例基准。

修复：聚焦时把基准固定为 `lockBase`，整轮输入用同一个基准，失焦后清空。

验证：1080×1440 锁定比例输入 1920，修复前得到 1920×1920，修复后得到 1920×2560。

### 4. 数字输入框里 Ctrl+Z 撤销全局（P2）

现象：在宽度数字框按 Ctrl+Z，版式被撤销回上一步，而不是撤销输入。

根因：`app.js` 的键盘处理只排除 `type=text` 的 INPUT，number 类型不排除。

修复：原生撤销的豁免范围扩展到所有 INPUT 和 SELECT。

验证：`#n-w` 聚焦时按 Ctrl+Z，版式保持 band，不再退回 center。

### 5. 超长无空格字符串溢出画布（P2）

现象：正文含长 URL 或长编号时，文本块横向撑出画布。

根因：`js/render.js` 的 `wrapText()` 不拆分超过可用宽度的单个 token，`fitBlock()` 只按行数缩字，无法收敛。

修复：整块宽于 `maxW` 的 token 按字符切行。

验证：正文块由 `x=-14`、宽 1108（画布宽 1080）收敛到 `x=182`、宽 716，overflow 为 false。

### 6. 损坏存档导致渲染异常（P2）

现象：存档里的 style 数值被写坏时，画面渲染抛异常，字号框显示空白。

根因：`loadState()` 不校验 `saved.style[k]` 的类型。`titleScale:'abc'` 让尺寸算出 NaN，`createLinearGradient` 抛 PAGEERROR。

修复：新增 `STYLE_NUM` 与 `STYLE_STR` 校验表，数值字段用 `clampNum` 收敛到合法区间，字符串和布尔字段按类型接收，其余丢弃。

验证：注入 `titleScale:'abc'` 后，修复前抛 PAGEERROR 且字号框空白，修复后 `titleF=1`、显示 113、无控制台错误。

### 影响范围

`js/render.js` 改动 `bestFit()`、`wrapText()`、`hexToRgb()` 三处，并与新增的 `hslToRgb()` 协同。`js/app.js` 改动 `bindSizeControls()`、键盘处理、`loadState()` 三处。`index.html` 与 `css/style.css` 无改动。

旧存档继续可读。新增校验只丢弃非法值，不改动合法数据。

### 验证

每项修复完成后先跑对应复现脚本确认行为翻转，全部完成后跑 `node .workbuddy/tmp/run-tests.mjs`，13 套回归全部通过。修复前后的证据在 `.workbuddy/tmp/audit-before.txt`、`audit-after.txt`、`audit2-before.txt`、`audit2-after.txt`。

改动尚未提交，尚未推送。
