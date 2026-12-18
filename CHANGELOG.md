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

## 2026-12-10 智能建议与配色一致性

### 智能建议（本地规则）

新增 `js/advisor.js`，纯函数，按底图特征和文案生成三套排版候选。`js/render.js` 的 `analyze()` 增加细节度与网格特征，阈值由样本校准。顶栏「智能建议」打开候选面板，单击预览，点「应用这套」写入版式，Esc 或点面板外关闭。「换一批」切换候选。应用结果进入撤销历史。

建议器只输出样式字段，不改文案、底图、装饰或字块位置。

### tone 自动跟随底图

抽出 `PL.toneForLum(lum)` 作为统一规则：亮度不低于 0.5 用深色文字，否则用亮色文字。换图不再有 0.34 与 0.56 的死区，每次主动换图都按新底图重设 tone。建议器与换图共用同一规则，同一张图不会再得出相反的明暗判断。手动分块色仍优先于 tone。

### 强调色与输入框一致

`buildPalette()` 不再对强调色做二次明度夹取。手动设置的颜色与输入框显示一致，自动取色的路径同样不再偏移。

### 换图与应用建议时重算手动色

新增 `clearBlockColors()`，只删除字块的手动颜色，保留字体、字号和位移。用户主动换图、应用建议时调用，撤销恢复与刷新恢复时不调用，避免丢失已保存的颜色。

### 验证

逐项新增回归并全部通过。全量回归从 13 套递增到 18 套。

## 2026-12-11 颜色控件与元素显隐

### 颜色控件读取当前字块实际颜色

「文字微调 → 颜色」原来在没有手动色时被写死为白色，根因是 `normalizeHex(undefined)` 返回真值让回退分支永不执行。改为：有手动色时显示手动色，没有时显示当前 tone 下该字块的实际字色，包括副标题与正文的半透明灰。渲染层把每块最终颜色写入 `canvas.__blocks`，界面读取合成后的实色。

### 元素显隐控制

右栏新增「元素」清单，列出印章与版式元素，逐项可隐藏或恢复。隐藏只移除渲染，不删除内容。上传装饰的缩略图增加显隐按钮，删除按钮改为始终可见。印章独立成行，隐藏印章不会连带隐藏框线和饰线。文字块的显隐入口已移除，文字统一在文案设置里管理。

### 验证

新增 `colorsync.mjs` 与 `elements.mjs`，全量回归 19 套全部通过。提交 `6763cd1` 并推送到 `origin/main`。

## 2026-12-16 验收分支合并与平移修复

将 `trae/agent-4efa13d8` 分支以 squash 方式合并进 main。该分支修复了「按住空格加左键在画布上无法平移」的问题，并带来 49 用例验收套件、8 张验收截图与验收报告。合并提交 `801e62d` 已推送。

合并后旧测试脚本的三套断言因界面文案与交互变化而失败，均为测试脚本不兼容，非产品回归。已更新断言适配新的建议卡片与元素清单文案，产品代码未改。

修复 `tests/page-suite.js` 中写死 72% 的脆弱断言。`fitScale()` 随浏览器版本和视口变化，点八次放大不再稳定落在 72%。断言改为放大到画布可滚动即停，测试可观察状态而非内部倍率数字。提交 `401b1b6`，已推送。

### 验证

`node tests/run-tests.mjs`：49 用例，593 断言，全部通过。`node .workbuddy/tmp/run-tests.mjs`：19 套全部通过。详见 `acceptance/REPORT.md`。

## 2026-12-17 交付收尾

新增 `README.md`，补齐本文件 2026-12-10 之后的变更记录，新增 `.gitignore` 忽略 `.workbuddy/`，并把已跟踪的项目记忆文件从 Git 索引移除。Git 历史未重写，工作区文件保留。

本次只改文档与 Git 配置，产品代码未改。

## 2026-12-18 自定义字体

右栏新增字体上传，接受 ttf、otf、woff。上传后可用 FontFace 注册到 document.fonts，字块与字体搭配的下拉里即可选择。字体元信息 `id`、`family`、`name` 存进 `style.fonts`，随 localStorage 和 JSON 存档走；字体二进制单独进 IndexedDB 的 `posterlab-fonts` / `faces`，不进存档，避免 5MB 爆仓。

运行时把字体条目注入 `PL.FAMILIES` 和 `PL.FONT_PAIRS`，这两个对象由渲染层直接引用，因此 `js/render.js` 零改动。预览、缩略图和 2x PNG 导出共用同一套已注册字体。刷新后从 IndexedDB 异步恢复并重新注册；二进制丢失时保留元信息、回落 sans-serif、不阻塞启动。删除字体时调用 `document.fonts.delete()` 真正注销。

实现前先用一次性探针在 `file://` 下验证地基，6/6 通过：FontFace 从 ArrayBuffer 加载、`document.fonts` 注册、canvas 字形宽度确实变化、IndexedDB 读写字节一致。因此不需要 npm、CDN、构建或服务端，双击 `index.html` 仍可用。

### 已知边界

字体二进制不进 JSON 备份，换机器导入项目后需重新上传，元信息仍在但字形回落 sans-serif。未做字符子集化，因为会引入第三方库、破坏零依赖，建议用小体积字体。上传字体通常只有单字重，标题 700 走浏览器合成粗体，非真字重。

### 验证

新增本地回归 `fontcustom.mjs` 并纳入统一入口，成为第 20 套，覆盖上传、state/UI/下拉与 document.fonts、字形宽度变化、刷新持久化、删除注销、无 JS 错误。trae 的 `tests/page-suite.js` 中 `baseStyle()` 增加 `fonts:{}` 适配新默认 state。本地 20/20、trae 49/49（593 断言）全绿；`file://` 双击场景端到端目检无 JS 错误。

改动提交为 `adbcd6d`，尚未推送，等用户发话。
