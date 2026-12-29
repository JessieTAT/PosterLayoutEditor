# PosterLab

A zero-dependency poster layout editor. You provide a background image and copy, and the tool lays out the page. You then adjust the result by hand.

## Run it

Open `index.html` in a modern browser. Double-clicking the file works. No build step, no server, and no npm install.

Chrome is the tested browser. The product code has no runtime dependency.

## What it does

PosterLab offers ten layouts: 居中聚焦, 底部色带, 左侧竖栏, 杂志上下, 大字压图, 留白边框, 节日竖排, 节日贺卡, 素纸竖题 (the default), and 暖色叠字 (warm full-bleed field with a circular photo window and oversized two-tone title).

You can:

- Upload a background image, then move and scale its framing.
- Enter copy in five blocks: 眉标, 标题, 副标题, 正文, and 落款.
- Set font, size, and color for each block. Drag a block to fine-tune its position.
- Align selected blocks, or use the arrow keys for small moves.
- Pick a canvas size, lock the aspect ratio, and zoom or pan the canvas.
- Upload decorative images such as lettering or seals. Drag, scale, and rotate them.
- Hide the seal or the layout decorations without deleting your content.
- Apply a style preset (素纸 / 清冥 / 暮影 / 礼序), or save the current style as your own.
- Choose light or dark text, set an accent color, or sample the accent from the image.
- Ask for three layout suggestions based on the image and the copy.
- Undo and redo changes with `Ctrl+Z` and `Ctrl+Y`.
- Save the project as JSON and restore it later.

## History and snapshot recovery

Undo and redo restore full snapshots, including the background image. Because image decoding is asynchronous, edits made during a restore are still recorded in history. If a restore fails, the current state, image, and history stack are rolled back together so the step being restored is not consumed and retrying undo or redo works. Regression cases `fix-restore-window`, `fix-restore-failure`, `fix-undo-fail-keep`, and `fix-redo-fail-keep` cover this behavior.

## Where data lives

The editor keeps the current project in `localStorage` under `posterlab.state.v1`. Panel state uses `posterlab.ui.v1`. Nothing is uploaded. Use the **项目** menu to back up or restore a project as a JSON file.

Export produces a 2x PNG. Canvas dimensions above 4096 px are rejected because the browser cannot render the doubled image.

## Project structure

```
index.html            editor interface
css/style.css         styles
js/render.js          canvas rendering engine, image analysis, palette
js/app.js             interface logic, state, history, controls
js/advisor.js         pure functions for layout suggestions
tests/                regression suite and acceptance driver
acceptance/           acceptance report, results, and screenshots
CHANGELOG.md          change history
```

`js/render.js` owns rendering. The preview, thumbnails, and export all call the same `PL.render` function, so the preview matches the exported file.

## Tests

Two independent suites cover the product. Both drive a real Chrome instance.

```
node tests/run-tests.mjs
```

This is the tracked suite. It needs Node 22 or newer and a local Chrome or Chromium. It uses only built-in Node modules and the DevTools Protocol. It currently runs 68 cases with 753 assertions. Add `--only <name>` to run one case, or `--list` to see all case names.

```
node .workbuddy/tmp/run-tests.mjs
```

This is a local suite kept outside version control. It needs Node and a local Chrome, and it starts a temporary server on port 8099 if none is running. It currently runs 20 suites.

Run both before committing. See `acceptance/REPORT.md` for the latest acceptance result and `acceptance/*.png` for the supporting screenshots.

## Known boundaries

Source Han Serif CN and Source Han Sans CN (SIL OFL 1.1, licenses in `fonts/OFL.txt` and `fonts/OFL-Sans.txt`) are embedded as subsets in `fonts/`: Serif Regular 400 / SemiBold 600 and Sans Regular 400 / Bold 700 / Heavy 900, covering all 6,763 GB2312 Hanzi plus punctuation and Latin, about 8.1 MB total. Both families are first in their stacks, so "宋黑搭配", "全宋衬线", "现代黑体" and "超粗标题" render consistently on Windows, macOS, and `file://` without installing fonts. Rare characters outside the subsets fall back to the system fonts. Sans SemiBold requests are mapped to Bold (`font-weight: 600 800`) so the 800-weight modern title does not jump to Heavy.

The remaining families (mono, kai) still come from the operating system, or you can upload your own ttf, otf, or woff file. Uploaded font binaries live in IndexedDB, not in the JSON backup, so another machine needs the font uploaded again. Full Chinese font files are large; use a small font file. Uploaded fonts usually carry one weight, so bold is synthesized by the browser.

The editor targets desktop Chrome at widths above 430 px. Narrow screens, touch input, Firefox, and Safari are not verified. Real operating-system drag sessions and the system file picker are not covered by the tests.
