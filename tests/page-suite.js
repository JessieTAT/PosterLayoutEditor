/* =====================================================================
 * PosterLab · 浏览器内回归用例集
 * 由 tests/run-tests.mjs 通过 CDP 注入（Page.addScriptToEvaluateOnNewDocument）
 * - 只通过公开接口观察产品：DOM、window.PosterLab、localStorage、canvas 像素
 * - 不修改 js/ 下任何文件，不改变产品行为（唯一例外是测量用的 toBlob 钩子，
 *   它只记录导出画布引用，再原样调用原生方法）
 * ===================================================================== */
(function () {
  'use strict';

  var KEY = 'posterlab.state.v1';
  var ORDER = ['center', 'band', 'panel', 'magazine', 'bigtype', 'minimal', 'festv', 'festg', 'paper', 'warmtype'];
  var DESIGN = { w: 1080, h: 1440 };

  /* ---------------- 基础工具 ---------------- */
  function $(s) { return document.querySelector(s); }
  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }
  function PL() { return window.PosterLab; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function frames(n) {
    n = n || 2;
    return new Promise(function (res) {
      var i = 0;
      function step() { if (++i >= n) return res(); requestAnimationFrame(step); }
      requestAnimationFrame(step);
    });
  }

  async function waitFor(fn, ms) {
    var t0 = Date.now();
    while (Date.now() - t0 < (ms || 4000)) {
      try { if (fn()) return true; } catch (e) {}
      await sleep(50);
    }
    return false;
  }

  function fire(el, type) {
    el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  function tplOn() {
    var el = $('#tplGrid .tpl.on');
    return el ? el.dataset.id : null;
  }

  /* 键排序后的 JSON：比较存档时不受字段顺序影响 */
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
      var o = {};
      Object.keys(v).sort().forEach(function (k) { o[k] = sortKeys(v[k]); });
      return o;
    }
    return v;
  }
  function canon(v) { return JSON.stringify(sortKeys(v)); }

  function firstDiff(a, b, path) {
    path = path || '';
    if (canon(a) === canon(b)) return '';
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      var keys = Object.keys(Object.assign({}, a, b));
      for (var i = 0; i < keys.length; i++) {
        var d = firstDiff(a[keys[i]], b[keys[i]], path ? path + '.' + keys[i] : keys[i]);
        if (d) return d;
      }
    }
    return (path || '(root)') + ': 实际=' + JSON.stringify(a) + ' 期望=' + JSON.stringify(b);
  }

  /* ---------------- 断言收集 ---------------- */
  var T = null;
  function ok(cond, name, detail) {
    T.push({ name: name, ok: !!cond, detail: detail == null ? '' : String(detail) });
  }
  function eq(name, actual, expected, detail) {
    ok(canon(actual) === canon(expected), name,
      canon(actual) === canon(expected) ? (detail || '') : firstDiff(actual, expected));
  }

  /* ---------------- 像素工具 ---------------- */
  function meanRgb(canvas) {
    var d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    var r = 0, g = 0, b = 0, n = 0;
    for (var i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    return [r / n, g / n, b / n];
  }

  function lumaSd(canvas) {
    var d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    var s = 0, s2 = 0, n = 0;
    for (var i = 0; i < d.length; i += 4 * 3) {
      var L = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      s += L; s2 += L * L; n++;
    }
    var m = s / n;
    return Math.sqrt(Math.max(0, s2 / n - m * m));
  }

  function blockAvg(canvas, x, y, w, h) {
    var d = canvas.getContext('2d').getImageData(x, y, w, h).data;
    var r = 0, g = 0, b = 0, n = 0;
    for (var i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    return [r / n, g / n, b / n];
  }

  function maxDiff(a, b) {
    return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  }

  /* 画布指纹：网格亮度量化到 16 级，用来判断「同一状态是否画出同一画面」 */
  function gridHash(canvas) {
    var g = canvas.getContext('2d');
    var cols = 12, rows = 16, out = [];
    var cw = canvas.width / cols, ch = canvas.height / rows;
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var d = g.getImageData(Math.floor(x * cw), Math.floor(y * ch), Math.max(1, Math.floor(cw)), Math.max(1, Math.floor(ch))).data;
        var s = 0, n = 0;
        for (var i = 0; i < d.length; i += 4 * 5) {
          s += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255; n++;
        }
        out.push(Math.round((s / n) * 15));
      }
    }
    return out.join('');
  }

  /* 单边沿的 15%–85% 过渡宽度（设备像素）。
     自动识别上升沿（黑→白）与下降沿（白→黑），并检查过渡是否被测量区间裁掉。 */
  function edgeTransition(canvas, x0f, x1f) {
    var g = canvas.getContext('2d');
    var y = Math.round(canvas.height / 2);
    var row = g.getImageData(0, y, canvas.width, 1).data;
    var x0 = Math.max(1, Math.round(x0f * canvas.width));
    var x1 = Math.min(canvas.width - 1, Math.round(x1f * canvas.width));
    var L = [];
    for (var x = x0; x <= x1; x++) {
      L[x] = (0.2126 * row[x * 4] + 0.7152 * row[x * 4 + 1] + 0.0722 * row[x * 4 + 2]) / 255;
    }
    var lo = 1, hi = 0, bi = x0 + 1, grad = 0, rising = true;
    for (var x = x0; x <= x1; x++) { if (L[x] < lo) lo = L[x]; if (L[x] > hi) hi = L[x]; }
    if (hi - lo < 0.08) return null;
    for (var x = x0 + 1; x <= x1; x++) {
      var d = L[x] - L[x - 1];
      if (Math.abs(d) > grad) { grad = Math.abs(d); bi = x; rising = d > 0; }
    }
    if (grad < 0.0015) return null;
    var range = hi - lo;
    var tLo = lo + range * 0.15, tHi = lo + range * 0.85;
    var a = bi, b = bi;
    if (rising) {
      while (a > x0 && L[a] > tLo) a--;
      while (b < x1 && L[b] < tHi) b++;
    } else {
      while (a > x0 && L[a] < tHi) a--;
      while (b < x1 && L[b] > tLo) b++;
    }
    return {
      dev: b - a, edgeAt: bi, lo: lo, hi: hi, rising: rising,
      /* 过渡贴着测量区间边界 = 边沿被裁，数值不可信 */
      clipped: a <= x0 + 1 || b >= x1 - 1
    };
  }

  function loadImage(url) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error('底图解码失败')); };
      im.src = url;
    });
  }

  /* ---------------- 测试素材 ---------------- */
  var _uiFix = null, _edgeFix = null;

  /* 界面/导出用的 3:4 彩图（渐变 + 色块，体积小、解码快） */
  function uiFixture() {
    if (_uiFix) return _uiFix;
    var c = document.createElement('canvas');
    c.width = 540; c.height = 720;
    var g = c.getContext('2d');
    var gr = g.createLinearGradient(0, 0, 540, 720);
    gr.addColorStop(0, '#1b2a4a');
    gr.addColorStop(0.55, '#7d5a3c');
    gr.addColorStop(1, '#e8d9bf');
    g.fillStyle = gr; g.fillRect(0, 0, 540, 720);
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(60, 90, 300, 120);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(180, 420, 300, 200);
    _uiFix = c.toDataURL('image/png');
    return _uiFix;
  }

  /* 虚化测量用的硬边图：左侧黑块（验 backdrop，需完整落在露边区域）+ 右侧大块黑区（验全屏虚化） */
  function edgeFixture() {
    if (_edgeFix) return _edgeFix;
    var c = document.createElement('canvas');
    c.width = 540; c.height = 720;
    var g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 540, 720);
    g.fillStyle = '#000000'; g.fillRect(0, 0, 120, 720);
    g.fillStyle = '#000000'; g.fillRect(400, 0, 140, 720);
    _edgeFix = c.toDataURL('image/png');
    return _edgeFix;
  }

  /* ---------------- 状态构造 ---------------- */
  function baseContent() {
    return {
      kicker: '2026 春季新品发布',
      title: '把春天\n穿在身上',
      sub: '新季限定系列 · 轻盈面料',
      body: '以自然为线索，用更轻的质地承载更自由的廓形。3 月 21 日起，全国门店同步开启预售。',
      footer: 'SPRING / SUMMER 2026'
    };
  }

  function baseStyle(over) {
    return Object.assign({
      font: 'editorial', titleScale: 1, lineHeight: 1.4, letterSpacing: 0,
      mask: 'bottom', maskStrength: 0.62, grain: false, tone: 'light', accent: '',
      padding: 1, decorOff: false, sealOff: false, blocks: {}, pos: {}, fonts: {},
      customPresets: []
    }, over || {});
  }

  function baseState(over, styleOver) {
    return Object.assign({
      ratio: '3:4',
      size: { w: DESIGN.w, h: DESIGN.h },
      lockRatio: true,
      layout: 'center',
      content: baseContent(),
      style: baseStyle(styleOver),
      imgData: '',
      overlays: [],
      bg: { scale: 1, dx: 0, dy: 0 }
    }, over || {});
  }

  var ROUNDTRIP = (function () {
    var s = baseState({
      ratio: '16:9', size: { w: 1600, h: 900 }, layout: 'festg',
      content: {
        kicker: '存档往返', title: '春夏之间\n留白与呼吸', sub: '往返用例副标题',
        body: '这段正文用于验证 posterlab.state.v1 的读写往返是否原样。', footer: 'ROUNDTRIP / 2026'
      },
      bg: { scale: 1.4, dx: 0.1, dy: -0.05 },
      imgData: uiFixture()
    });
    s.style = baseStyle({
      font: 'classic', titleScale: 1.2, lineHeight: 1.7, letterSpacing: 3,
      mask: 'duotone', maskStrength: 0.4, grain: false, tone: 'dark', accent: '#1e6fff',
      padding: 1.3, decorOff: true, sealOff: true,
      blocks: { title: { font: 'serif', scale: 1.2, color: '#ffcc00' } },
      pos: { festg: { title: { dx: 0.03, dy: -0.02 } } },
      customPresets: [{
        id: 'user-roundtrip', name: '往返风格', font: 'classic', tone: 'dark',
        accent: '#9a5b3e', mask: 'none', maskStrength: 0.62, grain: true,
        padding: 1.18, titleScale: 0.94, letterSpacing: 3, lineHeight: 1.5,
        decorOff: false, sealOff: false
      }]
    });
    return s;
  })();

  var DIRTY = {
    ratio: '777', size: { w: 0, h: 'x' }, layout: 'nope', lockRatio: 'yes',
    content: { title: 123, sub: '保留的副标题' },
    style: {
      titleScale: 'abc', lineHeight: 999, letterSpacing: -5, maskStrength: 'x', padding: 100,
      font: 42, mask: {}, tone: 'purple', grain: 'yes', decorOff: 'no', blocks: 'oops', pos: [1, 2]
    },
    bg: { scale: 'a', dx: 999, dy: null },
    overlays: [{ src: 'x' }],
    imgData: 'data:image/png;base64,AAA'
  };

  var STATE_FNS = {
    'layouts': function () { return baseState({ imgData: uiFixture() }); },
    'title-px': function () { return baseState({ imgData: uiFixture() }); },
    'wrap-long-token': function () {
      return baseState({
        imgData: uiFixture(),
        content: { kicker: '', title: '', sub: '', body: 'W'.repeat(180), footer: '' }
      });
    },
    'color-parse': function () {
      return baseState({
        content: { kicker: '', title: '', sub: '', body: '', footer: '' },
        style: baseStyle({ mask: 'duotone' })
      });
    },
    'state-roundtrip': function () { return ROUNDTRIP; },
    'state-dirty': function () { return DIRTY; },
    'state-legacy': function () { return { ratio: '9:16' }; },
    'state-corrupt': function () { return '{这不是合法 JSON'; },
    'style-preset': function () { return null; },
    'paper-layout': function () { return null; },
    'warmtype-layout': function () { return null; },
    'undo-redo': function () { return baseState({ imgData: uiFixture() }); },
    'undo-boot-noimg': function () { return baseState({ imgData: '' }); },
    'race-layout': function () { return baseState({ imgData: uiFixture() }); },
    'race-text': function () { return baseState({ imgData: uiFixture() }); },
    'size-guard': function () { return baseState({ imgData: uiFixture() }); },
    'export-png': function () { return baseState({ layout: 'band', imgData: uiFixture() }); },
    'blur': function () {
      return baseState({
        imgData: edgeFixture(),
        content: { kicker: '', title: '', sub: '', body: '', footer: '' },
        style: baseStyle({ mask: 'blur' })
      });
    },
    'drag-drop': function () { return baseState({ imgData: uiFixture() }); },
    'shortcuts': function () { return baseState({ imgData: uiFixture() }); },
    'export-guard': function () { return baseState({ imgData: uiFixture() }); },
    'quota': function () { return baseState({ imgData: uiFixture() }); },
    'json-roundtrip': function () {
      return baseState({
        layout: 'panel',
        content: {
          kicker: 'JSON 往返', title: '导入前标题', sub: '副标题 A',
          body: '这段正文用于校验项目备份的导入往返。', footer: 'FOOT-A'
        },
        style: baseStyle({
          font: 'classic', tone: 'dark', accent: '#1e6fff', titleScale: 1.1
        }),
        bg: { scale: 1.25, dx: 0.04, dy: -0.03 },
        imgData: uiFixture(),
        overlays: [{ id: 'ov-rt', src: uiFixture(), iw: 540, ih: 720,
                     cx: 0.72, cy: 0.28, size: 0.22, rot: 12 }]
      });
    },
    'corrupt-save': function () { return '{坏掉的存档 #12'; },
    'corrupt-img': function () {
      return baseState({ imgData: 'data:image/png;base64,AAAA' });
    },
    'shuffle': function () { return baseState({ imgData: uiFixture() }); },
    'shuffle-tone': function () { return baseState({ imgData: uiFixture() }); },
    'advice': function () { return baseState({ imgData: uiFixture() }); },
    'advice-noimg': function () {
      return baseState({
        imgData: '',
        content: { kicker: '', title: '春夏秋冬', sub: '', body: '正文内容'.repeat(20), footer: '' },
        overlays: [{ id: 'ov-adv', src: uiFixture(), iw: 540, ih: 720,
                     cx: 0.8, cy: 0.2, size: 0.16, rot: 0 }]
      });
    },
    'reset-scope': function () {
      return baseState({
        ratio: '16:9', size: { w: 1600, h: 900 }, layout: 'festg',
        content: {
          kicker: '复位用例', title: '复位前标题', sub: '复位前副标题',
          body: '复位只恢复画幅、版式与默认风格，文案与底图要保留。', footer: 'RESET'
        },
        imgData: uiFixture(),
        overlays: [{ id: 'ov-reset', src: uiFixture(), iw: 540, ih: 720,
                     cx: 0.7, cy: 0.25, size: 0.18, rot: 0 }]
      }, {
        font: 'classic', mask: 'duotone', tone: 'dark', accent: '#1e6fff',
        blocks: { title: { font: 'serif', color: '#ffcc00' } },
        pos: { festg: { title: { dx: 0.03, dy: -0.02 } } }
      });
    },
    'double-click': function () {
      return baseState({
        imgData: uiFixture(),
        overlays: [{ id: 'ov-dc', src: uiFixture(), iw: 540, ih: 720,
                     cx: 0.2, cy: 0.22, size: 0.12, rot: 12 }]
      });
    },
    'copy-count': function () { return baseState({ imgData: uiFixture() }); },
    'demo-content': function () { return null; },
    'terms': function () { return baseState({ imgData: uiFixture() }); },
    'seal-row': function () { return baseState({ imgData: uiFixture() }); },
    'pan-space': function () { return baseState({ imgData: uiFixture() }); },
    'a11y-sections': function () { return baseState({ imgData: uiFixture() }); },
    'a11y-names': function () { return baseState({ imgData: uiFixture() }); },
    'a11y-toast': function () { return baseState({ imgData: uiFixture() }); },
    'a11y-pressed': function () {
      return baseState({
        ratio: '16:9', size: { w: 1600, h: 900 }, layout: 'festg',
        imgData: uiFixture(),
        overlays: [{ id: 'ov-a11y', src: uiFixture(), iw: 540, ih: 720,
                     cx: 0.72, cy: 0.26, size: 0.18, rot: 0 }]
      });
    },
    'a11y-focus': function () { return baseState({ imgData: uiFixture() }); },
    'a11y-pos': function () { return baseState({ imgData: uiFixture() }); },
    'p2-copy': function () { return baseState({ imgData: uiFixture() }); },
    'p2-mask': function () { return baseState({ imgData: uiFixture() }); },
    'p2-files': function () {
      return baseState({
        imgData: uiFixture(),
        overlays: [{ id: 'ov-p2', src: uiFixture(), iw: 540, ih: 720,
                     cx: 0.7, cy: 0.3, size: 0.16, rot: 0 }]
      });
    },
    'p2-multi': function () {
      return baseState({
        imgData: uiFixture(),
        overlays: [{ id: 'ov-p2m', src: uiFixture(), iw: 540, ih: 720,
                     cx: 0.7, cy: 0.3, size: 0.16, rot: 0 }]
      });
    },
    'p2-zoom': function () { return baseState({ imgData: uiFixture() }); },
    'p2-contrast': function () { return baseState({ imgData: uiFixture() }); },
    'p2-grid': function () { return baseState({ imgData: uiFixture() }); },
    'p2-noimg': function () { return baseState({ imgData: '' }); },
    'p2-remove': function () { return baseState({ imgData: uiFixture() }); },
    'p2-tscale': function () {
      return baseState({ imgData: uiFixture() }, { titleScale: 1.5 });
    },
    'fix-align-row': function () { return baseState({ imgData: uiFixture() }); },
    'fix-align-state': function () { return baseState({ imgData: uiFixture() }); },
    'fix-align-margin': function () { return baseState({ imgData: uiFixture() }); },
    'fix-undo-pos': function () { return baseState({ imgData: uiFixture() }); },
    'fix-size-label': function () { return baseState({ imgData: uiFixture() }); },
    'fix-img-store': function () { return baseState({ imgData: uiFixture() }); },
    'fix-font-fail': function () { return baseState({ imgData: uiFixture() }); },
    'fix-advice-font': function () {
      /* 带一个自定义字体元信息：上传后的真实字体走 IndexedDB，这里只验证建议不覆盖字体选择 */
      return baseState({ imgData: uiFixture() }, {
        font: 'PLFont_Test01',
        fonts: { PLFont_Test01: { id: 'PLFont_Test01', family: 'PLFont_Test01', name: '自定义测试字体' } }
      });
    },
    'fix-sanitize': function () {
      var s = baseState({ size: { w: 1e100, h: 1440 }, imgData: '' });
      s.style.blocks = { title: null, sub: { scale: 999, color: 'oops', font: 42 } };
      s.style.pos = { center: { title: { dx: 1e100, dy: 'x' } } };
      s.overlays = [{ id: 'ov-dirty', src: uiFixture(), iw: 540, ih: 720,
                      cx: 'oops', cy: -99, size: 999, rot: 'bad' }];
      return s;
    },
    'fix-export-recover': function () { return baseState({ imgData: uiFixture() }); },
    'fix-img-race': function () { return baseState({ imgData: uiFixture() }); },
    'fix-str-domain': function () {
      var s = baseState({
        content: { title: '值域校验' },
        style: baseStyle({ font: 'not-a-font', mask: 'evil', tone: 'purple', accent: 'not-a-color' })
      });
      s.style.blocks = { sub: { color: 'oops', scale: 1.2 } };
      s.style.pos = JSON.parse('{"__proto__":{"title":{"dx":99}},"constructor":{"title":{"dx":99}}}');
      s.ratio = 'constructor';
      s.layout = 'constructor';
      return s;
    },
    'fix-reset-tone': function () { return null; },
    'fix-render-edge': function () { return baseState({ imgData: '' }); },
    'fix-demo-hue': function () { return baseState({ imgData: '' }); },
    'fix-restore-window': function () { return baseState({ imgData: uiFixture() }); },
    'fix-restore-failure': function () { return baseState({ imgData: uiFixture() }); },
    'fix-undo-fail-keep': function () { return baseState({ imgData: uiFixture() }); },
    'fix-redo-fail-keep': function () { return baseState({ imgData: uiFixture() }); }
  };

  /* ---------------- 用例：8 种版式 ---------------- */
  async function runLayouts() {
    await document.fonts.ready;
    for (var i = 0; i < ORDER.length; i++) {
      var id = ORDER[i];
      var btn = document.querySelector('.tpl[data-id="' + id + '"]');
      if (!btn) { ok(false, id + ' · 版式按钮存在'); continue; }
      btn.click();
      await frames(4);
      var cv = $('#poster');
      var bs = cv.__blocks || [];
      var roles = bs.map(function (b) { return b.role; });
      var title = bs.filter(function (b) { return b.role === 'title'; })[0];
      var outside = bs.filter(function (b) {
        return b.x < -2 || b.y < -2 || b.x + b.w > DESIGN.w + 2 || b.y + b.h > DESIGN.h + 2;
      });
      ok(tplOn() === id, id + ' · 版式切换生效', 'on=' + tplOn());
      ok(roles.indexOf('title') >= 0 && !!title, id + ' · 标题块已渲染', 'roles=' + roles.join(','));
      ok(!!title && title.size > 10 && isFinite(title.size), id + ' · 标题字号有效',
        title ? title.size.toFixed(1) + 'px' : 'none');
      ok(outside.length === 0, id + ' · 文字块不越出画布',
        outside.length
          ? outside.map(function (b) { return b.role + ' x=' + b.x.toFixed(0) + ' w=' + b.w.toFixed(0); }).join(' | ')
          : bs.length + ' 块全部落在 1080×1440 内');
      ok(cv.__titleF > 0.3 && isFinite(cv.__titleF), id + ' · __titleF 有效',
        (+cv.__titleF).toFixed(3));
      ok(lumaSd(cv) > 0.01, id + ' · 画面非空', 'sd=' + lumaSd(cv).toFixed(3));
    }

    var thumbs = $$('#tplGrid .tpl canvas');
    ok(thumbs.length === 10, '10 个版式缩略图 canvas', thumbs.length);
    var blank = thumbs.filter(function (c) {
      if (!c.width || !c.height) return true;
      var m = meanRgb(c);
      return !(m[0] + m[1] + m[2] > 6);
    });
    ok(blank.length === 0, '缩略图非空', blank.length + ' 张空白');
  }

  /* ---------------- 用例：bestFit 标题 px ---------------- */
  async function runTitlePx() {
    await document.fonts.ready;
    var ids = ['magazine', 'minimal', 'festg'];
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      document.querySelector('.tpl[data-id="' + id + '"]').click();
      await frames(4);
      var cv = $('#poster');
      var title = (cv.__blocks || []).filter(function (b) { return b.role === 'title'; })[0];
      var nom = parseFloat($('#n-title').value);
      var act = title ? title.size : NaN;
      ok(isFinite(nom) && nom > 0, id + ' · 标题字号框有数值', String($('#n-title').value));
      ok(isFinite(act) && Math.abs(nom - act) <= Math.max(3, act * 0.06),
        id + ' · 显示 px 与实渲染一致', '显示=' + nom + ' 实际=' + (title ? act.toFixed(1) : 'NaN'));
      ok(cv.__titleF >= 0.6, id + ' · 标题倍率未被下界污染', (+cv.__titleF).toFixed(3));
      ok(isFinite(act) && act >= 45, id + ' · 标题没有被压成小字', act.toFixed(1) + 'px');
      var hint = $('#o-title').textContent || '';
      ok(hint === '' || /实际\s*\d+px/.test(hint), id + ' · 实际值提示格式合法', hint || '(空)');
    }
  }

  /* ---------------- 用例：wrapText 长 token ---------------- */
  async function runWrapLongToken() {
    await document.fonts.ready;
    await frames(3);
    var cv = $('#poster');
    var body = (cv.__blocks || []).filter(function (b) { return b.role === 'body'; })[0];
    ok(!!body, '长无空格正文已渲染');
    if (!body) return;
    ok(body.x >= -1, '长 token 左缘不溢出', 'x=' + body.x.toFixed(1));
    ok(body.x + body.w <= DESIGN.w + 1, '长 token 右缘不溢出',
      'right=' + (body.x + body.w).toFixed(1) + ' / 1080');
    ok(body.w <= DESIGN.w - 2 * 78 + 20, '长 token 宽度收敛到版心内',
      'w=' + body.w.toFixed(1) + ' 版心≈924');
    ok(body.lines <= 6, '行数受版式上限约束', body.lines + ' 行');
  }

  /* ---------------- 用例：颜色解析 ---------------- */
  function renderOffscreen(scale, styleOver, extra) {
    var o = Object.assign({
      w: DESIGN.w, h: DESIGN.h, layout: 'center',
      content: { kicker: '', title: '', sub: '', body: '', footer: '' },
      style: baseStyle(styleOver), img: null,
      bg: { scale: 1, dx: 0, dy: 0 }, seed: 7, scale: scale, overlays: []
    }, extra || {});
    var c = document.createElement('canvas');
    PL().render(c, o);
    return c;
  }

  function duotonePixel(accent) {
    var c = renderOffscreen(0.5, { mask: 'duotone', accent: accent });
    return blockAvg(c, 24, 24, 10, 10);
  }

  function cssRgb(color) {
    var c = document.createElement('canvas');
    c.width = c.height = 1;
    var g = c.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, 1, 1);
    var d = g.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2] };
  }

  async function runColorParse() {
    var hsl = duotonePixel('hsl(210,80%,45%)');
    var eqHex = duotonePixel('#1773cf');
    ok(maxDiff(hsl, eqHex) <= 2, 'hsl() 强调色解析正确（与等效 hex 一致）',
      'hsl=' + hsl.map(Math.round) + ' hex=' + eqHex.map(Math.round));

    var shortHex = duotonePixel('#0af');
    var longHex = duotonePixel('#00aaff');
    ok(maxDiff(shortHex, longHex) <= 2, '3 位 hex 能补全',
      '#0af=' + shortHex.map(Math.round) + ' #00aaff=' + longHex.map(Math.round));

    var bad = duotonePixel('not-a-color');
    var fallback = duotonePixel('#ff5a3c');
    ok(maxDiff(bad, fallback) <= 2, '非法颜色回退到默认橙',
      'bad=' + bad.map(Math.round) + ' fallback=' + fallback.map(Math.round));

    var blue = duotonePixel('#1e6fff');
    ok(maxDiff(blue, fallback) >= 8, '强调色真的改变双色遮罩',
      'blue=' + blue.map(Math.round) + ' orange=' + fallback.map(Math.round));

    var auto = { accent: 'hsl(228.75,52%,64%)' };
    var darkPal = PL().buildPalette(baseStyle({ tone: 'dark' }), auto);
    var accentOnPanel = contrastRatio(cssRgb(darkPal.accent), cssRgb(darkPal.panel));
    ok(accentOnPanel >= 4.5, '自动强调色对浅 panel 达到 AA 4.5',
      'accent=' + darkPal.accent + ' ratio=' + accentOnPanel.toFixed(2));
    var lightPal = PL().buildPalette(baseStyle({ tone: 'light' }), auto);
    var accentOnDark = contrastRatio(cssRgb(lightPal.accent), cssRgb(lightPal.panel));
    ok(accentOnDark >= 4.5, '自动强调色对深 panel 达到 AA 4.5',
      'accent=' + lightPal.accent + ' ratio=' + accentOnDark.toFixed(2));
    var manualPal = PL().buildPalette(baseStyle({ tone: 'dark', accent: '#1e6fff' }), auto);
    eq('手动强调色不参与自动对比度调整', manualPal.accent, '#1e6fff');
  }

  /* ---------------- 用例：存档读写 ---------------- */
  async function runStateRoundtrip() {
    await document.fonts.ready;
    await frames(2);

    ok(parseFloat($('#n-w').value) === 1600 && parseFloat($('#n-h').value) === 900,
      '存档 · 尺寸恢复', $('#n-w').value + '×' + $('#n-h').value);
    var ratioOn = $('#ratioPills button.on');
    ok(ratioOn && ratioOn.dataset.ratio === '16:9', '存档 · 比例标签恢复',
      ratioOn ? ratioOn.dataset.ratio : 'none');
    ok(tplOn() === 'festg', '存档 · 版式恢复', tplOn());
    function segOn(sel) {
      var b = document.querySelector(sel + ' button.on');
      return b ? b.dataset.val : null;
    }
    ok(segOn('#fontSeg') === 'classic', '存档 · 字体搭配恢复', segOn('#fontSeg'));
    ok(segOn('#maskSeg') === 'duotone', '存档 · 遮罩恢复', segOn('#maskSeg'));
    ok(segOn('#toneSeg') === 'dark', '存档 · 明暗恢复', segOn('#toneSeg'));
    ok(($('#accentColor').value || '').toLowerCase() === '#1e6fff',
      '存档 · 强调色恢复', $('#accentColor').value);
    ok($('#s-lh').value === '170' && $('#s-ls').value === '3' && $('#s-mask').value === '40',
      '存档 · 行高/字距/遮罩强度恢复',
      'lh=' + $('#s-lh').value + ' ls=' + $('#s-ls').value + ' mask=' + $('#s-mask').value);
    ok($('#f-title').value === '春夏之间\n留白与呼吸', '存档 · 标题文案恢复', $('#f-title').value);
    ok($('#s-bgScale').value === '140', '存档 · 底图缩放恢复', $('#s-bgScale').value);
    ok($('#grainChk').checked === false, '存档 · 颗粒开关恢复', String($('#grainChk').checked));
    ok($('#poster').__palette.accent === '#1e6fff', '存档 · 手动强调色胜出',
      $('#poster').__palette.accent);

    var titleBox = ($('#poster').__blocks || []).filter(function (b) { return b.role === 'title'; })[0];
    ok(!!titleBox && titleBox.color === '#ffcc00', '存档 · 分块手动字色生效',
      titleBox ? titleBox.color : 'none');

    /* 一次真实写入：改字距 → 读回 localStorage */
    var ls = $('#s-ls');
    ls.value = '5';
    fire(ls, 'input');
    fire(ls, 'change');
    await sleep(150);

    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(!!saved, '存档 · 写入后仍是合法 JSON');
    if (!saved) return;

    var required = ['bg', 'content', 'imgData', 'layout', 'lockRatio', 'overlays', 'ratio', 'size', 'style'];
    var missing = required.filter(function (k) { return !Object.prototype.hasOwnProperty.call(saved, k); });
    ok(missing.length === 0, '存档 · 必需顶层字段齐全',
      missing.length ? '缺少 ' + missing.join(',') : Object.keys(saved).sort().join(','));
    eq('存档 · ratio/size/layout 往返', {
      ratio: saved.ratio, size: saved.size, layout: saved.layout, lockRatio: saved.lockRatio
    }, { ratio: '16:9', size: { w: 1600, h: 900 }, layout: 'festg', lockRatio: true });
    eq('存档 · content 原样往返', saved.content, ROUNDTRIP.content);
    eq('存档 · bg 原样往返', saved.bg, { scale: 1.4, dx: 0.1, dy: -0.05 });

    var expectStyle = baseStyle({
      font: 'classic', titleScale: 1.2, lineHeight: 1.7, letterSpacing: 5,
      mask: 'duotone', maskStrength: 0.4, tone: 'dark', accent: '#1e6fff',
      padding: 1.3, decorOff: true, sealOff: true,
      blocks: { title: { font: 'serif', scale: 1.2, color: '#ffcc00' } },
      pos: { festg: { title: { dx: 0.03, dy: -0.02 } } },
      customPresets: ROUNDTRIP.style.customPresets
    });
    eq('存档 · style（含 blocks/pos/customPresets）原样往返', saved.style, expectStyle);
    eq('存档 · imgData / overlays 原样往返', {
      imgData: saved.imgData, overlays: saved.overlays
    }, { imgData: ROUNDTRIP.imgData, overlays: ROUNDTRIP.overlays });
  }

  /* ---------------- 用例：脏存档 ---------------- */
  async function runStateDirty() {
    await document.fonts.ready;
    await frames(3);
    var cv = $('#poster');
    var bs = cv.__blocks || [];
    ok(bs.length >= 4, '脏存档 · 仍能渲染', bs.length + ' 块');
    ok(isFinite(parseFloat($('#n-title').value)) && $('#n-title').value !== '',
      '脏存档 · 标题字号框不是空白/NaN', String($('#n-title').value));
    ok(Math.abs(cv.__titleF - 1.12) < 1e-9, '脏存档 · 标题倍率回落到默认版式系数', String(cv.__titleF));
    ok(parseFloat($('#n-w').value) === 1080 && parseFloat($('#n-h').value) === 1440,
      '脏存档 · 非法尺寸回落到默认', $('#n-w').value + '×' + $('#n-h').value);
    ok(tplOn() === 'paper', '脏存档 · 非法版式回落到素纸竖题', tplOn());
    ok($('#s-lh').value === '200', '脏存档 · 行高 999 收敛到上限 2.0', $('#s-lh').value);
    ok($('#s-ls').value === '0', '脏存档 · 负字距收敛到 0', $('#s-ls').value);
    ok($('#s-mask').value === '62', '脏存档 · 非数值遮罩强度回落默认', $('#s-mask').value);
    ok($('#f-sub').value === '保留的副标题', '脏存档 · 合法 content 字段保留', $('#f-sub').value);
    ok($('#f-title').value === '留白\n即是语言', '脏存档 · 非法 content 字段被丢弃', $('#f-title').value);
    ok($('#grainChk').checked === true, '脏存档 · 非法布尔回落默认', String($('#grainChk').checked));
  }

  /* ---------------- 用例：旧存档 / 损坏 JSON ---------------- */
  async function runStateLegacy() {
    await document.fonts.ready;
    await frames(3);
    ok(parseFloat($('#n-w').value) === 1080 && parseFloat($('#n-h').value) === 1920,
      '旧存档 · 只存比例时按 RATIOS 推导尺寸', $('#n-w').value + '×' + $('#n-h').value);
    var r = $('#ratioPills button.on');
    ok(r && r.dataset.ratio === '9:16', '旧存档 · 比例标签命中 9:16', r ? r.dataset.ratio : 'none');
    ok(tplOn() === 'paper', '旧存档 · 版式回落默认', tplOn());
    ok(isFinite(parseFloat($('#n-title').value)) && parseFloat($('#n-title').value) > 0,
      '旧存档 · 字号正常', $('#n-title').value);
    ok(($('#poster').__blocks || []).length >= 4, '旧存档 · 正常渲染');
  }

  async function runStateCorrupt() {
    await document.fonts.ready;
    await frames(3);
    ok(parseFloat($('#n-w').value) === 1080 && parseFloat($('#n-h').value) === 1440,
      '损坏存档 · 回落到默认尺寸', $('#n-w').value + '×' + $('#n-h').value);
    ok(tplOn() === 'paper', '损坏存档 · 回落到默认版式', tplOn());
    ok(($('#poster').__blocks || []).length >= 4, '损坏存档 · 仍能渲染');
    ok($('#f-title').value === '留白\n即是语言', '损坏存档 · 文案为默认值', $('#f-title').value);
  }

  /* ---------------- 用例：撤销 / 重做 ---------------- */
  function sig() {
    var cv = $('#poster');
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    return {
      layout: tplOn(),
      titleF: +(+cv.__titleF).toFixed(3),
      hash: gridHash(cv),
      titleField: $('#f-title').value,
      state: st ? {
        layout: st.layout, size: st.size, content: st.content,
        style: st.style, bg: st.bg
      } : null
    };
  }

  async function settle() {
    await frames(3);
    await sleep(140);
  }

  async function runUndoRedo() {
    await document.fonts.ready;
    var booted = await waitFor(function () {
      return $('#dropFilled') && !$('#dropFilled').hidden && $('#thumb').complete;
    }, 5000);
    ok(booted, '撤销 · 底图已就绪（历史基线已登记）');
    await sleep(200);

    var base = sig();
    ok(base.layout === 'center', '撤销 · 起点为居中聚焦', base.layout);
    ok($('#btnUndo').disabled === true, '撤销 · 起点没有可撤销步骤');

    document.querySelector('.tpl[data-id="band"]').click();
    await settle();
    var s1 = sig();
    document.querySelector('.tpl[data-id="panel"]').click();
    await settle();
    var s2 = sig();
    ok(s1.layout === 'band' && s2.layout === 'panel', '撤销 · 两次版式切换生效',
      s1.layout + '→' + s2.layout);

    var ta = $('#f-title');
    ta.focus();
    ta.value = '撤销测试标题';
    fire(ta, 'input');
    await sleep(900);
    await settle();
    var s3 = sig();
    ok(s3.titleField === '撤销测试标题' && s3.state && s3.state.content.title === '撤销测试标题',
      '撤销 · 文案输入已落到存档', s3.titleField);

    $('#btnUndo').click(); await settle();
    var u1 = sig();
    eq('撤销 1 步 · 回到输入前（版式 panel）', u1, s2);
    $('#btnUndo').click(); await settle();
    var u2 = sig();
    eq('撤销 2 步 · 回到 band', u2, s1);
    $('#btnUndo').click(); await settle();
    var u3 = sig();
    eq('撤销 3 步 · 回到初始状态', u3, base);
    ok($('#btnUndo').disabled === true, '撤销 3 步后撤销按钮置灰');
    ok($('#btnRedo').disabled === false, '撤销 3 步后重做可用');

    $('#btnRedo').click(); await settle();
    eq('重做 1 步 · 回到 band', sig(), s1);
    $('#btnRedo').click(); await settle();
    eq('重做 2 步 · 回到 panel', sig(), s2);
    $('#btnRedo').click(); await settle();
    var d3 = sig();
    eq('重做 3 步 · 回到输入后的状态', d3, s3);
    ok($('#btnRedo').disabled === true, '重做 3 步后重做按钮置灰');

    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(!!saved && saved.layout === 'panel' && saved.content.title === '撤销测试标题',
      '撤销/重做 · 最终状态已写回存档',
      saved ? saved.layout + ' / ' + saved.content.title : 'none');
  }

  /* ---------------- 用例：无底图旧存档的启动基线 ---------------- */
  async function runUndoBootNoImage() {
    await document.fonts.ready;
    await frames(4);
    ok($('#dropFilled').hidden === true, '无底图启动 · 未加载任何底图');
    var base = sig();
    ok(base.layout === 'center', '无底图启动 · 初始为居中聚焦', base.layout);
    ok($('#btnUndo').disabled === true, '无底图启动 · 初始没有可撤销步骤');

    document.querySelector('.tpl[data-id="band"]').click();
    await settle();
    var s1 = sig();
    ok(s1.layout === 'band', '无底图 · 切换版式生效', s1.layout);
    ok($('#btnUndo').disabled === false, '无底图 · 第一次操作后撤销可用');
    ok(/· 1 步/.test($('#btnUndo').title), '无底图 · 撤销步数为 1', $('#btnUndo').title);

    $('#btnUndo').click(); await settle();
    var u = sig();
    ok(u.layout === 'center', '无底图 · 撤销回到初始 layout', u.layout);
    eq('无底图 · 撤销后状态与启动时一致', u, base);
    ok($('#btnRedo').disabled === false, '无底图 · 撤销后重做可用');

    $('#btnRedo').click(); await settle();
    eq('无底图 · 重做回到切换后的状态', sig(), s1);
    ok($('#btnRedo').disabled === true, '无底图 · 重做后重做按钮置灰');
  }

  /* ---------------- 用例：启动竞态（底图慢解码） ---------------- */
  // 由 runner 注入的钩子会把 Image.src 的赋值整体延后 DELAY 毫秒，
  // 这里在「已进入解码窗口、但底图尚未就绪」的时刻操作，检验这段操作能否被撤销。
  async function enterDecodeWindow(atMs) {
    var seen = await waitFor(function () {
      return typeof window.__RACE_SRC_AT === 'number';
    }, 4000);
    if (!seen) return false;
    var elapsed = performance.now() - window.__RACE_SRC_AT;
    if (elapsed < atMs) await sleep(atMs - elapsed);
    return true;
  }

  async function waitDecoded() {
    return waitFor(function () { return $('#dropFilled').hidden === false; }, 8000);
  }

  async function runRaceLayout() {
    await document.fonts.ready;
    ok(typeof window.__RACE_SRC_AT === 'number', '启动竞态 · 慢解码钩子已生效',
      'delay=' + window.__RACE_DELAY_MS + 'ms');
    ok(await enterDecodeWindow(400), '启动竞态 · 已进入解码窗口');
    ok($('#dropFilled').hidden === true, '启动竞态 · 操作前底图尚未就绪');

    document.querySelector('.tpl[data-id="band"]').click();
    ok(tplOn() === 'band', '启动竞态 · 窗口内切换版式生效', tplOn());
    ok($('#dropFilled').hidden === true, '启动竞态 · 操作时仍处于解码窗口');

    ok(await waitDecoded(), '启动竞态 · 底图解码完成');
    await settle();
    ok($('#btnUndo').disabled === false, '启动竞态 · 解码后撤销可用');
    ok(/· 1 步/.test($('#btnUndo').title), '启动竞态 · 撤销步数为 1', $('#btnUndo').title);

    $('#btnUndo').click(); await settle();
    ok(tplOn() === 'center', '启动竞态 · 撤销回到初始 layout', tplOn());
    ok($('#btnRedo').disabled === false, '启动竞态 · 撤销后可重做');
    $('#btnRedo').click(); await settle();
    ok(tplOn() === 'band', '启动竞态 · 重做回到切换后的 layout', tplOn());
  }

  async function runRaceText() {
    await document.fonts.ready;
    ok(typeof window.__RACE_SRC_AT === 'number', '启动竞态 · 慢解码钩子已生效',
      'delay=' + window.__RACE_DELAY_MS + 'ms');
    ok(await enterDecodeWindow(1150), '启动竞态 · 进入解码窗口尾部（输入仍处于同一段未结算操作）');
    ok($('#dropFilled').hidden === true, '启动竞态 · 输入时底图尚未就绪');

    var ta = $('#f-title');
    ta.focus();
    ta.value = '窗口内输入';
    fire(ta, 'input');
    ok(ta.value === '窗口内输入', '启动竞态 · 窗口内输入已生效', ta.value);

    ok(await waitDecoded(), '启动竞态 · 底图解码完成');
    await settle();
    ok($('#btnUndo').disabled === false, '启动竞态 · 解码后撤销可用');
    ok(/· 1 步/.test($('#btnUndo').title), '启动竞态 · 撤销步数为 1', $('#btnUndo').title);

    $('#btnUndo').click(); await settle();
    ok($('#f-title').value === '把春天\n穿在身上', '启动竞态 · 撤销恢复原文案',
      JSON.stringify($('#f-title').value));
    $('#btnRedo').click(); await settle();
    ok($('#f-title').value === '窗口内输入', '启动竞态 · 重做恢复窗口内文案', $('#f-title').value);
  }

  /* ---------------- 用例：锁比例 + 数字框 Ctrl+Z 豁免 ---------------- */
  async function runSizeGuard() {
    await document.fonts.ready;
    await frames(2);
    ok($('#btnLock').classList.contains('on'), '尺寸 · 默认锁定比例');

    var w = $('#n-w'), h = $('#n-h');
    w.focus();
    ['1', '19', '192', '1920'].forEach(function (v) { w.value = v; fire(w, 'input'); });
    await sleep(80);
    ok(parseFloat(w.value) === 1920, '尺寸 · 宽度输入 1920', w.value);
    ok(Math.abs(parseFloat(h.value) - 1920 * 1440 / 1080) <= 1,
      '尺寸 · 高度按锁定比例联动（2560）', h.value);
    w.blur();
    await sleep(120);

    document.querySelector('.tpl[data-id="band"]').click();
    await settle();
    ok(tplOn() === 'band', '尺寸 · 版式切到 band', tplOn());

    w.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();
    ok(tplOn() === 'band', '尺寸 · 数字框内 Ctrl+Z 不触发全局撤销', tplOn());

    w.blur();
    await sleep(60);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();
    ok(tplOn() === 'center', '尺寸 · 画布聚焦时 Ctrl+Z 正常撤销', tplOn());
  }

  /* ---------------- 用例：导出 ---------------- */
  function hookToBlob() {
    if (HTMLCanvasElement.prototype.__rtHooked) return;
    var orig = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
      if (type === 'image/png' && this.width >= 100) window.__RT_EXPORT_CANVAS = this;
      return orig.call(this, cb, type, q);
    };
    HTMLCanvasElement.prototype.__rtHooked = true;
  }

  async function runExportPreview() {
    await document.fonts.ready;
    hookToBlob();
    await frames(3);
    var cv = $('#poster');
    var m = meanRgb(cv);
    var sd = lumaSd(cv);
    ok(cv.width > 0 && cv.height > 0, '导出 · 预览画布已渲染', cv.width + '×' + cv.height);
    ok(sd > 0.02, '导出 · 预览画面非空', 'sd=' + sd.toFixed(4));
    window.__RT_PREVIEW_MEAN = m;
    return m;
  }

  async function runExportEngine() {
    var cv = window.__RT_EXPORT_CANVAS;
    ok(!!cv, '导出 · toBlob 收到一张画布');
    if (!cv) return;
    ok(cv.width === DESIGN.w * 2 && cv.height === DESIGN.h * 2,
      '导出 · 画布为 2× 尺寸', cv.width + '×' + cv.height);
    var m = meanRgb(cv);
    var sd = lumaSd(cv);
    var pm = window.__RT_PREVIEW_MEAN || [0, 0, 0];
    ok(sd > 0.02, '导出 · 导出画面非空', 'sd=' + sd.toFixed(4));
    ok(maxDiff(m, pm) <= 6, '导出 · 导出与预览整体一致',
      'preview=' + pm.map(function (v) { return +v.toFixed(1); }) +
      ' export=' + m.map(function (v) { return +v.toFixed(1); }));
    ok(cv !== $('#poster'), '导出 · 未复用预览画布');
  }

  /* ---------------- 用例：虚化一致性 ---------------- */
  async function runBlur() {
    await document.fonts.ready;
    var edge = await loadImage(edgeFixture());

    function draw(scale, mask, bg) {
      var c = document.createElement('canvas');
      PL().render(c, {
        w: DESIGN.w, h: DESIGN.h, layout: 'center',
        content: { kicker: '', title: '', sub: '', body: '', footer: '' },
        style: baseStyle({ mask: mask }), img: edge, bg: bg,
        seed: 7, scale: scale, overlays: []
      });
      return c;
    }

    /* 1) 全屏虚化（mask=blur）：不同渲染倍率下设计态过渡宽度应一致 */
    var scales = [0.6, 1, 2, 3];
    var photo = {}, clipped = false;
    scales.forEach(function (s) {
      var e = edgeTransition(draw(s, 'blur', { scale: 1, dx: 0, dy: 0 }), 0.35, 0.95);
      photo[s] = e ? +(e.dev / s).toFixed(1) : null;
      if (e && e.clipped) clipped = true;
    });
    var pv = scales.map(function (s) { return photo[s]; });
    var pOk = pv.every(function (v) { return typeof v === 'number'; });
    ok(pOk && !clipped, '虚化 · 全屏虚化在 4 个倍率都能测到完整边沿',
      JSON.stringify(photo) + (clipped ? '（边沿被测量区间裁掉）' : ''));
    if (pOk) {
      var pRatio = Math.max.apply(null, pv) / Math.min.apply(null, pv);
      ok(pRatio <= 1.25, '虚化 · 全屏虚化（mask=blur）跨倍率一致',
        '设计态过渡=' + pv.join(' / ') + ' px（倍率 ' + scales.join('/') + '），最大/最小=' +
        pRatio.toFixed(2) + '×');
    }

    /* 2) 底图露边时的 backdrop 虚化（已按渲染倍率折算） */
    var bScales = [0.6, 1, 2];
    var bd = {}, bClipped = false;
    bScales.forEach(function (s) {
      var e = edgeTransition(draw(s, 'bottom', { scale: 0.45, dx: 0, dy: 0 }), 0, 0.225);
      bd[s] = e ? +(e.dev / s).toFixed(1) : null;
      if (e && e.clipped) bClipped = true;
    });
    var bv = bScales.map(function (s) { return bd[s]; });
    var bOk = bv.every(function (v) { return typeof v === 'number'; });
    ok(bOk && !bClipped, '虚化 · backdrop 在 3 个倍率都能测到完整边沿',
      JSON.stringify(bd) + (bClipped ? '（边沿被测量区间裁掉）' : ''));
    if (bOk) {
      var bRatio = Math.max.apply(null, bv) / Math.min.apply(null, bv);
      ok(bRatio <= 1.3, '虚化 · backdrop 虚化跨倍率一致',
        '设计态过渡=' + bv.join(' / ') + ' px（倍率 ' + bScales.join('/') + '），最大/最小=' +
        bRatio.toFixed(2) + '×');
    }

    /* 3) 预览 vs 导出（2×）——直接比较两次真实渲染的设计态虚化程度 */
    var preview = $('#poster');
    var pScale = preview.width / DESIGN.w;
    var pe = edgeTransition(preview, 0.35, 0.95);
    ok(!!pe && !pe.clipped, '虚化 · 预览画布上能测到完整边沿',
      'previewScale=' + pScale.toFixed(2) + ' edge=' + (pe ? pe.edgeAt : 'none') +
      (pe && pe.clipped ? '（被裁）' : ''));
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    if (pe && st) {
      var ex = document.createElement('canvas');
      PL().render(ex, {
        w: st.size.w, h: st.size.h, layout: st.layout, content: st.content,
        style: st.style, img: edge, bg: st.bg, seed: 7, scale: 2, overlays: []
      });
      var ee = edgeTransition(ex, 0.35, 0.95);
      if (ee) {
        var pd = pe.dev / pScale, ed = ee.dev / 2;
        var ratio = Math.max(pd, ed) / Math.min(pd, ed);
        ok(ratio <= 1.25, '虚化 · 预览与 2× 导出虚化程度一致',
          '预览=' + pd.toFixed(1) + 'px（倍率 ' + pScale.toFixed(2) + '） 导出=' +
          ed.toFixed(1) + 'px（倍率 2），相差 ' + ratio.toFixed(2) + '×');
      } else {
        ok(false, '虚化 · 导出画布上能测到边沿');
      }
    }
  }

  /* =====================================================================
   * 第二批功能：拖拽 / 快捷键 / 导出防护 / 配额警告 / JSON 往返 / 损坏存档
   * ===================================================================== */

  /* 拖拽落图用的 300×400 纯色图：与种子底图（540×720）尺寸不同，便于断言真的换了图 */
  var _dragFix = null;
  function dragFixture() {
    if (_dragFix) return _dragFix;
    var c = document.createElement('canvas');
    c.width = 300; c.height = 400;
    var g = c.getContext('2d');
    g.fillStyle = '#b52b2b'; g.fillRect(0, 0, 300, 400);
    g.fillStyle = '#f3e3c3'; g.fillRect(80, 120, 140, 160);
    _dragFix = c.toDataURL('image/png');
    return _dragFix;
  }

  async function dataUrlToFile(url, name, type) {
    var res = await fetch(url);
    var blob = await res.blob();
    return new File([blob], name, { type: type || blob.type });
  }

  function dragEvent(type, dt, x, y) {
    return new DragEvent(type, {
      bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y
    });
  }

  function keyEvent(key, mods) {
    return new KeyboardEvent('keydown', Object.assign({
      key: key, bubbles: true, cancelable: true
    }, mods || {}));
  }

  /* toBlob 探针：统计导出次数，可选延迟回调以模拟导出进行中 */
  function installToBlobSpy(delay) {
    if (!window.__rtOrigToBlob) window.__rtOrigToBlob = HTMLCanvasElement.prototype.toBlob;
    var orig = window.__rtOrigToBlob;
    window.__RT_BLOB_COUNT = 0;
    HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
      if (type === 'image/png' && this.width >= 100) {
        window.__RT_BLOB_COUNT++;
        if (delay) {
          var self = this;
          setTimeout(function () { orig.call(self, cb, type, q); }, delay);
        } else {
          orig.call(this, cb, type, q);
        }
        return;
      }
      return orig.call(this, cb, type, q);
    };
  }

  function restoreToBlob() {
    if (window.__rtOrigToBlob) HTMLCanvasElement.prototype.toBlob = window.__rtOrigToBlob;
  }

  /* ---------------- 用例：拖拽 ---------------- */
  async function runDragDrop() {
    await document.fonts.ready;
    await frames(3);
    var wrap = document.querySelector('.canvasWrap');
    var r = wrap.getBoundingClientRect();
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;

    var imgFile = await dataUrlToFile(dragFixture(), 'cover.png', 'image/png');
    var dt = new DataTransfer();
    dt.items.add(imgFile);

    var ov = dragEvent('dragover', dt, cx, cy);
    document.dispatchEvent(ov);
    ok(ov.defaultPrevented, '拖拽 · 画布上 dragover 被 preventDefault');
    ok($('#dropMask').hidden === false, '拖拽 · 拖到画布显示投放遮罩');

    var out = dragEvent('dragover', dt, 2, 2);
    document.dispatchEvent(out);
    ok(out.defaultPrevented, '拖拽 · 画布外 dragover 也被 preventDefault（不打开图片）');
    ok($('#dropMask').hidden === true, '拖拽 · 画布外不显示投放遮罩');

    /* 非图片：有提示、状态不变 */
    var txtFile = new File(['not an image'], 'note.txt', { type: 'text/plain' });
    var dtTxt = new DataTransfer();
    dtTxt.items.add(txtFile);
    var before = sig();
    var dropTxt = dragEvent('drop', dtTxt, cx, cy);
    document.dispatchEvent(dropTxt);
    await sleep(200);
    ok(dropTxt.defaultPrevented, '拖拽 · 非图片 drop 被 preventDefault');
    ok(/只支持 JPG \/ PNG \/ WebP 图片/.test($('#toast').textContent),
      '拖拽 · 非图片给出格式提示', $('#toast').textContent);
    eq('拖拽 · 非图片不改变画布状态', sig(), before);
    ok($('#imgMeta').textContent !== '300×400', '拖拽 · 非图片没有落成底图', $('#imgMeta').textContent);

    /* 图片：真实落图（尺寸/存档一起变） */
    var dropImg = dragEvent('drop', dt, cx, cy);
    document.dispatchEvent(dropImg);
    ok(dropImg.defaultPrevented, '拖拽 · 图片 drop 被 preventDefault');
    var landed = await waitFor(function () {
      return $('#imgMeta').textContent === '300×400' && $('#dropFilled').hidden === false;
    }, 6000);
    ok(landed, '拖拽 · 图片落图并显示缩略图', $('#imgMeta').textContent);
    ok($('#dropMask').hidden === true, '拖拽 · 落图后遮罩收起');
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(!!st && (st.imgData || '').indexOf('data:image/jpeg') === 0,
      '拖拽 · 新底图已写入存档', st ? (st.imgData || '').slice(0, 23) : 'none');
  }

  /* ---------------- 用例：快捷键 ---------------- */
  async function runShortcuts() {
    await document.fonts.ready;
    await frames(2);

    /* 滑杆聚焦：Ctrl+Z 仍走全局撤销 */
    document.querySelector('.tpl[data-id="band"]').click();
    await settle();
    ok(tplOn() === 'band', '快捷键 · 前置版式切换生效', tplOn());
    var range = $('#s-lh');
    range.focus();
    ok(document.activeElement === range, '快捷键 · 滑杆已聚焦');
    var ez1 = keyEvent('z', { ctrlKey: true });
    range.dispatchEvent(ez1);
    await settle();
    ok(ez1.defaultPrevented, '快捷键 · 滑杆聚焦 Ctrl+Z 被拦截（走全局撤销）');
    ok(tplOn() === 'center', '快捷键 · 滑杆聚焦 Ctrl+Z 撤销了画布操作', tplOn());

    /* 文本域聚焦：Ctrl+Z 交还浏览器，不动画布历史 */
    $('#btnRedo').click();
    await settle();
    ok(tplOn() === 'band', '快捷键 · 重做回 band', tplOn());
    var steps = $('#btnUndo').title;
    var ta = $('#f-title');
    ta.focus();
    var ez2 = keyEvent('z', { ctrlKey: true });
    ta.dispatchEvent(ez2);
    await settle();
    ok(!ez2.defaultPrevented, '快捷键 · 文本域 Ctrl+Z 不被拦截');
    ok(tplOn() === 'band', '快捷键 · 文本域 Ctrl+Z 不改变画布', tplOn());
    ok($('#btnUndo').title === steps && /· 1 步/.test(steps),
      '快捷键 · 文本域 Ctrl+Z 后撤销步数不变', $('#btnUndo').title);

    /* 输入态 Ctrl+E 不导出；非输入态触发一次 */
    installToBlobSpy(0);
    var ee1 = keyEvent('e', { ctrlKey: true });
    ta.dispatchEvent(ee1);
    await sleep(250);
    ok(!ee1.defaultPrevented, '快捷键 · 输入态 Ctrl+E 不被拦截');
    ok(window.__RT_BLOB_COUNT === 0, '快捷键 · 输入态 Ctrl+E 不触发导出',
      'toBlob=' + window.__RT_BLOB_COUNT);
    ok($('#btnExportTxt').textContent === '导出 PNG', '快捷键 · 输入态导出按钮文案未变',
      $('#btnExportTxt').textContent);

    ta.blur();
    await sleep(80);
    var ee2 = keyEvent('e', { ctrlKey: true });
    document.dispatchEvent(ee2);
    ok(ee2.defaultPrevented, '快捷键 · 非输入态 Ctrl+E 被拦截');
    var exported = await waitFor(function () { return window.__RT_BLOB_COUNT === 1; }, 4000);
    ok(exported, '快捷键 · 非输入态 Ctrl+E 触发一次 toBlob',
      'toBlob=' + window.__RT_BLOB_COUNT);
    await waitFor(function () { return $('#btnExportTxt').textContent === '导出 PNG'; }, 4000);
    restoreToBlob();
  }

  /* ---------------- 用例：导出防护 ---------------- */
  async function runExportGuard() {
    await document.fonts.ready;
    await frames(2);
    var btn = $('#btnExport'), txt = $('#btnExportTxt');
    installToBlobSpy(400);

    btn.click();
    await sleep(40);
    ok(btn.disabled === true, '导出防护 · 导出中按钮禁用');
    ok(txt.textContent === '导出中…', '导出防护 · 按钮文案改为导出中…', txt.textContent);
    btn.click();                                              // 禁用态点击无效
    document.dispatchEvent(keyEvent('e', { ctrlKey: true })); // 快捷键也要被 exporting 拦住
    await sleep(120);
    ok(window.__RT_BLOB_COUNT === 1, '导出防护 · 连点 / Ctrl+E 不重复 toBlob',
      'toBlob=' + window.__RT_BLOB_COUNT);

    var done = await waitFor(function () {
      return window.__RT_BLOB_COUNT === 1 && btn.disabled === false;
    }, 5000);
    ok(done, '导出防护 · 导出结束后按钮恢复可用');
    ok(txt.textContent === '导出 PNG', '导出防护 · 按钮文案恢复', txt.textContent);
    ok(/已导出 2160×2880 PNG/.test($('#toast').textContent),
      '导出防护 · 正常导出成功提示', $('#toast').textContent);

    /* 2× 单边超过 8192：拦截且完全不调用 toBlob */
    window.__RT_BLOB_COUNT = 0;
    $('#btnLock').click();       // 解锁比例，避免改宽时高度跟着放大
    await sleep(120);
    var w = $('#n-w'), h = $('#n-h');
    w.focus(); w.value = '4097'; fire(w, 'input');
    await sleep(60);
    h.focus(); h.value = '1000'; fire(h, 'input');
    await sleep(80);
    w.blur(); h.blur();
    await sleep(350);
    ok(/8194×2000/.test(btn.title) || /8192/.test(btn.title), '导出防护 · 按钮 title 标出 2× 尺寸',
      btn.title);
    btn.click();
    await sleep(350);
    ok(window.__RT_BLOB_COUNT === 0, '导出防护 · 超限不调用 toBlob',
      'toBlob=' + window.__RT_BLOB_COUNT);
    ok(/超出浏览器上限/.test($('#toast').textContent), '导出防护 · 超限给出上限提示',
      $('#toast').textContent);
    ok(btn.disabled === false && txt.textContent === '导出 PNG', '导出防护 · 拦截后按钮仍可用');

    /* 恢复尺寸后仍能正常导出 */
    w.focus(); w.value = '1080'; fire(w, 'input');
    await sleep(60);
    h.focus(); h.value = '1440'; fire(h, 'input');
    await sleep(80);
    w.blur(); h.blur();
    await sleep(350);
    btn.click();
    var again = await waitFor(function () {
      return window.__RT_BLOB_COUNT === 1 && btn.disabled === false;
    }, 6000);
    ok(again, '导出防护 · 恢复尺寸后正常导出', 'toBlob=' + window.__RT_BLOB_COUNT);
    ok(/已导出 2160×2880 PNG/.test($('#toast').textContent), '导出防护 · 恢复后成功提示',
      $('#toast').textContent);
    restoreToBlob();
  }

  /* ---------------- 用例：配额警告 ---------------- */
  async function runQuota() {
    await document.fonts.ready;
    await frames(2);
    var orig = Storage.prototype.setItem;
    var thrown = 0;
    Storage.prototype.setItem = function (k, v) {
      if (k === KEY) {
        thrown++;
        throw new DOMException('exceeded', 'QuotaExceededError');
      }
      return orig.call(this, k, v);
    };
    try {
      document.querySelector('.tpl[data-id="band"]').click();
      await settle();
      ok(thrown > 0, '配额 · 写入确实被拦截', 'setItem 抛错 ' + thrown + ' 次');
      ok($('#warnBar').hidden === false, '配额 · 警告条出现');
      ok(/存储空间不足/.test($('#warnTxt').textContent) &&
        /未保存/.test($('#warnTxt').textContent), '配额 · 文案说明未保存与处理办法',
        $('#warnTxt').textContent);
      ok($('#saveBadge').hidden === false, '配额 · 顶栏「未保存」徽标出现');
      var labels = $$('#warnActions button').map(function (b) { return b.textContent; });
      eq('配额 · 动作按钮齐全（导出 PNG / 导出项目数据）',
        labels, ['导出 PNG', '导出项目数据']);
      var st = null;
      try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
      ok(!!st && st.layout === 'center', '配额 · 写入失败时旧存档保持不变',
        st ? st.layout : 'none');
      ok(tplOn() === 'band', '配额 · 界面仍应用了本次改动', tplOn());
    } finally {
      Storage.prototype.setItem = orig;
    }

    document.querySelector('.tpl[data-id="panel"]').click();
    await settle();
    ok($('#warnBar').hidden === true, '配额 · 恢复写入后警告条消失');
    ok($('#saveBadge').hidden === true, '配额 · 恢复写入后徽标消失');
    var st2 = null;
    try { st2 = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(!!st2 && st2.layout === 'panel', '配额 · 恢复写入后存档正常更新',
      st2 ? st2.layout : 'none');
  }

  /* ---------------- 用例：JSON 往返 ---------------- */
  function fpStr(s) {
    s = s || '';
    return s.length + ':' + s.slice(0, 32) + ':' + s.slice(-32);
  }

  function savedFp() {
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    if (!st) return null;
    return {
      im: fpStr(st.imgData), ov: st.overlays, bg: st.bg,
      layout: st.layout, content: st.content
    };
  }

  async function runJsonPart(part) {
    await document.fonts.ready;
    if (part === 'pre') {
      await sleep(900);   // 等底图与装饰解码、首帧渲染稳定
      window.__RT_JSON_BASE = { sig: sig(), st: savedFp() };
      ok(!!window.__RT_JSON_BASE.st, 'JSON · 起点存档可读');
      ok($('#warnBar').hidden === true, 'JSON · 起点没有异常提示');
      $('#btnExportJson').click();
      ok(/已导出项目数据/.test($('#toast').textContent), 'JSON · 导出触发提示',
        $('#toast').textContent);
      return;
    }
    if (part === 'modify') {
      var ta = $('#f-title');
      ta.focus();
      ta.value = '导入前的临时改动';
      fire(ta, 'input');
      await sleep(850);
      ta.blur();
      await settle();
      document.querySelector('.tpl[data-id="festv"]').click();
      await settle();
      ok(tplOn() === 'festv', 'JSON · 导入前已改动版式', tplOn());
      ok($('#f-title').value === '导入前的临时改动', 'JSON · 导入前已改动文案',
        $('#f-title').value);
      ok(savedFp() && savedFp().layout === 'festv',
        'JSON · 导入前改动已落盘', savedFp() ? savedFp().layout : 'none');
      return;
    }
    if (part === 'restored') {
      var base = window.__RT_JSON_BASE;
      var matched = await waitFor(function () {
        return sig().hash === base.sig.hash;
      }, 9000);
      var now = sig();
      ok(matched, 'JSON · 导入后画布哈希还原',
        '导入前=' + base.sig.hash.slice(0, 16) + ' 导入后=' + now.hash.slice(0, 16));
      ok(now.layout === base.sig.layout, 'JSON · 版式还原',
        now.layout + ' / 期望 ' + base.sig.layout);
      ok(now.titleField === base.sig.titleField, 'JSON · 标题文案还原',
        JSON.stringify(now.titleField));
      eq('JSON · 版式/文案/样式/背景与导入前一致', now.state, base.sig.state);
      var st = savedFp();
      ok(!!st && st.im === base.st.im, 'JSON · 底图还原',
        st ? st.im.slice(0, 20) : 'none');
      eq('JSON · 装饰还原', st ? st.ov : null, base.st.ov);
      eq('JSON · 底图变换还原', st ? st.bg : null, base.st.bg);
      ok($('#warnBar').hidden === true, 'JSON · 成功后没有失败提示');
      return;
    }
    if (part === 'snap') {
      window.__RT_JSON_SNAP = sig();
      return;
    }
    if (part === 'unchanged') {
      eq('JSON · 取消导入不改状态', sig(), window.__RT_JSON_SNAP);
      ok($('#warnBar').hidden === true, 'JSON · 取消导入没有提示条');
      return;
    }
    if (part === 'bad-json' || part === 'bad-version') {
      var expect = part === 'bad-json' ? /不是有效的 JSON/ : /版本 2 不受支持/;
      ok($('#warnBar').hidden === false && expect.test($('#warnTxt').textContent),
        part === 'bad-json' ? 'JSON · 非法 JSON 给出失败提示' : 'JSON · 版本不符给出失败提示',
        $('#warnTxt').textContent);
      eq('JSON · ' + (part === 'bad-json' ? '非法 JSON' : '版本不符') + ' 保持原状',
        sig(), window.__RT_JSON_SNAP);
      return;
    }
  }

  /* ---------------- 用例：损坏存档 ---------------- */
  async function runCorruptSave() {
    await document.fonts.ready;
    await frames(3);
    ok($('#warnBar').hidden === false, '损坏存档 · 启动即显示提示条');
    ok(/存档已损坏/.test($('#warnTxt').textContent), '损坏存档 · 文案说明存档已损坏',
      $('#warnTxt').textContent);
    var labels = $$('#warnActions button').map(function (b) { return b.textContent; });
    eq('损坏存档 · 提供导出与清除两个动作', labels, ['导出当前内容备份', '清除损坏存档']);

    await sleep(800);   // 给可能误加载的示例图留出时间
    ok($('#dropFilled').hidden === true, '损坏存档 · 不自动加载示例底图');
    ok(!$('#thumb').getAttribute('src'), '损坏存档 · 缩略图没有来源',
      String($('#thumb').getAttribute('src')));
    var raw = localStorage.getItem(KEY);
    ok(raw === '{坏掉的存档 #12', '损坏存档 · 坏存档仍保留在 localStorage', String(raw));
    ok(tplOn() === 'paper', '损坏存档 · 界面回落到默认版式', tplOn());

    var btns = $$('#warnActions button');
    btns[1].click();
    await sleep(200);
    ok(localStorage.getItem(KEY) === null, '损坏存档 · 点「清除损坏存档」后键被删除');
    ok($('#warnBar').hidden === true, '损坏存档 · 清除后提示条消失');
    ok(/已清除损坏/.test($('#toast').textContent), '损坏存档 · 清除有成功提示',
      $('#toast').textContent);
  }

  async function runCorruptImg() {
    await document.fonts.ready;
    var prompted = await waitFor(function () {
      return /底图数据已损坏/.test($('#toast').textContent);
    }, 4000);
    ok(prompted, '坏底图 · 启动后清空并提示', $('#toast').textContent);
    ok($('#dropFilled').hidden === true, '坏底图 · 底图区回到空态');
    ok(!$('#thumb').getAttribute('src'), '坏底图 · 缩略图已清除');
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(!!st && st.imgData === '', '坏底图 · 存档里的坏 imgData 已清空',
      st ? 'imgData长度=' + (st.imgData || '').length : 'none');
    ok(($('#poster').__blocks || []).length >= 4, '坏底图 · 清空后仍能正常渲染');
  }

  /* =====================================================================
   * 3A：随机换一套 / 智能建议 / 复位 / 双击 / 计数 / 示例内容 / 术语 / 印章
   * ===================================================================== */

  function segOn(sel) {
    var b = document.querySelector(sel + ' button.on');
    return b ? b.dataset.val : null;
  }

  function colorFixture(hex) {
    var c = document.createElement('canvas');
    c.width = 300; c.height = 400;
    var g = c.getContext('2d');
    g.fillStyle = hex; g.fillRect(0, 0, 300, 400);
    return c.toDataURL('image/png');
  }

  async function dropDataUrl(url, name) {
    var file = await dataUrlToFile(url, name, 'image/png');
    var dt = new DataTransfer();
    dt.items.add(file);
    var r = document.querySelector('.canvasWrap').getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    document.dispatchEvent(dragEvent('dragover', dt, x, y));
    document.dispatchEvent(dragEvent('drop', dt, x, y));
    return waitFor(function () {
      return $('#dropFilled').hidden === false && $('#thumb').complete;
    }, 6000);
  }

  function tplIdByName(name) {
    var T = PL().TEMPLATES;
    var ids = Object.keys(T);
    for (var i = 0; i < ids.length; i++) if (T[ids[i]].name === name) return ids[i];
    return null;
  }

  function advCards() { return $$('#advCards .advCard'); }

  function advCardId(card) {
    var el = card.querySelector('.advName');
    var t = el ? el.textContent.replace(/^\s*\d+\.\s*/, '').trim() : '';
    return tplIdByName(t);
  }

  /* 与产品一致的两条命中规则，用于在页面里算出双击目标 */
  function hitRoleAt(x, y) {
    var all = $('#poster').__blocks || [];
    var pad = DESIGN.w * 0.006;
    for (var i = all.length - 1; i >= 0; i--) {
      var b = all[i];
      if (!b.role) continue;
      if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) return b.role;
    }
    return null;
  }

  function inOverlay(o, x, y) {
    if (!o) return false;
    var ow = o.size * DESIGN.w, oh = ow * o.ih / o.iw;
    var a = -(o.rot || 0) * Math.PI / 180;
    var dx = x - o.cx * DESIGN.w, dy = y - o.cy * DESIGN.h;
    var lx = dx * Math.cos(a) - dy * Math.sin(a);
    var ly = dx * Math.sin(a) + dy * Math.cos(a);
    return Math.abs(lx) <= ow / 2 + 4 && Math.abs(ly) <= oh / 2 + 4;
  }

  function toClient(x, y) {
    var cr = $('#poster').getBoundingClientRect();
    var k = cr.width / DESIGN.w;
    return { x: cr.left + x * k, y: cr.top + y * k };
  }

  function dblAt(x, y) {
    var p = toClient(x, y);
    $('#poster').dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true, cancelable: true, clientX: p.x, clientY: p.y
    }));
  }

  function findBlankPoint(overlay) {
    var pts = [
      [DESIGN.w * 0.5, DESIGN.h * 0.03], [DESIGN.w * 0.03, DESIGN.h * 0.5],
      [DESIGN.w * 0.97, DESIGN.h * 0.5], [DESIGN.w * 0.5, DESIGN.h * 0.97],
      [DESIGN.w * 0.03, DESIGN.h * 0.03], [DESIGN.w * 0.97, DESIGN.h * 0.97]
    ];
    for (var gy = 1; gy < 14; gy++) {
      for (var gx = 1; gx < 12; gx++) pts.push([DESIGN.w * gx / 12, DESIGN.h * gy / 14]);
    }
    for (var i = 0; i < pts.length; i++) {
      if (hitRoleAt(pts[i][0], pts[i][1])) continue;
      if (inOverlay(overlay, pts[i][0], pts[i][1])) continue;
      return { x: pts[i][0], y: pts[i][1] };
    }
    return null;
  }

  /* ---------------- 用例：随机换一套 ---------------- */
  async function runShuffle() {
    await document.fonts.ready;
    await frames(3);
    var last = tplOn();
    for (var i = 0; i < 6; i++) {
      $('#btnShuffle').click();
      await sleep(70);
      var now = tplOn();
      ok(!!now && now !== last, '随机换一套 · 第 ' + (i + 1) + ' 次与上一次不同',
        last + ' → ' + now);
      var name = PL().TEMPLATES[now] ? PL().TEMPLATES[now].name : now;
      var t = $('#toast').textContent;
      ok(t.indexOf('已换到「' + name + '」') >= 0 && t.indexOf('可按 Ctrl+Z 撤销') >= 0,
        '随机换一套 · 第 ' + (i + 1) + ' 次提示含版式名与撤销提示', t);
      last = now;
    }
    ok($('#btnUndo').disabled === false, '随机换一套 · 操作可撤销');
  }

  async function runShuffleTone() {
    await document.fonts.ready;
    await frames(2);
    ok(await dropDataUrl(colorFixture('#ffffff'), 'white.png'), '明暗 · 近白底图已落图');
    await sleep(250);
    $('#btnShuffle').click();
    await sleep(90);
    ok(segOn('#toneSeg') === 'dark', '明暗 · 近白底图换一套后为深色文字', segOn('#toneSeg'));

    ok(await dropDataUrl(colorFixture('#0a0a0a'), 'black.png'), '明暗 · 近黑底图已落图');
    await sleep(250);
    $('#btnShuffle').click();
    await sleep(90);
    ok(segOn('#toneSeg') === 'light', '明暗 · 近黑底图换一套后为亮色文字', segOn('#toneSeg'));

    $('#btnClearImg').click();
    await sleep(250);
    var before = segOn('#toneSeg');
    $('#btnShuffle').click();
    await sleep(90);
    ok(segOn('#toneSeg') === before, '明暗 · 无底图时保持当前明暗',
      before + ' → ' + segOn('#toneSeg'));
  }

  /* ---------------- 用例：智能建议 ---------------- */
  async function runAdvice() {
    await document.fonts.ready;
    await frames(3);
    var start = tplOn();

    $('#btnAdvice').click();
    await sleep(180);
    ok($('#advPanel').hidden === false, '智能建议 · 面板已打开');
    var cards = advCards();
    ok(cards.length === 3, '智能建议 · 生成 3 张卡片', cards.length);
    ok($$('#advCards .advCard.sel').length === 0, '智能建议 · 打开后没有高亮卡片');
    ok(tplOn() === start, '智能建议 · 打开不改变版式', tplOn());

    cards[0].click();
    await sleep(120);
    ok(cards[0].classList.contains('sel'), '智能建议 · 单击卡片高亮');
    ok($$('#advCards .advCard.sel').length === 1, '智能建议 · 同时只有一张高亮');
    ok(tplOn() === start, '智能建议 · 单击不改变版式', tplOn());
    ok($('#advPanel').hidden === false, '智能建议 · 单击后面板仍打开');

    var want = advCardId(cards[0]);
    ok(!!want, '智能建议 · 卡片版式名可映射到模板', want || 'none');
    cards[0].querySelector('.advApply').click();
    await settle();
    ok($('#advPanel').hidden === true, '智能建议 · 点「应用这套」后关闭');
    ok(tplOn() === want, '智能建议 · 应用后版式为所选卡片', tplOn() + ' / 期望 ' + want);
    ok(/已应用建议/.test($('#toast').textContent), '智能建议 · 应用提示', $('#toast').textContent);
    ok($('#btnUndo').disabled === false, '智能建议 · 应用后可撤销');

    $('#btnAdvice').click();
    await sleep(150);
    ok($('#advPanel').hidden === false, '智能建议 · 可再次打开');
    document.dispatchEvent(keyEvent('Escape'));
    await sleep(120);
    ok($('#advPanel').hidden === true, '智能建议 · Esc 可关闭');

    $('#btnAdvice').click();
    await sleep(150);
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await sleep(120);
    ok($('#advPanel').hidden === true, '智能建议 · 点面板外可关闭');
  }

  async function runAdviceNoImg() {
    await document.fonts.ready;
    await frames(3);
    ok($('#dropFilled').hidden === true, '无底图 · 起点确实没有底图');
    $('#btnAdvice').click();
    await sleep(200);
    var cards = advCards();
    ok(cards.length === 3, '无底图 · 生成 3 张卡片', cards.length);
    var whys = cards.map(function (c) {
      var w = c.querySelector('.advWhy');
      return w ? w.textContent : '';
    });
    ok(whys.every(function (t) { return t.length > 0; }),
      '无底图 · 卡片仍有匹配理由', whys.join(' | '));
    ok(whys.every(function (t) { return !/底图|纹理|偏亮|偏暗/.test(t); }),
      '无底图 · 理由不含明暗 / 纹理描述', whys.join(' | '));
    var badges = cards.map(function (c) {
      var b = c.querySelector('.advBadge');
      return b ? b.textContent.trim() : '';
    });
    ok(badges.every(function (t) { return t === '不含装饰'; }),
      '有装饰贴图 · 每张卡片标注「不含装饰」', badges.join(' | '));
  }

  /* ---------------- 用例：复位作用域 ---------------- */
  async function runResetScope() {
    await document.fonts.ready;
    await frames(3);
    ok($('#btnResetLayout').textContent.trim() === '恢复默认版式与画幅',
      '复位 · 「恢复默认版式与画幅」文案', $('#btnResetLayout').textContent.trim());
    ok($('#btnResetPos').textContent.trim() === '位置归零',
      '复位 · 「位置归零」文案', $('#btnResetPos').textContent.trim());
    ok($('#btnResetAll').textContent.trim() === '清除文字微调',
      '复位 · 「清除文字微调」文案', $('#btnResetAll').textContent.trim());

    var st0 = null;
    try { st0 = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(!!st0 && st0.layout === 'festg', '复位 · 起点为节日版式', st0 ? st0.layout : 'none');

    $('#btnResetLayout').click();
    await settle();
    ok(tplOn() === 'paper', '复位 · 版式回到素纸竖题', tplOn());
    ok(parseFloat($('#n-w').value) === 1080 && parseFloat($('#n-h').value) === 1440,
      '复位 · 画幅回到 1080×1440', $('#n-w').value + '×' + $('#n-h').value);
    var rp = $('#ratioPills button.on');
    ok(rp && rp.dataset.ratio === '3:4', '复位 · 比例标签回到 3:4', rp ? rp.dataset.ratio : 'none');
    ok(/可按 Ctrl\+Z 撤销/.test($('#toast').textContent), '复位 · toast 含撤销提示',
      $('#toast').textContent);
    var st1 = null;
    try { st1 = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    eq('复位 · 文案保留', st1.content, st0.content);
    ok(st1.imgData === st0.imgData, '复位 · 底图保留');
    eq('复位 · 装饰贴图保留', st1.overlays, st0.overlays);
    ok(!st1.style.pos || Object.keys(st1.style.pos).length === 0, '复位 · 文字位移已清除');
    ok(st1.style.font === 'editorial', '复位 · 字体搭配回到默认', st1.style.font);

    $('#blockChips button[data-role="title"]').click();
    document.dispatchEvent(keyEvent('ArrowRight'));
    await sleep(120);
    ok(/^X \+1 px/.test($('#posVal').textContent), '复位 · 位移到 +1px', $('#posVal').textContent);
    $('#btnResetPos').click();
    await settle();
    ok($('#posVal').textContent === 'X 0 px · Y 0 px', '复位 · 位置归零', $('#posVal').textContent);
    ok(/位置已归零/.test($('#toast').textContent) && /可按 Ctrl\+Z 撤销/.test($('#toast').textContent),
      '复位 · 位置归零提示含撤销', $('#toast').textContent);

    var fontBefore = st1.style.font;
    $('#btnResetAll').click();
    await settle();
    ok(/已清除文字微调/.test($('#toast').textContent) &&
      /可按 Ctrl\+Z 撤销/.test($('#toast').textContent), '复位 · 清除文字微调提示',
      $('#toast').textContent);
    var st2 = null;
    try { st2 = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(!st2.style.blocks || Object.keys(st2.style.blocks).length === 0, '复位 · 分块字体颜色已清除');
    ok(!st2.style.pos || Object.keys(st2.style.pos).length === 0, '复位 · 位移已清除');
    ok(st2.style.font === fontBefore, '复位 · 清除文字微调不影响字体搭配', st2.style.font);
  }

  /* ---------------- 用例：双击 ---------------- */
  async function runDoubleClick() {
    await document.fonts.ready;
    await frames(3);
    var cv = $('#poster');
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    var ov = st && st.overlays && st.overlays[0];
    ok(!!ov && ov.rot === 12, '双击 · 起点有旋转 12° 的装饰', ov ? String(ov.rot) : 'none');

    /* 文字块双击 → 对应输入框 */
    var blocks = (cv.__blocks || []).filter(function (b) { return !!b.role; });
    var pick = null;
    for (var i = blocks.length - 1; i >= 0; i--) {
      var b = blocks[i];
      var x = b.x + b.w / 2, y = b.y + b.h / 2;
      if (inOverlay(ov, x, y)) continue;
      var role = hitRoleAt(x, y);
      if (role) { pick = { role: role, x: x, y: y }; break; }
    }
    ok(!!pick, '双击 · 找到可双击的文字块');
    if (pick) {
      dblAt(pick.x, pick.y);
      await sleep(120);
      var map = { kicker: 'f-kicker', title: 'f-title', sub: 'f-sub', body: 'f-body', footer: 'f-footer' };
      var want = map[pick.role];
      ok(document.activeElement && document.activeElement.id === want,
        '双击 · 焦点落在对应输入框', pick.role + ' → ' +
        (document.activeElement ? document.activeElement.id : 'none'));
    }

    /* 装饰双击 → 旋转归零 */
    dblAt(ov.cx * DESIGN.w, ov.cy * DESIGN.h);
    await settle();
    var st2 = null;
    try { st2 = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    ok(st2 && st2.overlays[0].rot === 0, '双击 · 装饰旋转归零',
      st2 ? String(st2.overlays[0].rot) : 'none');
    ok(/装饰旋转已归零/.test($('#toast').textContent), '双击 · 旋转归零有提示',
      $('#toast').textContent);

    /* 空白双击 → 不进入取景 */
    var blank = findBlankPoint(ov);
    ok(!!blank, '双击 · 找到空白点', blank ? Math.round(blank.x) + ',' + Math.round(blank.y) : 'none');
    if (blank) {
      dblAt(blank.x, blank.y);
      await sleep(180);
      ok(!/底图取景中/.test($('#toast').textContent), '双击 · 空白双击不进入取景',
        $('#toast').textContent);
      ok($$('#ovl .bgSel').length === 0, '双击 · 没有出现取景选框');
    }
  }

  /* ---------------- 用例：文案计数 ---------------- */
  async function runCopyCount() {
    await document.fonts.ready;
    await frames(2);
    var ta = $('#f-title'), out = $('#c-title');
    ta.focus();
    ta.value = '字'.repeat(60);
    fire(ta, 'input');
    await sleep(100);
    ok(out.textContent === '60 / 64', '计数 · 标题显示 60 / 64', out.textContent);
    ok(out.classList.contains('near'), '计数 · 达到 90% 时 near 状态为真');

    ta.value = '字'.repeat(30);
    fire(ta, 'input');
    await sleep(80);
    ok(out.textContent === '30 / 64' && !out.classList.contains('near'),
      '计数 · 30 / 64 时不带 near', out.textContent);

    ta.value = '字'.repeat(60);
    fire(ta, 'input');
    await sleep(80);
    var dt = new DataTransfer();
    dt.setData('text/plain', '字'.repeat(80));
    var pe = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    try { Object.defineProperty(pe, 'clipboardData', { value: dt }); } catch (e) {}
    ta.dispatchEvent(pe);
    var hit = await waitFor(function () {
      return /标题最多 64 字，已截断/.test($('#toast').textContent);
    }, 2500);
    ok(hit, '计数 · 粘贴 80 字出现截断提示', $('#toast').textContent);

    // 真实业务长文案：副标题 / 落款上限放宽，满额时明确提示而非静默吞字
    var sub = $('#f-sub'), subOut = $('#c-sub'), ft = $('#f-footer');
    eq('计数 · 副标题上限放宽到 80', sub.maxLength, 80);
    eq('计数 · 落款上限放宽到 80', ft.maxLength, 80);
    var longSub = '十座城市、六十位艺术家、一百二十件作品，在街巷与广场之间展开，邀请每一位路过的观者停下脚步重新观看。';
    sub.focus();
    sub.value = longSub;
    fire(sub, 'input');
    await sleep(80);
    eq('计数 · 50 字业务副标题完整保留', sub.value.length, 50);
    ok(subOut.textContent === '50 / 80' && !subOut.classList.contains('full'),
      '计数 · 业务副标题未触上限时不标 full', subOut.textContent);

    sub.value = '字'.repeat(80);
    fire(sub, 'input');
    await sleep(80);
    ok(subOut.classList.contains('full') && /已达上限/.test(subOut.textContent),
      '计数 · 满额时计数器显示已达上限', subOut.textContent);
    sub.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
    await sleep(60);
    ok(/副标题最多 80 字，已截断/.test($('#toast').textContent),
      '计数 · 满额继续输入出现截断提示', $('#toast').textContent);
  }

  /* ---------------- 用例：示例内容 ---------------- */
  async function runDemoContent() {
    await document.fonts.ready;
    await frames(3);
    ok(await waitFor(function () { return !$('#dropFilled').hidden; }, 4000),
      '示例内容 · 首屏示例底图已就绪');
    eq('示例内容 · 首屏默认标题', $('#f-title').value, '留白\n即是语言');
    eq('示例内容 · 首屏默认文字明暗', segOn('#toneSeg'), 'dark');
    eq('示例内容 · 首屏默认遮罩', segOn('#maskSeg'), 'none');
    eq('示例内容 · 首屏遮罩强度禁用', $('#s-mask').disabled, true);
    eq('示例内容 · 首屏遮罩说明可见', $('#maskNote').hidden, false);
    eq('示例内容 · 首屏底图种子固定', $('#thumb').src,
      PL().makeSample(12777, 900, 1100, 3));
    ok($('#demoBar').hidden === false, '示例内容 · 首次进入提示条可见');
    ok($('#demoTag').hidden === false, '示例内容 · 「示例内容」标记可见');
    ok($('#demoTag').textContent.trim() === '示例内容', '示例内容 · 标记文案正确',
      $('#demoTag').textContent.trim());

    $('#btnDemoClose').click();
    await sleep(100);
    ok($('#demoBar').hidden === true, '示例内容 · 点「知道了」收起提示条');
    ok($('#demoTag').hidden === false, '示例内容 · 收起提示条后标记仍在');

    var ta = $('#f-title');
    ta.focus();
    ta.value = '我第一次编辑';
    fire(ta, 'input');
    await sleep(120);
    ok($('#demoTag').hidden === true, '示例内容 · 首次编辑后标记消失');
    ok($('#demoBar').hidden === true, '示例内容 · 首次编辑后提示条保持收起');
  }

  /* ---------------- 用例：示例按钮种子覆盖全色相 ---------------- */
  async function runFixDemoHue() {
    await document.fonts.ready;
    await frames(2);
    /* 确定性 Math.random 序列：每个种子对应 rng(seed) 首值的一个 30° 色相分区 */
    var seeds = [1, 10648, 21296, 31944, 42592, 53239, 63887, 74535, 85183, 95830, 106478, 117126];
    var recorded = [];
    var maxSeed = 127772;
    var origRandom = Math.random;
    var origMake = PL().makeSample;
    PL().makeSample = function (seed, w, h, mood) {
      recorded.push(seed);
      return origMake.call(this, seed, w, h, mood);
    };
    try {
      for (var i = 0; i < seeds.length; i++) {
        (function (seed) {
          Math.random = function () { return (seed - 0.5) / maxSeed; };
        })(seeds[i]);
        $('#btnDemo').click();
        Math.random = origRandom;
      }
    } finally {
      Math.random = origRandom;
      PL().makeSample = origMake;
    }
    eq('示例色相 · 12 次点击都生成示例底图', recorded.length, 12);
    var buckets = {};
    for (var k = 0; k < recorded.length; k++) {
      var seed = recorded[k];
      ok(seed >= 1 && seed <= maxSeed, '示例色相 · 种子 #' + (k + 1) + ' 在完整色相周期内',
        String(seed));
      var s = (seed * 16807) % 2147483647;
      var hue = ((s - 1) / 2147483646) * 360;
      buckets[Math.floor(hue / 30) % 12] = 1;
    }
    eq('示例色相 · 12 个 30° 分区全部命中', Object.keys(buckets).length, 12);
    await settle();
  }

  /* ---------------- 用例：术语与单位 ---------------- */
  async function runTerms() {
    await document.fonts.ready;
    await frames(2);
    var h3s = $$('.panel .sec h3').map(function (h) { return h.textContent.trim(); });
    ok(h3s.indexOf('字号与间距') >= 0, '术语 · 字号区标题为「字号与间距」', h3s.join(' / '));
    ok(h3s.indexOf('版式元素') >= 0, '术语 · 版式元素区标题为「版式元素」', h3s.join(' / '));
    var sec = $('#elemList').closest('.sec');
    var hint = sec.querySelector('.secHead .hint');
    ok(!!hint && hint.textContent.trim() === '仅控制显示', '术语 · 版式元素提示为「仅控制显示」',
      hint ? hint.textContent.trim() : 'none');

    var lk = $('#btnLock');
    ok(lk.textContent.trim() === '锁定比例 开' && lk.getAttribute('aria-pressed') === 'true',
      '术语 · 默认「锁定比例 开」且 aria-pressed=true',
      lk.textContent.trim() + ' / ' + lk.getAttribute('aria-pressed'));
    lk.click();
    await sleep(100);
    ok(lk.textContent.trim() === '锁定比例 关' && lk.getAttribute('aria-pressed') === 'false',
      '术语 · 关闭后为「锁定比例 关」且 aria-pressed=false',
      lk.textContent.trim() + ' / ' + lk.getAttribute('aria-pressed'));
    lk.click();
    await sleep(100);
    ok(lk.textContent.trim() === '锁定比例 开' && lk.getAttribute('aria-pressed') === 'true',
      '术语 · 再次点击恢复为开',
      lk.textContent.trim() + ' / ' + lk.getAttribute('aria-pressed'));

    $('#blockChips button[data-role="title"]').click();
    document.dispatchEvent(keyEvent('ArrowRight'));
    await sleep(120);
    ok($('#posVal').textContent === 'X +1 px · Y 0 px', '术语 · 方向键后显示 X +1 px',
      $('#posVal').textContent);
    document.dispatchEvent(keyEvent('ArrowDown'));
    await sleep(120);
    ok($('#posVal').textContent === 'X +1 px · Y +1 px', '术语 · 纵向同样带正负号与 px',
      $('#posVal').textContent);
    $('#btnResetPos').click();
    await settle();
    ok($('#posVal').textContent === 'X 0 px · Y 0 px', '术语 · 位置归零显示 X 0 px · Y 0 px',
      $('#posVal').textContent);
  }

  /* ---------------- 用例：印章行 ---------------- */
  async function runSealRow() {
    await document.fonts.ready;
    await frames(2);
    function sealRow() {
      return $$('#elemList .elemRow').filter(function (r) {
        var n = r.querySelector('.elemName');
        return n && n.textContent.trim() === '印章';
      })[0];
    }
    var row = sealRow();
    ok(!!row, '印章行 · 设置区存在印章行');
    ok(!!row && row.classList.contains('disabled'), '印章行 · 非节日版式置灰');
    var note = row ? row.querySelector('.elemNote') : null;
    ok(!!note && note.textContent.trim() === '当前版式没有印章',
      '印章行 · 说明「当前版式没有印章」', note ? note.textContent.trim() : 'none');
    ok(!row.querySelector('button'), '印章行 · 置灰时不提供开关按钮');

    document.querySelector('.tpl[data-id="festv"]').click();
    await settle();
    row = sealRow();
    ok(!!row && !row.classList.contains('disabled'), '印章行 · 节日版式下可用');
    var btn = row ? row.querySelector('button') : null;
    ok(!!btn && btn.textContent.trim() === '隐藏', '印章行 · 默认按钮为「隐藏」',
      btn ? btn.textContent.trim() : 'none');
    if (btn) {
      btn.click();
      await settle();
      row = sealRow();
      var btn2 = row ? row.querySelector('button') : null;
      ok(!!btn2 && btn2.textContent.trim() === '显示', '印章行 · 隐藏后按钮变为「显示」',
        btn2 ? btn2.textContent.trim() : 'none');
      ok(!!row && row.classList.contains('off'), '印章行 · 行状态标记为关闭');
      ok(/已隐藏印章/.test($('#toast').textContent), '印章行 · 隐藏提示正确',
        $('#toast').textContent);
    }
  }

  /* =====================================================================
   * 3B：可访问性（标题折叠 / 可访问名称 / toast 播报 / 切换态 / 焦点环 / 位置占位）
   * ===================================================================== */

  var UI_KEY = 'posterlab.ui.v1';

  function pressKey(el, key) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true }));
  }

  function visibleEl(el) {
    if (!el.getClientRects().length) return false;
    var st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  }

  function stripCounts(node) {
    var c = node.cloneNode(true);
    c.querySelectorAll('em, output, input, select, textarea').forEach(function (n) { n.remove(); });
    return c.textContent.replace(/\s+/g, ' ').trim();
  }

  /* 简化版可访问名称：aria-label → labelledby → label[for] → 包裹 label → title → 文本 → placeholder */
  function accName(el) {
    var al = (el.getAttribute('aria-label') || '').trim();
    if (al) return al;
    var lb = (el.getAttribute('aria-labelledby') || '').trim();
    if (lb) {
      return lb.split(/\s+/).map(function (id) {
        var n = document.getElementById(id);
        return n ? n.textContent.trim() : '';
      }).join(' ').trim();
    }
    if (el.id) {
      var lf = document.querySelector('label[for="' + el.id + '"]');
      if (lf) return stripCounts(lf);
    }
    var lp = el.closest('label');
    if (lp) return stripCounts(lp);
    if ((el.title || '').trim()) return el.title.trim();
    var txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt) return txt;
    return (el.getAttribute('placeholder') || '').trim();
  }

  function pressedState(sel) {
    return $$(sel).map(function (b) {
      return { el: b, on: b.classList.contains('on'), aria: b.getAttribute('aria-pressed') };
    });
  }

  function ariaPressedOf(el) { return el ? el.getAttribute('aria-pressed') : null; }

  /* ---------------- 用例：标题折叠 ---------------- */
  async function runSections() {
    await document.fonts.ready;
    await frames(2);
    var heads = $$('.secHead');
    ok(heads.length >= 8, '折叠 · 找到所有分区标题', String(heads.length));

    var badRole = [], badTab = [], badAria = [];
    heads.forEach(function (h) {
      var name = (h.querySelector('h3') || {}).textContent || '?';
      if (h.getAttribute('role') !== 'button') badRole.push(name);
      if (h.tabIndex !== 0) badTab.push(name + '=' + h.tabIndex);
      var a = h.getAttribute('aria-expanded');
      if (a !== 'true' && a !== 'false') badAria.push(name + '=' + a);
    });
    ok(badRole.length === 0, '折叠 · 每个 .secHead 都有 role=button', badRole.join(' / '));
    ok(badTab.length === 0, '折叠 · 每个 .secHead 的 tabIndex 都是 0', badTab.join(' / '));
    ok(badAria.length === 0, '折叠 · aria-expanded 只会是 true / false', badAria.join(' / '));

    var head = heads.filter(function (h) {
      var n = h.querySelector('h3');
      return n && n.textContent.trim() === '字号与间距';
    })[0];
    ok(!!head, '折叠 · 找到「字号与间距」分区');
    var sec = head.closest('.sec');
    var name = '字号与间距';
    var folded0 = sec.classList.contains('folded');
    ok(head.getAttribute('aria-expanded') === String(!folded0),
      '折叠 · 初始 aria-expanded 与折叠态一致', head.getAttribute('aria-expanded'));

    head.focus();
    ok(document.activeElement === head, '折叠 · 标题可获得焦点');
    pressKey(head, 'Enter');
    await sleep(120);
    var folded1 = sec.classList.contains('folded');
    ok(folded1 !== folded0, '折叠 · Enter 切换折叠状态', folded0 + ' → ' + folded1);
    ok(head.getAttribute('aria-expanded') === String(!folded1),
      '折叠 · Enter 后 aria-expanded 同步', head.getAttribute('aria-expanded'));
    ok(document.activeElement === head, '折叠 · Enter 后焦点保持在同一标题');
    var ui1 = null;
    try { ui1 = JSON.parse(localStorage.getItem(UI_KEY)); } catch (e) {}
    var in1 = !!(ui1 && Array.isArray(ui1.folded) && ui1.folded.indexOf(name) >= 0);
    ok(in1 === folded1, '折叠 · Enter 后折叠状态写回 posterlab.ui.v1',
      JSON.stringify(ui1 && ui1.folded));

    pressKey(head, ' ');
    await sleep(120);
    var folded2 = sec.classList.contains('folded');
    ok(folded2 === folded0, '折叠 · Space 切换回初始状态', folded0 + ' → ' + folded2);
    ok(head.getAttribute('aria-expanded') === String(!folded2),
      '折叠 · Space 后 aria-expanded 同步', head.getAttribute('aria-expanded'));
    ok(document.activeElement === head, '折叠 · Space 后焦点仍在标题');
    var ui2 = null;
    try { ui2 = JSON.parse(localStorage.getItem(UI_KEY)); } catch (e) {}
    var in2 = !!(ui2 && Array.isArray(ui2.folded) && ui2.folded.indexOf(name) >= 0);
    ok(in2 === folded2, '折叠 · Space 后折叠状态写回 posterlab.ui.v1',
      JSON.stringify(ui2 && ui2.folded));
  }

  /* ---------------- 用例：可访问名称 ---------------- */
  async function runNames() {
    await document.fonts.ready;
    await frames(2);
    var sel = 'a[href], button, input:not([type="hidden"]):not([type="file"]), select, textarea, [tabindex]:not([tabindex="-1"])';
    var empties = [];
    $$(sel).forEach(function (el) {
      if (el.disabled || !visibleEl(el)) return;
      if (el.getAttribute('aria-hidden') === 'true') return;
      var n = accName(el);
      if (!n) empties.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
        (el.className ? '.' + String(el.className).split(' ')[0] : ''));
    });
    ok(empties.length === 0, '名称 · 可见可聚焦控件没有空可访问名称', empties.join(' / '));

    var wants = [
      ['#s-title', '标题字号'], ['#n-title', '标题字号'],
      ['#s-lh', '行高'], ['#s-ls', '字距'], ['#s-pad', '留白边距'],
      ['#s-mask', '遮罩强度'],
      ['#s-bgScale', '底图缩放'], ['#n-bgScale', '底图缩放'],
      ['#n-w', '画布宽度（px）'], ['#n-h', '画布高度（px）'],
      ['#b-font', '字体']
    ];
    var mism = [];
    wants.forEach(function (w) {
      var el = $(w[0]);
      var got = el ? el.getAttribute('aria-label') : null;
      if (got !== w[1]) mism.push(w[0] + '=' + got + '（期望 ' + w[1] + '）');
    });
    ok(mism.length === 0, '名称 · 滑杆 / 数字框 / 下拉与界面术语一致', mism.join(' / '));

    ok(accName($('#f-title')) === '标题', '名称 · 标题文本域的可访问名称为「标题」',
      accName($('#f-title')));
    ok(accName($('#f-kicker')) === '眉标', '名称 · 眉标输入框的可访问名称为「眉标」',
      accName($('#f-kicker')));
  }

  /* ---------------- 用例：toast 播报 ---------------- */
  async function runToastA11y() {
    await document.fonts.ready;
    await frames(2);
    var t = $('#toast');
    ok(t.getAttribute('role') === 'status', '播报 · toast 的 role=status', t.getAttribute('role'));
    ok(t.getAttribute('aria-live') === 'polite', '播报 · 初始 aria-live=polite',
      t.getAttribute('aria-live'));
    ok(t.getAttribute('aria-atomic') === 'true', '播报 · aria-atomic=true',
      t.getAttribute('aria-atomic'));

    $('#btnShuffle').click();
    await sleep(100);
    ok(t.getAttribute('aria-live') === 'polite', '播报 · 普通提示保持 polite',
      t.getAttribute('aria-live'));

    var file = new File(['not image'], 'note.txt', { type: 'text/plain' });
    var dt = new DataTransfer();
    dt.items.add(file);
    var r = document.querySelector('.canvasWrap').getBoundingClientRect();
    document.dispatchEvent(dragEvent('drop', dt, r.left + r.width / 2, r.top + r.height / 2));
    await sleep(150);
    ok(/只支持/.test(t.textContent), '播报 · 非图片拖入仍给出提示', t.textContent);
    ok(t.getAttribute('aria-live') === 'assertive', '播报 · 非图片拖入改用 assertive 播报',
      t.getAttribute('aria-live'));

    $('#btnShuffle').click();
    await sleep(100);
    ok(t.getAttribute('aria-live') === 'polite', '播报 · 下一条普通提示恢复 polite',
      t.getAttribute('aria-live'));
  }

  /* ---------------- 用例：切换态 aria-pressed ---------------- */
  async function runPressed() {
    await document.fonts.ready;
    await frames(3);

    function onlyOn(sel) {
      var list = pressedState(sel);
      var on = list.filter(function (x) { return x.on; });
      var ariaOn = list.filter(function (x) { return x.aria === 'true'; });
      return { list: list, on: on, ariaOn: ariaOn };
    }

    var r0 = onlyOn('#ratioPills button');
    ok(r0.on.length === 1 && r0.ariaOn.length === 1 && r0.ariaOn[0].el === r0.on[0].el,
      '切换态 · 比例按钮选中态与 aria-pressed 同步',
      'on=' + r0.on.length + ' aria=' + r0.ariaOn.length);
    $('#ratioPills button[data-ratio="3:4"]').click();
    await settle();
    var r1 = onlyOn('#ratioPills button');
    ok(r1.ariaOn.length === 1 && r1.ariaOn[0].el.dataset.ratio === '3:4',
      '切换态 · 切到 3:4 后只有它 aria-pressed=true',
      r1.ariaOn.map(function (x) { return x.el.dataset.ratio; }).join(','));

    var t0 = onlyOn('#tplGrid .tpl');
    ok(t0.on.length === 1 && t0.ariaOn.length === 1 && t0.ariaOn[0].el === t0.on[0].el,
      '切换态 · 版式卡选中态与 aria-pressed 同步',
      'on=' + t0.on.length + ' aria=' + t0.ariaOn.length);
    document.querySelector('#tplGrid .tpl[data-id="minimal"]').click();
    await settle();
    var t1 = onlyOn('#tplGrid .tpl');
    ok(t1.ariaOn.length === 1 && t1.ariaOn[0].el.dataset.id === 'minimal',
      '切换态 · 切到极简留白后只有它 aria-pressed=true',
      t1.ariaOn.map(function (x) { return x.el.dataset.id; }).join(','));

    var chip = $('#blockChips button[data-role="title"]');
    chip.click();
    await settle();
    ok(ariaPressedOf($('#blockChips button[data-role="title"]')) === 'true',
      '切换态 · 选中标题角色按钮 aria-pressed=true');
    $('#blockChips button[data-role="sub"]').click();
    await settle();
    ok(ariaPressedOf($('#blockChips button[data-role="title"]')) === 'false' &&
      ariaPressedOf($('#blockChips button[data-role="sub"]')) === 'true',
      '切换态 · 改选副标题后角色按钮状态互斥');

    function segClick(segSel, idx) {
      var btns = $$(segSel + ' button');
      btns[idx].click();
      return btns[idx];
    }
    var fb = segClick('#fontSeg', 1);
    await settle();
    var fs = pressedState('#fontSeg button');
    ok(fb.getAttribute('aria-pressed') === 'true' &&
      fs.filter(function (x) { return x.aria === 'true'; }).length === 1,
      '切换态 · 字体搭配分段 aria-pressed 同步',
      fs.map(function (x) { return x.aria; }).join(','));

    var mb = segClick('#maskSeg', 1);
    await settle();
    ok(ariaPressedOf(mb) === 'true' && mb.classList.contains('on'),
      '切换态 · 遮罩分段 aria-pressed 同步', ariaPressedOf(mb));

    var tb = segClick('#toneSeg', 0);
    await settle();
    ok(ariaPressedOf(tb) === 'true' && tb.classList.contains('on'),
      '切换态 · 配色分段 aria-pressed 同步', ariaPressedOf(tb));

    $('#zIn').click();
    await sleep(120);
    ok(ariaPressedOf($('#zFit')) === 'false', '切换态 · 放大后「适应」aria-pressed=false',
      ariaPressedOf($('#zFit')));
    $('#zFit').click();
    await sleep(120);
    ok(ariaPressedOf($('#zFit')) === 'true', '切换态 · 点「适应」后 aria-pressed=true',
      ariaPressedOf($('#zFit')));

    document.querySelector('#tplGrid .tpl[data-id="festv"]').click();
    await settle();
    var rowOf = function (label) {
      return $$('#elemList .elemRow').filter(function (r) {
        var n = r.querySelector('.elemName');
        return n && n.textContent.trim() === label;
      })[0];
    };
    var sealBtn = rowOf('印章').querySelector('.elemBtn');
    ok(ariaPressedOf(sealBtn) === 'true', '切换态 · 印章按钮默认 aria-pressed=true',
      ariaPressedOf(sealBtn));
    sealBtn.click();
    await settle();
    sealBtn = rowOf('印章').querySelector('.elemBtn');
    ok(ariaPressedOf(sealBtn) === 'false', '切换态 · 隐藏印章后 aria-pressed=false',
      ariaPressedOf(sealBtn));

    var decorBtn = rowOf('版式元素（框线 / 饰线）').querySelector('.elemBtn');
    ok(ariaPressedOf(decorBtn) === 'true', '切换态 · 框线按钮默认 aria-pressed=true',
      ariaPressedOf(decorBtn));
    decorBtn.click();
    await settle();
    decorBtn = rowOf('版式元素（框线 / 饰线）').querySelector('.elemBtn');
    ok(ariaPressedOf(decorBtn) === 'false', '切换态 · 隐藏框线后 aria-pressed=false',
      ariaPressedOf(decorBtn));

    var eye = $('#ovList .ovEye');
    ok(!!eye && ariaPressedOf(eye) === 'true', '切换态 · 装饰眼睛默认 aria-pressed=true',
      eye ? ariaPressedOf(eye) : 'none');
    eye.click();
    await settle();
    eye = $('#ovList .ovEye');
    ok(ariaPressedOf(eye) === 'false' && eye.textContent.trim() === '显示',
      '切换态 · 隐藏装饰后 aria-pressed=false 且按钮显示「显示」',
      ariaPressedOf(eye) + ' / ' + eye.textContent.trim());

    var bgBtn = $('#btnBgMove');
    ok(ariaPressedOf(bgBtn) === 'false', '切换态 · 取景按钮默认 aria-pressed=false',
      ariaPressedOf(bgBtn));
    bgBtn.click();
    await settle();
    ok(ariaPressedOf($('#btnBgMove')) === 'true' &&
      /调整中/.test($('#btnBgMove').textContent),
      '切换态 · 进入取景后 aria-pressed=true', ariaPressedOf($('#btnBgMove')));
    $('#btnBgMove').click();
    await settle();
    ok(ariaPressedOf($('#btnBgMove')) === 'false', '切换态 · 结束取景后 aria-pressed=false',
      ariaPressedOf($('#btnBgMove')));

    ok($('#btnUndo').getAttribute('aria-label') === '撤销', '切换态 · 撤销按钮有 aria-label',
      $('#btnUndo').getAttribute('aria-label'));
    ok($('#btnRedo').getAttribute('aria-label') === '重做', '切换态 · 重做按钮有 aria-label',
      $('#btnRedo').getAttribute('aria-label'));
    ok($('#ovList .ovDel').getAttribute('aria-label') === '删除装饰',
      '切换态 · 装饰删除按钮有「删除装饰」名称',
      $('#ovList .ovDel').getAttribute('aria-label'));
  }

  /* ---------------- 用例：焦点可见 ---------------- */
  async function runFocusRing() {
    await document.fonts.ready;
    await frames(2);
    var t = $('#f-title');
    t.focus();
    await sleep(80);
    var tm = t.matches(':focus-visible');
    var to = getComputedStyle(t);
    ok(tm || parseFloat(to.outlineWidth) > 0,
      '焦点 · #f-title 聚焦时匹配 :focus-visible 或有可见 outline',
      'matches=' + tm + ' outline=' + to.outlineWidth + ' ' + to.outlineStyle);

    var head = $$('.secHead')[0];
    head.focus();
    await sleep(80);
    var hm = head.matches(':focus-visible');
    var ho = getComputedStyle(head);
    ok(hm || parseFloat(ho.outlineWidth) > 0,
      '焦点 · .secHead 聚焦时匹配 :focus-visible 或有可见 outline',
      'matches=' + hm + ' outline=' + ho.outlineWidth + ' ' + ho.outlineStyle);
    ok(parseFloat(ho.outlineWidth) >= 2 && ho.outlineStyle !== 'none',
      '焦点 · .secHead 聚焦时计算出的 outline 可见',
      ho.outlineWidth + ' ' + ho.outlineStyle + ' ' + ho.outlineColor);
  }

  /* ---------------- 用例：位置占位 ---------------- */
  async function runPosPlaceholder() {
    await document.fonts.ready;
    await frames(2);
    var pv = $('#posVal');
    ok(pv.textContent === 'X 0 px · Y 0 px', '位置 · 初始占位为 X 0 px · Y 0 px',
      pv.textContent);
    ok($('#blockBox').hidden === true, '位置 · 未选中文字块时面板隐藏');
    $('#blockChips button[data-role="title"]').click();
    await settle();
    ok($('#blockBox').hidden === false, '位置 · 选中后显示文字微调面板');
    ok(pv.textContent === 'X 0 px · Y 0 px', '位置 · 选中文字块后仍显示 0 位移',
      pv.textContent);
  }

  /* =====================================================================
   * P2：文案 / 遮罩禁用 / 文件格式 / 多选限制 / 缩放平移 / 对比度 / 网格 / 空态 / 量程
   * ===================================================================== */

  function parseRgb(s) {
    var m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    var p = m[1].split(',').map(function (v) { return parseFloat(v); });
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }

  function relLum(c) {
    var v = [c.r, c.g, c.b].map(function (x) {
      x = x / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }

  function contrastRatio(a, b) {
    var l1 = relLum(a), l2 = relLum(b);
    if (l1 < l2) { var t = l1; l1 = l2; l2 = t; }
    return (l1 + 0.05) / (l2 + 0.05);
  }

  /* 逐级向上找第一个不透明背景色（面板 / body） */
  function effBg(el) {
    var n = el;
    while (n && n.nodeType === 1) {
      var c = parseRgb(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.05) return c;
      n = n.parentElement;
    }
    return { r: 10, g: 11, b: 14, a: 1 };
  }

  function maskBtn(val) {
    return $$('#maskSeg button').filter(function (b) { return b.dataset.val === val; })[0];
  }

  /* ---------------- 用例：P2 取景文案 ---------------- */
  async function runP2Copy() {
    await document.fonts.ready;
    await frames(3);
    var btn = $('#btnBgMove');
    ok(btn.textContent.trim() === '调整底图位置', 'P2 文案 · 取景按钮为「调整底图位置」',
      btn.textContent.trim());
    ok((btn.getAttribute('title') || '') === '', 'P2 文案 · 取景按钮静态 title 为空',
      JSON.stringify(btn.getAttribute('title')));
    var tip = document.querySelector('#bgTool .miniTip');
    var txt = tip ? tip.textContent.trim() : '';
    var sents = txt.split('。').map(function (s) { return s.trim(); }).filter(Boolean);
    ok(sents.length === 3, 'P2 文案 · 取景说明恰好 3 句',
      sents.length + ' 句：' + txt);
    var all = document.body.textContent;
    ok(!/出血/.test(all), 'P2 文案 · 全文不再出现「出血」');
    ok(!/柔化/.test(all), 'P2 文案 · 全文不再出现「柔化」');
  }

  /* ---------------- 用例：P2 遮罩强度禁用 ---------------- */
  async function runP2Mask() {
    await document.fonts.ready;
    await frames(2);
    var s = $('#s-mask'), note = $('#maskNote');
    maskBtn('none').click();
    await settle();
    ok(s.disabled === true, 'P2 遮罩 · 选「无」后强度滑杆禁用');
    ok(s.title === '当前遮罩方式不使用强度', 'P2 遮罩 · 「无」的禁用原因 title 正确', s.title);
    ok(note.hidden === false && note.textContent.trim() === '当前遮罩方式不使用强度',
      'P2 遮罩 · 「无」显示原因说明', note.textContent.trim());

    maskBtn('blur').click();
    await settle();
    ok(s.disabled === true, 'P2 遮罩 · 选「磨砂虚化」后强度滑杆禁用');
    ok(note.hidden === false && note.textContent.trim() === '当前遮罩方式不使用强度',
      'P2 遮罩 · 「磨砂虚化」显示原因说明', note.textContent.trim());

    maskBtn('bottom').click();
    await settle();
    ok(s.disabled === false, 'P2 遮罩 · 选「底部色带」后强度滑杆恢复可用');
    ok(s.title === '', 'P2 遮罩 · 可用时清除禁用原因 title', JSON.stringify(s.title));
    ok(note.hidden === true, 'P2 遮罩 · 可用时隐藏原因说明');

    var h3s = $$('.panel .sec h3').map(function (h) { return h.textContent.trim(); });
    ok(h3s.indexOf('底图遮罩与质感') >= 0, 'P2 遮罩 · 分组名为「底图遮罩与质感」', h3s.join(' / '));
    ok(h3s.indexOf('文字颜色') >= 0, 'P2 遮罩 · 分组名为「文字颜色」', h3s.join(' / '));
  }

  /* ---------------- 用例：P2 文件格式与替换入口 ---------------- */
  async function runP2Files() {
    await document.fonts.ready;
    await frames(3);
    var accept = 'image/jpeg,image/png,image/webp';
    ok($('#fileInput').getAttribute('accept') === accept, 'P2 文件 · 底图 input accept 正确',
      $('#fileInput').getAttribute('accept'));
    ok($('#ovInput').getAttribute('accept') === accept, 'P2 文件 · 装饰 input accept 正确',
      $('#ovInput').getAttribute('accept'));

    var n0 = null;
    try { n0 = JSON.parse(localStorage.getItem(KEY)).overlays.length; } catch (e) {}

    /* 按需求把非图片拖到装饰区：期望出现装饰专用提示 */
    var dt = new DataTransfer();
    dt.items.add(new File(['x'], 'note.txt', { type: 'text/plain' }));
    var ov = $('#ovList');
    var r = ov.getBoundingClientRect();
    ov.dispatchEvent(dragEvent('drop', dt, r.left + 12, r.top + 12));
    await sleep(250);
    var dropToast = $('#toast').textContent;
    var n1 = null;
    try { n1 = JSON.parse(localStorage.getItem(KEY)).overlays.length; } catch (e) {}
    ok(/装饰只支持 JPG \/ PNG \/ WebP 图片/.test(dropToast),
      'P2 文件 · 拖入非图片到装饰区给出装饰专用提示', dropToast);
    ok(n1 === n0, 'P2 文件 · 拖入非图片不新增装饰', n0 + ' → ' + n1);

    /* 走装饰文件选择器时同样拒绝非图片 */
    var dt2 = new DataTransfer();
    dt2.items.add(new File(['y'], 'other.txt', { type: 'text/plain' }));
    var inp = $('#ovInput');
    var assigned = false;
    try { inp.files = dt2.files; assigned = true; } catch (e) {}
    if (assigned) {
      fire(inp, 'change');
      await sleep(250);
      ok(/装饰只支持 JPG \/ PNG \/ WebP 图片/.test($('#toast').textContent),
        'P2 文件 · 装饰选择器拒绝非图片', $('#toast').textContent);
      var n2 = null;
      try { n2 = JSON.parse(localStorage.getItem(KEY)).overlays.length; } catch (e) {}
      ok(n2 === n0, 'P2 文件 · 选择器拒绝后装饰数量不变', n0 + ' → ' + n2);
    } else {
      ok(false, 'P2 文件 · 装饰选择器拒绝非图片', '环境不允许设置 input.files');
      ok(false, 'P2 文件 · 选择器拒绝后装饰数量不变', '未执行');
    }

    /* 拖入图片到装饰区应新增装饰，且不被全局底图 drop 接走 */
    var deco = await dataUrlToFile(dragFixture(), 'deco.png', 'image/png');
    var dt3 = new DataTransfer();
    dt3.items.add(deco);
    var before = null, img0 = '';
    try {
      var st0 = JSON.parse(localStorage.getItem(KEY));
      before = st0.overlays.length;
      img0 = fpStr(st0.imgData || '');
    } catch (e) {}
    ov.dispatchEvent(dragEvent('drop', dt3, r.left + 12, r.top + 12));
    var grew = await waitFor(function () {
      try { return JSON.parse(localStorage.getItem(KEY)).overlays.length === before + 1; }
      catch (e) { return false; }
    }, 7000);
    ok(grew, 'P2 文件 · 拖入图片到装饰区新增装饰',
      before + ' → ' + (function () {
        try { return JSON.parse(localStorage.getItem(KEY)).overlays.length; } catch (e) { return '?'; }
      })());
    ok(/已添加装饰/.test($('#toast').textContent), 'P2 文件 · 新增装饰有提示',
      $('#toast').textContent);
    var img1 = '';
    try { img1 = fpStr(JSON.parse(localStorage.getItem(KEY)).imgData || ''); } catch (e) {}
    ok(img1 === img0, 'P2 文件 · 装饰拖入没有替换底图');

    /* 缩略图只预览，换图必须点「更换图片」 */
    var clicks = 0;
    var fi = $('#fileInput');
    fi.click = function () { clicks++; };
    $('#thumb').click();
    await sleep(80);
    ok(clicks === 0, 'P2 文件 · 点缩略图不触发换图', 'click=' + clicks);
    $('#dropFilled').click();
    await sleep(80);
    ok(clicks === 0, 'P2 文件 · 点底图区空白也不触发换图', 'click=' + clicks);
    $('#btnReplace').click();
    await sleep(80);
    ok(clicks === 1, 'P2 文件 · 点「更换图片」才触发选择器', 'click=' + clicks);
  }

  /* ---------------- 用例：P2 多选限制 ---------------- */
  async function runP2Multi() {
    await document.fonts.ready;
    await frames(3);
    var eye = $('#ovList .ovEye');
    ok(!!eye && eye.textContent.trim() === '隐藏', 'P2 多选 · 装饰眼睛文案为「隐藏」',
      eye ? eye.textContent.trim() : 'none');
    ok(ariaPressedOf(eye) === 'true' && eye.getAttribute('aria-label') === '隐藏装饰',
      'P2 多选 · 装饰眼睛默认 aria-pressed / aria-label 正确',
      ariaPressedOf(eye) + ' / ' + (eye ? eye.getAttribute('aria-label') : 'none'));
    eye.click();
    await settle();
    eye = $('#ovList .ovEye');
    ok(eye.textContent.trim() === '显示' && ariaPressedOf(eye) === 'false' &&
      eye.getAttribute('aria-label') === '显示装饰',
      'P2 多选 · 隐藏后文案与 aria 同步',
      eye.textContent.trim() + ' / ' + ariaPressedOf(eye) + ' / ' + eye.getAttribute('aria-label'));
    eye.click();
    await settle();

    var note = $('#multiNote');
    $('#blockChips button[data-role="title"]').click();
    await settle();
    ok(note.hidden === true, 'P2 多选 · 单选时不显示多选提示');
    ok($('#s-bsize').disabled === false && $('#n-bsize').disabled === false,
      'P2 多选 · 单选时字号可调');

    $('#blockChips button[data-role="sub"]').dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
    await settle();
    ok(note.hidden === false && note.textContent.trim() === '多选时不可改字号，请单选',
      'P2 多选 · 多选时显示「多选时不可改字号，请单选」', note.textContent.trim());
    ok($('#s-bsize').disabled === true && $('#n-bsize').disabled === true,
      'P2 多选 · 多选时字号滑杆与数字框都禁用');
    ok($('#s-bsize').title === '多选时请单选调整字号' &&
      $('#n-bsize').title === '多选时请单选调整字号',
      'P2 多选 · 禁用时 title 说明原因', $('#s-bsize').title);

    $('#blockChips button[data-role="title"]').click();
    await settle();
    ok(note.hidden === true && $('#s-bsize').disabled === false &&
      $('#n-bsize').disabled === false, 'P2 多选 · 回到单选后恢复可调');
  }

  /* ---------------- 用例：P2 缩放条与平移 ---------------- */
  async function runP2Zoom() {
    await document.fonts.ready;
    await frames(2);
    var sc = $('#stageScroll');
    ok(!!sc, 'P2 缩放 · 存在 #stageScroll 内层滚动视口');
    var bar = document.querySelector('.stageBar');

    var i = 0;
    while (i < 7 && sc.scrollWidth <= sc.clientWidth + 240) {
      $('#zIn').click();
      await sleep(180);
      i++;
    }
    ok(sc.scrollWidth > sc.clientWidth + 240, 'P2 缩放 · 放大后出现可滚动范围',
      sc.scrollWidth + ' / ' + sc.clientWidth);

    var b0 = bar.getBoundingClientRect();
    sc.scrollLeft = 120;
    sc.scrollTop = 150;
    await sleep(100);
    ok(sc.scrollLeft > 0 || sc.scrollTop > 0, 'P2 缩放 · 舞台滚动生效',
      sc.scrollLeft + ',' + sc.scrollTop);
    var b1 = bar.getBoundingClientRect();
    ok(Math.abs(b1.left - b0.left) < 1 && Math.abs(b1.top - b0.top) < 1,
      'P2 缩放 · 滚动后缩放条位置不变',
      'before ' + Math.round(b0.left) + ',' + Math.round(b0.top) +
      ' after ' + Math.round(b1.left) + ',' + Math.round(b1.top));

    $('#zPct').click();
    await sleep(150);
    ok($('#zPct').textContent === '100%', 'P2 缩放 · 点「100%」回到 100%',
      $('#zPct').textContent);
    $('#zPct').click();
    await sleep(120);
    ok(/当前已是 100%/.test($('#toast').textContent), 'P2 缩放 · 已是 100% 再点给出提示',
      $('#toast').textContent);

    for (var j = 0; j < 5 && sc.scrollWidth <= sc.clientWidth + 240; j++) {
      $('#zIn').click();
      await sleep(180);
    }
    sc.scrollLeft = 120;
    sc.scrollTop = 120;
    await sleep(80);

    /* 空格 + 左键拖动 */
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    ok(sc.classList.contains('panReady'), 'P2 缩放 · 空格按下进入平移就绪');
    var sx = sc.scrollLeft, sy = sc.scrollTop;
    ptr(sc, 'pointerdown', 500, 400, { button: 0, buttons: 1 });
    ok(sc.classList.contains('panning'), 'P2 缩放 · 空格 + 左键开始平移');
    ptr(window, 'pointermove', 410, 330, { buttons: 1 });
    ptr(window, 'pointerup', 410, 330, { buttons: 0 });
    await sleep(100);
    ok(sc.scrollLeft > sx && sc.scrollTop > sy, 'P2 缩放 · 空格拖动产生平移',
      sx + ',' + sy + ' → ' + sc.scrollLeft + ',' + sc.scrollTop);
    document.body.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    await sleep(60);
    ok(!sc.classList.contains('panReady'), 'P2 缩放 · 松开空格退出平移就绪');

    /* 中键拖动 */
    sc.scrollLeft = 120;
    sc.scrollTop = 120;
    await sleep(60);
    var mx = sc.scrollLeft, my = sc.scrollTop;
    ptr(sc, 'pointerdown', 500, 400, { button: 1, buttons: 4 });
    ok(sc.classList.contains('panning'), 'P2 缩放 · 中键开始平移');
    ptr(window, 'pointermove', 440, 350, { buttons: 4 });
    ptr(window, 'pointerup', 440, 350, { buttons: 0 });
    await sleep(100);
    ok(sc.scrollLeft > mx && sc.scrollTop > my, 'P2 缩放 · 中键拖动产生平移',
      mx + ',' + my + ' → ' + sc.scrollLeft + ',' + sc.scrollTop);
  }

  /* ---------------- 用例：P2 说明文本对比度 ---------------- */
  async function runP2Contrast() {
    await document.fonts.ready;
    await frames(3);
    var els = $$('.hint, .miniTip, .tip').filter(visibleEl);
    ok(els.length >= 6, 'P2 对比度 · 找到可见说明文本', String(els.length));

    var badSize = [], badRatio = [];
    els.forEach(function (el) {
      var cs = getComputedStyle(el);
      var fs = parseFloat(cs.fontSize);
      if (fs !== 12) {
        badSize.push((el.id || el.className || el.tagName) + '=' + fs + 'px');
      }
      var fg = parseRgb(cs.color);
      if (!fg) { badRatio.push((el.id || el.className) + '=颜色无法解析'); return; }
      var ratio = contrastRatio(fg, effBg(el));
      if (!(ratio >= 4.5)) {
        badRatio.push((el.id || el.className || el.tagName) + '=' + ratio.toFixed(2) +
          '（' + cs.color + '）');
      }
    });
    ok(badSize.length === 0, 'P2 对比度 · .hint / .miniTip / .tip 字号为 12px',
      badSize.join(' / '));
    ok(badRatio.length === 0, 'P2 对比度 · 说明文本对比度 ≥ 4.5:1', badRatio.join(' / '));

    var t = $('#f-title');
    t.focus();
    await sleep(80);
    var st = getComputedStyle(t);
    ok(t.matches(':focus-visible') || parseFloat(st.outlineWidth) > 0,
      'P2 对比度 · focus-visible 焦点样式仍保留',
      'matches=' + t.matches(':focus-visible') + ' outline=' + st.outlineWidth);
  }

  /* ---------------- 用例：P2 版式网格 ---------------- */
  async function runP2Grid() {
    await document.fonts.ready;
    await frames(3);
    var cols = getComputedStyle($('#tplGrid')).gridTemplateColumns.split(' ').filter(Boolean);
    ok(cols.length === 2, 'P2 网格 · 桌面宽度下为 2 列', cols.join(' '));
    var cards = $$('#tplGrid .tpl');
    ok(cards.length === 10, 'P2 网格 · 10 张版式卡', String(cards.length));
    var rows = {};
    cards.forEach(function (c) {
      var top = Math.round(c.getBoundingClientRect().top);
      rows[top] = rows[top] || [];
      rows[top].push(c.dataset.id);
    });
    var tops = Object.keys(rows).sort(function (a, b) { return a - b; });
    var counts = tops.map(function (k) { return rows[k].length; });
    ok(tops.length === 5, 'P2 网格 · 10 卡排成 5 行', String(tops.length));
    ok(counts.every(function (n) { return n === 2; }),
      'P2 网格 · 每行 2 卡，没有空行', counts.join(','));

    var sizeSec = $('#s-title').closest('.sec');
    var sizeHead = sizeSec.querySelector('.secHead').textContent;
    ok(sizeHead.indexOf('导出 2×') === -1,
      'P2 网格 · 「字号与间距」标题不再含「导出 2×」', sizeHead.trim());
    var headHits = $$('.secHead, .hint, .miniTip, .tip').filter(function (el) {
      return el.textContent.indexOf('导出 2×') >= 0;
    });
    ok(headHits.length === 0, 'P2 网格 · 标题 / 说明文本都不再提「导出 2×」',
      headHits.map(function (el) { return el.textContent.trim().slice(0, 24); }).join(' / '));
    ok(/导出 2× PNG/.test($('#btnExport').getAttribute('title')),
      'P2 网格 · 「导出 2×」只保留在导出按钮 title',
      $('#btnExport').getAttribute('title'));
  }

  /* ---------------- 用例：P2 无底图空态 ---------------- */
  async function runP2NoImage() {
    await document.fonts.ready;
    await frames(3);
    var empty = $('#canvasEmpty');
    ok(empty.hidden === false, 'P2 空态 · 无底图启动显示画布提示');
    ok(empty.textContent.trim() === '还没有底图：拖入图片，或点「用示例底图试试」',
      'P2 空态 · 提示文案正确', empty.textContent.trim());
    ok($('#btnBgMove').disabled === true, 'P2 空态 · 取景按钮禁用');
    ok($('#btnBgMove').title === '先选择底图，才能调整位置',
      'P2 空态 · 取景按钮 title 提示先选底图', $('#btnBgMove').title);
    ok($('#bgTool').hidden === true, 'P2 空态 · 底图工具区隐藏');
    ok($('#drop').getAttribute('aria-label') === '上传底图',
      'P2 空态 · 底图区名称为「上传底图」', $('#drop').getAttribute('aria-label'));
    ok(getComputedStyle($('#ovList')).display === 'none',
      'P2 空态 · 装饰列表隐藏时不留幽灵间距', getComputedStyle($('#ovList')).display);
  }

  async function runP2RemoveImage() {
    await document.fonts.ready;
    await frames(3);
    ok($('#canvasEmpty').hidden === true, 'P2 移除 · 有底图时不显示空态提示');
    ok($('#bgTool').hidden === false, 'P2 移除 · 有底图时显示底图工具');
    $('#btnClearImg').click();
    await settle();
    await sleep(150);
    ok($('#canvasEmpty').hidden === false, 'P2 移除 · 移除底图后显示空态提示',
      $('#canvasEmpty').textContent.trim());
    ok($('#btnBgMove').disabled === true && $('#btnBgMove').title === '先选择底图，才能调整位置',
      'P2 移除 · 移除后取景按钮禁用并提示先选底图',
      $('#btnBgMove').disabled + ' / ' + $('#btnBgMove').title);
    ok($('#bgTool').hidden === true, 'P2 移除 · 移除后底图工具隐藏');
    ok(/已移除底图/.test($('#toast').textContent), 'P2 移除 · 移除提示文案',
      $('#toast').textContent);
  }

  /* ---------------- 用例：P2 标题量程 ---------------- */
  async function runP2TitleRange() {
    await document.fonts.ready;
    await frames(2);
    for (var i = 0; i < ORDER.length; i++) {
      var id = ORDER[i];
      document.querySelector('#tplGrid .tpl[data-id="' + id + '"]').click();
      await settle();
      var s = $('#s-title'), n = $('#n-title');
      var same = Number(s.min) === Number(n.min) && Number(s.max) === Number(n.max);
      ok(same, 'P2 量程 · ' + id + ' 滑杆与数字框 min/max 一致',
        's=' + s.min + '~' + s.max + ' n=' + n.min + '~' + n.max);
      var v = parseFloat(n.value), lo = parseFloat(n.min), hi = parseFloat(n.max);
      ok(isFinite(v) && v >= lo && v <= hi,
        'P2 量程 · ' + id + ' 数字框数值不越上限', v + ' ∈ [' + lo + ',' + hi + ']');
    }
  }

  /* ---------------- 用例：空格 / 中键平移（真实 pointer 路径） ---------------- */
  function ptr(target, type, x, y, opts) {
    target.dispatchEvent(new PointerEvent(type, Object.assign({
      bubbles: true, cancelable: true, clientX: x, clientY: y,
      pointerId: 7, pointerType: 'mouse', isPrimary: true
    }, opts || {})));
  }

  function posterPoint(x, y) {
    var c = $('#poster'), r = c.getBoundingClientRect();
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    var W = st && st.size ? st.size.w : DESIGN.w;
    var k = r.width / W;
    return { x: r.left + x * k, y: r.top + y * k };
  }

  function spaceKey(type) {
    document.dispatchEvent(new KeyboardEvent(type, {
      key: ' ', code: 'Space', bubbles: true, cancelable: true
    }));
  }

  function panSnapshot() {
    var st = null;
    try { st = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    return {
      st: st,
      blocks: ($('#poster').__blocks || []).filter(function (b) { return !!b.role; })
        .map(function (b) { return [b.role, b.x, b.y, b.w, b.h]; }),
      chips: $$('#blockChips button.on').map(function (b) { return b.dataset.role; })
    };
  }

  function zoomLabel() { return $('#zPct').textContent; }

  function posXY(t) {
    var m = String(t).match(/X\s*([+-]?\d+)\s*px\s*·\s*Y\s*([+-]?\d+)\s*px/);
    return m ? [+m[1], +m[2]] : null;
  }

  async function runPanSpace() {
    await document.fonts.ready;
    await frames(3);
    var sc = $('#stageScroll'), cv = $('#poster');

    /* --- 放大到画布可滚动：不写死具体倍率，Chrome 各版本 fit 倍率不同 --- */
    $('#zFit').click();
    await frames(2);
    var scrollable = function () {
      return sc.scrollHeight > sc.clientHeight + 1 || sc.scrollWidth > sc.clientWidth + 1;
    };
    for (var i = 0; i < 12 && !scrollable(); i++) {
      $('#zIn').click();
      await frames(2);
    }
    ok(scrollable(), '平移 · 放大后画布可滚动（实测 ' + zoomLabel() + '）', zoomLabel());
    sc.scrollTop = 60;
    var s0 = { l: sc.scrollLeft, t: sc.scrollTop };
    var snap0 = panSnapshot();
    var center = posterPoint(DESIGN.w / 2, DESIGN.h / 2);

    spaceKey('keydown');
    await frames(1);
    ok(sc.classList.contains('panReady'), '平移 · 空格按下出现 panReady');
    ok(getComputedStyle(cv).cursor === 'grab', '平移 · panReady 时画布光标为 grab',
      getComputedStyle(cv).cursor);
    ptr(cv, 'pointerdown', center.x, center.y, { button: 0, buttons: 1 });
    await frames(1);
    ok(sc.classList.contains('panning'), '平移 · 画布上 pointerdown 进入 panning');
    ok(getComputedStyle(cv).cursor === 'grabbing', '平移 · panning 时画布光标为 grabbing',
      getComputedStyle(cv).cursor);
    for (var m = 1; m <= 4; m++) {
      ptr(window, 'pointermove', center.x - 20 * m, center.y - 18 * m, { buttons: 1 });
      await frames(1);
    }
    ptr(window, 'pointerup', center.x - 80, center.y - 72, { buttons: 0 });
    await frames(2);
    var s1 = { l: sc.scrollLeft, t: sc.scrollTop };
    ok(s1.t !== s0.t || s1.l !== s0.l, '平移 · pointermove 改变 scrollTop/scrollLeft',
      s0.l + ',' + s0.t + ' → ' + s1.l + ',' + s1.t);
    ok(!sc.classList.contains('panning'), '平移 · pointerup 清除 panning');
    ok(sc.classList.contains('panReady'), '平移 · pointerup 后空格态仍保留 panReady');
    spaceKey('keyup');
    await frames(1);
    ok(!sc.classList.contains('panReady'), '平移 · 空格松开清除 panReady');
    eq('平移 · 平移后存档与文字块坐标不变', panSnapshot(), snap0);

    /* --- 空格 + 单击：不选中、不拖动、不滚动 --- */
    var s2 = { l: sc.scrollLeft, t: sc.scrollTop };
    var titleBlk = ($('#poster').__blocks || []).filter(function (b) { return b.role === 'title'; })[0];
    var tp = posterPoint(titleBlk.x + titleBlk.w / 2, titleBlk.y + titleBlk.h / 2);
    spaceKey('keydown');
    await frames(1);
    ptr(cv, 'pointerdown', tp.x, tp.y, { button: 0, buttons: 1 });
    await frames(1);
    ok(sc.classList.contains('panning'), '平移 · 空格态单击文字块进入 panning 而非拖动');
    ptr(window, 'pointerup', tp.x, tp.y, { buttons: 0 });
    await frames(2);
    spaceKey('keyup');
    await frames(1);
    var s3 = { l: sc.scrollLeft, t: sc.scrollTop };
    ok(s3.l === s2.l && s3.t === s2.t, '平移 · 空格＋单击不改变滚动',
      s2.l + ',' + s2.t + ' → ' + s3.l + ',' + s3.t);
    var chips3 = $$('#blockChips button.on').map(function (b) { return b.dataset.role; });
    ok(chips3.length === 0, '平移 · 空格＋单击不选中文字块', chips3.join(','));
    eq('平移 · 空格＋单击不改变文字位置', panSnapshot().blocks, snap0.blocks);

    /* --- 高倍档（≈200%）：Ctrl+滚轮推到 197% --- */
    $('#zPct').click();          // 先回到 100%
    await frames(2);
    for (var w = 0; w < 6; w++) {
      $('#stage').dispatchEvent(new WheelEvent('wheel', {
        ctrlKey: true, deltaY: -100, bubbles: true, cancelable: true,
        clientX: center.x, clientY: center.y
      }));
      await frames(1);
    }
    var hi = parseInt(zoomLabel(), 10);
    ok(hi >= 190, '平移 · 高倍档达到 ≈200%（实测 ' + zoomLabel() + '）', zoomLabel());
    sc.scrollLeft = 120; sc.scrollTop = 120;
    var h0 = { l: sc.scrollLeft, t: sc.scrollTop };
    var snapH = panSnapshot();
    var hc = posterPoint(DESIGN.w / 2, DESIGN.h / 2);
    spaceKey('keydown');
    await frames(1);
    ptr(cv, 'pointerdown', hc.x, hc.y, { button: 0, buttons: 1 });
    for (var hm = 1; hm <= 4; hm++) {
      ptr(window, 'pointermove', hc.x - 18 * hm, hc.y - 16 * hm, { buttons: 1 });
      await frames(1);
    }
    ptr(window, 'pointerup', hc.x - 72, hc.y - 64, { buttons: 0 });
    spaceKey('keyup');
    await frames(2);
    var h1 = { l: sc.scrollLeft, t: sc.scrollTop };
    ok(h1.t !== h0.t || h1.l !== h0.l, '平移 · 高倍档画布上空格平移生效',
      h0.l + ',' + h0.t + ' → ' + h1.l + ',' + h1.t);
    eq('平移 · 高倍档平移后存档与文字块坐标不变', panSnapshot(), snapH);

    /* --- 中键在画布上平移 --- */
    sc.scrollLeft = 80; sc.scrollTop = 80;
    var m0 = { l: sc.scrollLeft, t: sc.scrollTop };
    var mc = posterPoint(DESIGN.w / 2, DESIGN.h / 2);
    ptr(cv, 'pointerdown', mc.x, mc.y, { button: 1, buttons: 4 });
    await frames(1);
    ok(sc.classList.contains('panning'), '平移 · 中键在画布上进入 panning');
    ptr(window, 'pointermove', mc.x + 60, mc.y + 50, { buttons: 4 });
    ptr(window, 'pointerup', mc.x + 60, mc.y + 50, { buttons: 0 });
    await frames(2);
    var m1 = { l: sc.scrollLeft, t: sc.scrollTop };
    ok(m1.t < m0.t || m1.l < m0.l, '平移 · 中键平移改变滚动',
      m0.l + ',' + m0.t + ' → ' + m1.l + ',' + m1.t);

    /* --- 不按空格：文字拖动 / 框选 / 方向键仍正常 --- */
    sc.scrollTop = 0; sc.scrollLeft = 0;
    await frames(1);
    var tb = ($('#poster').__blocks || []).filter(function (b) { return b.role === 'title'; })[0];
    var tpt = posterPoint(tb.x + tb.w / 2, tb.y + tb.h / 2);
    var beforeDrag = tb.x;
    ptr(cv, 'pointerdown', tpt.x, tpt.y, { button: 0, buttons: 1 });
    for (var dm = 1; dm <= 4; dm++) {
      ptr(cv, 'pointermove', tpt.x + 10 * dm, tpt.y + 6 * dm, { buttons: 1 });
      await frames(1);
    }
    ptr(cv, 'pointerup', tpt.x + 40, tpt.y + 24, { buttons: 0 });
    await frames(3);
    var tb2 = ($('#poster').__blocks || []).filter(function (b) { return b.role === 'title'; })[0];
    ok(cv.classList.contains('dragging') === false && Math.abs(tb2.x - beforeDrag) > 1,
      '平移 · 不按空格时文字拖动仍生效', 'x ' + beforeDrag.toFixed(1) + ' → ' + tb2.x.toFixed(1));
    var chipsD = $$('#blockChips button.on').map(function (b) { return b.dataset.role; });
    ok(chipsD.indexOf('title') >= 0, '平移 · 拖动后标题块保持选中', chipsD.join(','));

    var posBefore = posXY($('#posVal').textContent);
    document.dispatchEvent(keyEvent('ArrowRight'));
    await frames(3);
    var posAfter = posXY($('#posVal').textContent);
    ok(!!posBefore && !!posAfter && posAfter[0] === posBefore[0] + 1 &&
      posAfter[1] === posBefore[1], '平移 · 方向键微调仍正常',
      $('#posVal').textContent + '（原 X ' + (posBefore ? posBefore[0] : '?') + ' px）');

    /* 框选：先清空选择，再从空白拖到覆盖多个块 */
    var blank = findBlankPoint(null);
    var bp = posterPoint(blank.x, blank.y);
    ptr(cv, 'pointerdown', bp.x, bp.y, { button: 0, buttons: 1 });
    await frames(1);
    ptr(cv, 'pointermove', bp.x + 1, bp.y + 1, { buttons: 1 });
    await frames(1);
    ptr(cv, 'pointerup', bp.x + 1, bp.y + 1, { buttons: 0 });
    await frames(2);
    blank = findBlankPoint(null);
    bp = posterPoint(Math.min(blank.x, 20), Math.min(blank.y, 20));
    var far = posterPoint(DESIGN.w - 20, DESIGN.h - 20);
    ptr(cv, 'pointerdown', bp.x, bp.y, { button: 0, buttons: 1 });
    await frames(1);
    ptr(cv, 'pointermove', (bp.x + far.x) / 2, (bp.y + far.y) / 2, { buttons: 1 });
    await frames(1);
    ok(!!document.querySelector('.marquee'), '平移 · 框选过程中出现选框');
    ptr(cv, 'pointermove', far.x, far.y, { buttons: 1 });
    await frames(1);
    ptr(cv, 'pointerup', far.x, far.y, { buttons: 0 });
    await frames(3);
    var chipsM = $$('#blockChips button.on').map(function (b) { return b.dataset.role; });
    ok(chipsM.length >= 2, '平移 · 框选仍可选中多个文字块', chipsM.join(','));
  }

  /* ---------------- 用例注册表 ---------------- */
  /* =================================================================
   * 修复回归用例（对齐 / 字体 / 底图存储 / 撤销读数 / 字号消歧）
   * ================================================================= */
  function chipOf(role) { return $('#blockChips button[data-role="' + role + '"]'); }

  function blockRectOf(role) {
    var bs = $('#poster').__blocks || [];
    for (var i = 0; i < bs.length; i++) if (bs[i].role === role) return bs[i];
    return null;
  }

  function fireKey(key) {
    document.dispatchEvent(new KeyboardEvent('keydown', {
      key: key, code: key, bubbles: true, cancelable: true
    }));
  }

  function fontDbKeys() {
    return new Promise(function (res) {
      var q = indexedDB.open('posterlab-fonts', 1);
      q.onsuccess = function () {
        try {
          var g = q.result.transaction('faces', 'readonly').objectStore('faces').getAllKeys();
          g.onsuccess = function () { res(Array.prototype.slice.call(g.result)); };
          g.onerror = function () { res(null); };
        } catch (e) { res(null); }
      };
      q.onerror = function () { res(null); };
    });
  }

  function storedImgSize() {
    var s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return new Promise(function (res) {
      if (!s.imgData) return res(null);
      var im = new Image();
      im.onload = function () { res({ w: im.width, h: im.height }); };
      im.onerror = function () { res(null); };
      im.src = s.imgData;
    });
  }

  function photoUrl(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var g = c.getContext('2d');
    var gr = g.createLinearGradient(0, 0, w, h);
    gr.addColorStop(0, '#0e1b2a'); gr.addColorStop(1, '#e6d3ae');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.9);
  }

  /* 1 · 未选中时对齐行必须真正隐藏 */
  async function runFixAlignRow() {
    await document.fonts.ready;
    await frames(2);
    var row = $('#alignRow');
    ok(row.hidden === true, '对齐行 · 未选中时 hidden 属性为 true');
    ok(getComputedStyle(row).display === 'none', '对齐行 · 未选中时计算样式为 none',
      getComputedStyle(row).display);
    var r0 = row.getBoundingClientRect();
    ok(r0.width === 0 && r0.height === 0, '对齐行 · 未选中时不占位（按钮不可点）', r0.width + '×' + r0.height);
    chipOf('title').click();
    await settle();
    ok(row.hidden === false, '对齐行 · 选中文字块后 hidden 取消');
    ok(getComputedStyle(row).display !== 'none' && row.getBoundingClientRect().width > 0,
      '对齐行 · 选中后可见', getComputedStyle(row).display);
    fireKey('Escape');
    await settle();
    ok(row.hidden === true && getComputedStyle(row).display === 'none',
      '对齐行 · Esc 取消选择后重新隐藏');
  }

  /* 4 · 当前对齐方式对应按钮 aria-pressed / .on */
  async function runFixAlignState() {
    await document.fonts.ready;
    await frames(2);
    function state() {
      var o = {};
      $$('#alignRow button').forEach(function (b) { o[b.dataset.al] = b.getAttribute('aria-pressed'); });
      return o;
    }
    chipOf('title').click();
    await settle();
    var s0 = state();
    ok(s0.hcenter === 'true' && s0.left === 'false' && s0.right === 'false' &&
      s0.top === 'false' && s0.bottom === 'false',
      '对齐态 · 初始为居中（hcenter 按下，其余未按下）', JSON.stringify(s0));
    $('#alignRow button[data-al="left"]').click();
    await settle();
    var s1 = state();
    ok(s1.left === 'true' && Object.keys(s1).filter(function (k) { return k !== 'left' && s1[k] === 'true'; }).length === 0,
      '对齐态 · 左对齐后只有「左」按下', JSON.stringify(s1));
    ok($('#alignRow button[data-al="left"]').classList.contains('on'),
      '对齐态 · 「左」按钮带 .on');
    $('#alignRow button[data-al="right"]').click();
    await settle();
    var s2 = state();
    ok(s2.right === 'true' && s2.left === 'false', '对齐态 · 切到右对齐后状态转移', JSON.stringify(s2));
    chipOf('sub').click();
    await settle();
    var s3 = state();
    ok(s3.hcenter === 'true' && s3.left === 'false' && s3.right === 'false',
      '对齐态 · 换块后按新块的实际位置刷新', JSON.stringify(s3));
    chipOf('title').click();
    await settle();
    var s4 = state();
    ok(s4.right === 'true', '对齐态 · 换回原块恢复其对齐态', JSON.stringify(s4));
  }

  /* 9 · 对齐保留安全边距 */
  async function runFixAlignMargin() {
    await document.fonts.ready;
    await frames(2);
    chipOf('title').click();
    await settle();
    $('#alignRow button[data-al="left"]').click();
    await settle();
    var b = blockRectOf('title');
    ok(b && b.x >= 24, '对齐边距 · 左对齐不贴到 0（≥24）', b ? b.x.toFixed(1) : 'none');
    ok(b && b.x >= 77, '对齐边距 · 左对齐遵守版式留白（默认约 78px）', b ? b.x.toFixed(1) : 'none');
    $('#alignRow button[data-al="right"]').click();
    await settle();
    b = blockRectOf('title');
    ok(b && (DESIGN.w - (b.x + b.w)) >= 77, '对齐边距 · 右对齐留出安全边距',
      b ? (DESIGN.w - (b.x + b.w)).toFixed(1) : 'none');
    $('#alignRow button[data-al="bottom"]').click();
    await settle();
    b = blockRectOf('title');
    ok(b && (DESIGN.h - (b.y + b.h)) >= 77, '对齐边距 · 下对齐留出安全边距',
      b ? (DESIGN.h - (b.y + b.h)).toFixed(1) : 'none');
    ok(/^X [+-]?\d+ px · Y [+-]?\d+ px$/.test($('#posVal').textContent),
      '对齐边距 · 位置读数格式统一', $('#posVal').textContent);
  }

  /* 5 · 撤销后位置读数刷新 */
  async function runFixUndoPos() {
    await document.fonts.ready;
    await frames(3);
    chipOf('title').click();
    await settle();
    ok($('#posVal').textContent === 'X 0 px · Y 0 px', '撤销读数 · 起点为 0', $('#posVal').textContent);
    fireKey('ArrowRight');
    await settle();
    ok(/X \+1 px/.test($('#posVal').textContent), '撤销读数 · 方向键后为 +1', $('#posVal').textContent);
    // 位移走 550ms 防抖提交，等撤销按钮可用再点（与真实用户看到的一致）
    var canUndo = await waitFor(function () { return $('#btnUndo').disabled === false; }, 3000);
    ok(canUndo, '撤销读数 · 位移已进入历史（撤销按钮可用）');
    $('#btnUndo').click();
    await settle();
    ok($('#posVal').textContent === 'X 0 px · Y 0 px', '撤销读数 · 撤销并清空选择后回到 0',
      $('#posVal').textContent);
    ok($$('#blockChips button.on').length === 0, '撤销读数 · 撤销确实清空了选择',
      $$('#blockChips button.on').length);
  }

  /* 8 · 字号名义/实际消歧 */
  async function runFixSizeLabel() {
    await document.fonts.ready;
    await frames(2);
    chipOf('title').click();
    await settle();
    var label = $('#blockBox').textContent;
    ok(/名义字号/.test(label), '字号消歧 · 块字号标签含「名义字号」');
    ok(/名义字号/.test($('#panelRight').textContent), '字号消歧 · 标题字号标签含「名义字号」');
    var sl = $('#s-bsize');
    sl.value = sl.max;
    fire(sl, 'input');
    await settle();
    var txt = $('#o-bsize').textContent;
    ok(/实际 \d+px（空间不足自动缩小）/.test(txt), '字号消歧 · 实际值注明压缩原因', txt);
  }

  /* 3 · 底图存储上限与压缩提示 */
  async function runFixImgStore() {
    await document.fonts.ready;
    await frames(2);
    ok(await dropDataUrl(photoUrl(2400, 1600), 'big.jpg'), '底图存储 · 大图落图');
    var big = await waitFor(function () { return $('#imgMeta').textContent === '2400×1600'; }, 8000);
    ok(big, '底图存储 · 原图尺寸显示 2400×1600', $('#imgMeta').textContent);
    await waitFor(function () {
      var s = JSON.parse(localStorage.getItem(KEY) || '{}');
      return (s.imgData || '').length > 0;
    }, 5000);
    var st = await storedImgSize();
    eq('底图存储 · 超 1920 才压缩到 1920×1280', st, { w: 1920, h: 1280 });
    ok($('#imgCompressTip').hidden === false &&
      /已压缩到 1920×1280，导出会放大/.test($('#imgCompressTip').textContent),
      '底图存储 · 底图区提示压缩与放大', $('#imgCompressTip').textContent);
    ok(await dropDataUrl(photoUrl(1200, 1600), 'photo.jpg'), '底图存储 · 1200×1600 落图');
    await waitFor(function () { return $('#imgMeta').textContent === '1200×1600'; }, 8000);
    await sleep(400);
    var st2 = await storedImgSize();
    eq('底图存储 · 1200×1600 原样保存（不再压到 760）', st2, { w: 1200, h: 1600 });
    ok($('#imgCompressTip').hidden === true, '底图存储 · 未压缩时不显示放大提示',
      $('#imgCompressTip').textContent);
  }

  /* 6 · 字体失败提示中文化 + 清理孤儿键 */
  async function runFixFontFail() {
    await document.fonts.ready;
    await frames(2);
    var bad = new File([new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])], 'broken.ttf', { type: 'font/ttf' });
    var dt = new DataTransfer();
    dt.items.add(bad);
    $('#fontInput').files = dt.files;
    fire($('#fontInput'), 'change');
    var shown = await waitFor(function () {
      return /无法识别的字体文件/.test($('#toast').textContent);
    }, 6000);
    ok(shown, '字体失败 · 中文提示', $('#toast').textContent);
    ok($('#toast').textContent === '无法识别的字体文件，请换一个 TTF / OTF / TTC / WOFF2 字体。',
      '字体失败 · 提示文案与规格一致', $('#toast').textContent);
    eq('字体失败 · 字体库不新增', $$('#fontLib .fontRow').length, 0);
    var keys = null;
    for (var i = 0; i < 30; i++) {
      keys = await fontDbKeys();
      if (keys && keys.length === 0) break;
      await sleep(200);
    }
    eq('字体失败 · IndexedDB 不留孤儿键', keys, []);
  }

  /* 2 · 智能建议不覆盖自定义字体 */
  async function runFixAdviceFont() {
    await document.fonts.ready;
    await frames(2);
    var s0 = JSON.parse(localStorage.getItem(KEY) || '{}');
    eq('建议字体 · 起点为自定义字体', s0.style.font, 'PLFont_Test01');
    $('#btnAdvice').click();
    await settle();
    var cards = $$('#advCards .advCard');
    eq('建议字体 · 打开三张建议卡', cards.length, 3);
    if (!cards.length) return;
    cards[1].click();
    await settle();
    cards[1].querySelector('.advApply').click();
    await waitFor(function () { return $('#advPanel').hidden; }, 3000);
    await settle();
    var s1 = JSON.parse(localStorage.getItem(KEY) || '{}');
    eq('建议字体 · 应用后仍是自定义字体', s1.style.font, 'PLFont_Test01');
    ok(/保留自定义字体/.test($('#toast').textContent), '建议字体 · toast 注明保留自定义字体',
      $('#toast').textContent);
  }

  /* 3 · 存档导入边界：非法尺寸 / blocks 含 null / 装饰非法坐标 */
  async function runFixSanitize() {
    await document.fonts.ready;
    await frames(2);
    var c = $('#poster');
    ok(c.width > 0 && c.height > 0, '存档收敛 · 非法 1e100 画幅下画布仍有效', c.width + '×' + c.height);
    ok(/6000 × 1440/.test($('#sizeInfo').textContent), '存档收敛 · 画幅夹取到上限 6000',
      $('#sizeInfo').textContent);

    // 换底图会走 clearBlockColors / syncImgSizeTip / save：blocks.title=null 曾在此抛异常
    $('#btnDemo').click();
    ok(await waitFor(function () { return !$('#dropFilled').hidden; }, 4000),
      '存档收敛 · 换底图流程顺利完成');
    await settle();
    var s = JSON.parse(localStorage.getItem(KEY) || '{}');
    ok(s.style && s.style.blocks && !('title' in s.style.blocks),
      '存档收敛 · blocks 内 null 条目被丢弃', JSON.stringify(s.style && s.style.blocks));
    ok(s.style && s.style.blocks && s.style.blocks.sub && s.style.blocks.sub.scale === 3 &&
       !('color' in s.style.blocks.sub) && !('font' in s.style.blocks.sub),
      '存档收敛 · 分块非法字段收敛到合法范围', JSON.stringify(s.style && s.style.blocks));
    ok(s.style && s.style.pos && s.style.pos.center && s.style.pos.center.title &&
       s.style.pos.center.title.dx === 100 && !('dy' in s.style.pos.center.title),
      '存档收敛 · 位移 1e100 夹取到上限 100，非法 dy 丢弃',
      JSON.stringify(s.style && s.style.pos));
    var ov0 = s.overlays && s.overlays[0];
    ok(s.overlays && s.overlays.length === 1 && ov0.cx === 0.5 &&
       ov0.cy === -0.25 && ov0.size === 2.2 && ov0.rot === 0,
      '存档收敛 · 装饰非法坐标全部收敛',
      ov0 ? [ov0.cx, ov0.cy, ov0.size, ov0.rot].join(' / ') : '无装饰');
  }

  /* 4 · 导出异常恢复：渲染抛错 + toBlob 回调抛错都不能锁死按钮 */
  async function runFixExportRecover() {
    await document.fonts.ready;
    await frames(2);
    var origRender = window.PosterLab.render;
    var thrown = false;
    window.PosterLab.render = function (canvas, o) {
      if (o && o.scale === 2 && !thrown) {
        thrown = true;
        throw new Error('forced export render failure');
      }
      return origRender.call(this, canvas, o);
    };
    $('#btnExport').click();
    ok(await waitFor(function () { return /导出失败，请重试/.test($('#toast').textContent); }, 4000),
      '导出恢复 · 渲染抛错给出失败提示', $('#toast').textContent);
    ok(thrown, '导出恢复 · 确实命中渲染异常');
    ok(!$('#btnExport').disabled, '导出恢复 · 渲染抛错后按钮复位');
    eq('导出恢复 · 渲染抛错后文案复位', $('#btnExportTxt').textContent, '导出 PNG');

    // 渲染恢复后再次点击，必须能真正导出
    $('#btnExport').click();
    ok(await waitFor(function () { return /已导出 2160×2880 PNG/.test($('#toast').textContent); }, 6000),
      '导出恢复 · 恢复渲染后可正常导出', $('#toast').textContent);
    ok(!$('#btnExport').disabled, '导出恢复 · 成功导出后按钮可用');

    // 异步回调内抛错（URL.createObjectURL）同样不能锁死按钮
    var origUrl = URL.createObjectURL;
    URL.createObjectURL = function () { throw new Error('forced blob url failure'); };
    $('#btnExport').click();
    ok(await waitFor(function () { return /导出失败，请重试/.test($('#toast').textContent); }, 4000),
      '导出恢复 · 回调抛错给出失败提示', $('#toast').textContent);
    URL.createObjectURL = origUrl;
    ok(!$('#btnExport').disabled, '导出恢复 · 回调抛错后按钮复位');
    eq('导出恢复 · 回调抛错后文案复位', $('#btnExportTxt').textContent, '导出 PNG');
  }

  /* 5 · 底图解码竞态：慢请求不得覆盖新图 / 移除底图后不得写回 */
  async function runFixImgRace() {
    await document.fonts.ready;
    ok(await waitFor(function () { return !$('#dropFilled').hidden; }, 4000),
      '换图竞态 · 起点底图已就绪');
    await settle();

    var d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    var reqs = [];
    var delayNext = 0;
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true, enumerable: d.enumerable, get: d.get,
      set: function (v) {
        var self = this;
        // 示例底图是 JPEG dataURL；启动图是 PNG，不会被钩住
        if (typeof v === 'string' && v.indexOf('data:image/jpeg;base64') === 0 && v.length > 20000) {
          var idx = reqs.push(v) - 1;
          if (delayNext > 0 && idx === 0) {
            setTimeout(function () { d.set.call(self, v); }, 700);
            return;
          }
        }
        return d.set.call(self, v);
      }
    });
    try {
      // 场景 A：先发慢请求，再发快请求；慢请求后完成不得覆盖新图
      reqs = []; delayNext = 1;
      $('#btnDemo').click();
      await sleep(120);
      $('#btnDemo').click();
      ok(await waitFor(function () { return reqs.length >= 2; }, 3000),
        '换图竞态 · 先后发起两次换图请求');
      await sleep(1100);   // 等被延迟的第一次请求完成
      ok(reqs.length >= 2 && $('#thumb').src === reqs[1],
        '换图竞态 · 慢解码旧请求不覆盖新图',
        'thumbIdx=' + reqs.indexOf($('#thumb').src));

      // 场景 B：慢解码期间点「移除底图」，旧请求不得写回
      reqs = []; delayNext = 1;
      $('#btnDemo').click();
      ok(await waitFor(function () { return reqs.length >= 1; }, 3000),
        '换图竞态 · 已进入慢解码窗口');
      $('#btnClearImg').click();
      await sleep(1100);
      ok($('#dropFilled').hidden && !$('#dropEmpty').hidden,
        '换图竞态 · 移除底图后旧请求不写回');
      eq('换图竞态 · 移除底图后存档底图为空',
        (JSON.parse(localStorage.getItem(KEY) || '{}').imgData || ''), '');
    } finally {
      Object.defineProperty(HTMLImageElement.prototype, 'src', d);
    }
  }

  /* 6 · 存档字符串字段值域：非法 font/mask/tone/accent 与任意字母串颜色 */
  async function runFixStrDomain() {
    await document.fonts.ready;
    await frames(2);
    // 启动只收敛内存状态，不主动落盘；触发一次无害输入让收敛结果写回存档
    var ta = $('#f-title');
    fire(ta, 'input');
    await sleep(420);
    var saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    eq('值域 · 非法 font 回落默认', saved.style.font, 'editorial');
    eq('值域 · 非法 mask 回落默认', saved.style.mask, 'none');
    eq('值域 · 非法 tone 回落默认', saved.style.tone, 'dark');
    eq('值域 · 非法 accent 回落默认', saved.style.accent, '#9a5b3e');
    function segOn(sel) {
      var b = document.querySelector(sel + ' button.on');
      return b ? b.dataset.val : null;
    }
    eq('值域 · 字体分段有选中态', segOn('#fontSeg'), 'editorial');
    eq('值域 · 遮罩分段有选中态', segOn('#maskSeg'), 'none');
    eq('值域 · 明暗分段有选中态', segOn('#toneSeg'), 'dark');
    var sub = saved.style.blocks && saved.style.blocks.sub;
    ok(sub && !('color' in sub), '值域 · 分块任意字母串颜色被丢弃', JSON.stringify(saved.style.blocks));
    ok(sub && sub.scale === 1.2, '值域 · 合法分块字段保留', JSON.stringify(sub));
    eq('值域 · 原型链 ratio 键回落默认', saved.ratio, '3:4');
    eq('值域 · 原型链 layout 键回落默认', saved.layout, 'paper');
    eq('值域 · 原型链 pos 布局键被丢弃', Object.keys(saved.style.pos || {}).length, 0);
  }

  /* 公共渲染入口：非有限画幅 / 倍率与越界样式数值必须收敛 */
  async function runFixRenderEdge() {
    await document.fonts.ready;
    var c = document.createElement('canvas');
    var captured = null;
    var tpl = PL().TEMPLATES.center;
    var origDraw = tpl.draw;
    tpl.draw = function (ctx, P) {
      captured = { style: Object.assign({}, P.style), scale: P.scale, w: P.w, h: P.h };
      return origDraw(ctx, P);
    };
    try {
      var threw = false;
      try {
        PL().render(c, {
          w: NaN, h: 1440, scale: NaN, layout: 'center',
          content: { kicker: '', title: '边界', sub: '', body: '', footer: '' },
          style: baseStyle({
            titleScale: NaN, lineHeight: 999, letterSpacing: -5,
            maskStrength: 999, padding: 100
          }),
          bg: { scale: 1, dx: 0, dy: 0 }, seed: 7, overlays: []
        });
      } catch (e) { threw = true; }
      ok(!threw, '渲染边界 · w=NaN 不再抛异常');
      ok(threw || (Number.isFinite(c.width) && Number.isFinite(c.height) && c.width > 0 && c.height > 0),
        '渲染边界 · 画布尺寸保持有限正数', c.width + '×' + c.height);
      if (threw) return;
      eq('渲染边界 · 非法画幅回落默认 1080×1440', c.width + '×' + c.height, '1080×1440');
      eq('渲染边界 · 非法倍率回落 1', captured.scale, 1);
      eq('渲染边界 · titleScale 收敛到默认', captured.style.titleScale, 1);
      eq('渲染边界 · lineHeight 夹到上限', captured.style.lineHeight, 2);
      eq('渲染边界 · letterSpacing 夹到下限', captured.style.letterSpacing, 0);
      eq('渲染边界 · maskStrength 夹到上限', captured.style.maskStrength, 1);
      eq('渲染边界 · padding 夹到上限', captured.style.padding, 3);

      PL().render(c, {
        w: 1e100, h: 1440, scale: 0.1, layout: 'center',
        content: {}, style: baseStyle(), bg: { scale: 1, dx: 0, dy: 0 }, overlays: []
      });
      eq('渲染边界 · 超大画幅夹到 6000 宽', captured.w, 6000);
      eq('渲染边界 · 夹取后画布有效', c.width + '×' + c.height, '600×144');
    } finally {
      tpl.draw = origDraw;
    }
  }

  /* 复位版式保留底图时，文字明暗必须跟随底图而不是强回出厂 tone */
  async function runFixResetTone() {
    await document.fonts.ready;
    await frames(2);
    eq('复位明暗 · 首屏默认深色文字', segOn('#toneSeg'), 'dark');
    ok(await dropDataUrl(colorFixture('#0a0a0a'), 'dark.png'), '复位明暗 · 暗底图已落图');
    await settle();
    eq('复位明暗 · 暗底图自动改用亮色文字', segOn('#toneSeg'), 'light');
    var title = $('#f-title').value;
    $('#btnResetLayout').click();
    await settle();
    eq('复位明暗 · 复位后仍为亮色文字', segOn('#toneSeg'), 'light');
    eq('复位明暗 · 遮罩回到默认无', segOn('#maskSeg'), 'none');
    eq('复位明暗 · 文案保留', $('#f-title').value, title);
  }

  async function runStylePreset() {
    await document.fonts.ready;
    await frames(3);
    eq('风格 · 默认版式为素纸竖题', tplOn(), 'paper');
    eq('风格 · 默认高亮素纸', ($('#presetSeg button.on') || {}).dataset && $('#presetSeg button.on').dataset.val, 'suzhi');
    eq('风格 · 默认提示为当前素纸', $('#presetHint').textContent.trim(), '当前：素纸');
    eq('风格 · 默认强调色为赭石', $('#accentColor').value, '#9a5b3e');

    $('#presetSeg button[data-val="qingming"]').click();
    await settle();
    eq('风格 · 切换清冥后高亮', ($('#presetSeg button.on') || {}).dataset.val, 'qingming');
    eq('风格 · 清冥强调色为墨蓝', $('#accentColor').value, '#1d3f6e');
    eq('风格 · 清冥关闭版式装饰', JSON.parse(localStorage.getItem(KEY)).style.decorOff, true);
    eq('风格 · 套用不改文案', $('#f-title').value, '留白\n即是语言');
    eq('风格 · 套用不改版式', tplOn(), 'paper');

    $('#toneSeg button[data-val="light"]').click();
    await settle();
    eq('风格 · 手动微调后标为自定义', $('#presetHint').textContent.trim(), '自定义');
    ok(!$('#presetSeg button.on'), '风格 · 手动微调后无预设高亮');

    $('#btnPresetAdd').click();
    $('#presetName').value = '我的暖纸';
    $('#btnPresetSave').click();
    await settle();
    var st = JSON.parse(localStorage.getItem(KEY));
    eq('风格 · 另存后自定义风格数量', st.style.customPresets.length, 1);
    eq('风格 · 另存后提示为当前自定义名', $('#presetHint').textContent.trim(), '当前：我的暖纸');
    ok(!$('#presetList').hidden && $$('#presetList .presetRow').length === 1, '风格 · 我的风格列表可见');

    $('#toneSeg button[data-val="dark"]').click();
    await settle();
    eq('风格 · 调回与内置一致时识别为素纸以外的内置预设', $('#presetHint').textContent.trim(), '当前：清冥');

    $('#presetList .presetName').click();
    await settle();
    eq('风格 · 套用自定义风格还原明暗', segOn('#toneSeg'), 'light');
    eq('风格 · 套用自定义风格提示', $('#presetHint').textContent.trim(), '当前：我的暖纸');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();
    eq('风格 · 套用预设可撤销', segOn('#toneSeg'), 'dark');

    $('#presetList .presetDel').click();
    await settle();
    eq('风格 · 删除后自定义风格清空', JSON.parse(localStorage.getItem(KEY)).style.customPresets.length, 0);
    ok($('#presetList').hidden, '风格 · 删除后列表隐藏');
  }

  /* ---------------- 用例：素纸竖题（第 9 套版式） ---------------- */
  async function runPaperLayout() {
    await document.fonts.ready;
    await settle();
    var cv = $('#poster');
    function titleBlocks(c) {
      return (c.__blocks || []).filter(function (b) { return b.role === 'title'; });
    }
    var tb = titleBlocks(cv);
    ok(tb.length >= 2, '素纸竖题 · 默认标题分列竖排', tb.length + ' 列');
    ok(tb.every(function (b) { return b.h > b.w * 1.5; }), '素纸竖题 · 标题列高于宽（真竖排）',
      tb.map(function (b) { return b.w.toFixed(0) + '×' + b.h.toFixed(0); }).join(' | '));
    ok(tb.every(function (b) { return b.x >= 60 && b.x + b.w <= DESIGN.w * 0.46; }),
      '素纸竖题 · 竖题列落在左侧留白区',
      tb.map(function (b) { return (b.x + b.w).toFixed(0); }).join(','));

    // 短标题：即使含手动换行也合并为单个竖行
    var ta0 = $('#f-title');
    ta0.value = '纸的\n温度';
    fire(ta0, 'input');
    await sleep(200);
    await settle();
    var tbShort = titleBlocks($('#poster'));
    ok(tbShort.length === 1 && tbShort[0].h > tbShort[0].w * 1.5,
      '素纸竖题 · 短标题合并为单竖行',
      tbShort.map(function (b) { return b.w.toFixed(0) + '×' + b.h.toFixed(0); }).join(' | '));
    ta0.value = '留白\n即是语言';
    fire(ta0, 'input');
    await sleep(200);
    await settle();

    // 超长标题：自动续列并整体缩排，不越出画布
    var ta = $('#f-title');
    ta.focus();
    ta.value = '2026 城市声音档案展暨开幕论坛';
    fire(ta, 'input');
    await sleep(200);
    await settle();
    var c2 = $('#poster');
    var tb2 = titleBlocks(c2);
    var out2 = tb2.filter(function (b) {
      return b.x < 0 || b.y < 0 || b.x + b.w > DESIGN.w || b.y + b.h > DESIGN.h;
    });
    ok(tb2.length === 2, '素纸竖题 · 超长标题最多两列（不无限续列）', tb2.length + ' 列');
    ok(out2.length === 0, '素纸竖题 · 超长标题不越出画布', out2.length + ' 块越界');
    ok(tb2[0].size < tb[0].size, '素纸竖题 · 超长标题自动缩排',
      tb[0].size.toFixed(1) + '→' + tb2[0].size.toFixed(1));

    // 极限长标题：优先在标点后断列，不把「公共」「十周年」等词劈开
    ta.value = '让日常重新被看见：城市公共艺术季十周年纪念特展';
    fire(ta, 'input');
    await sleep(200);
    await settle();
    var tbPunct = titleBlocks($('#poster'));
    ok(tbPunct.length === 2 && tbPunct[0].text && tbPunct[0].text.slice(-1) === '：' &&
       tbPunct[1].text && tbPunct[1].text.indexOf('城市公共艺术季') === 0,
      '素纸竖题 · 超长标题在标点处断列，不劈开词组',
      tbPunct.map(function (b) { return b.text || ''; }).join(' / '));

    // 纯西文标题：整词横排，不逐字母竖排拆碎
    ta.value = 'LIGHT\nMATERIAL\nSILENCE';
    fire(ta, 'input');
    await sleep(200);
    await settle();
    var en = titleBlocks($('#poster'));
    ok(en.length === 1 && en[0].lines === 3 && en[0].w > en[0].h,
      '素纸竖题 · 纯西文标题横排整词不拆',
      en.map(function (b) { return b.lines + ' 行 ' + b.w.toFixed(0) + '×' + b.h.toFixed(0); }).join(' | '));
    var enSub = ($('#poster').__blocks || []).filter(function (b) { return b.role === 'sub'; })[0];
    ok(en[0].size && enSub && en[0].size > enSub.size * 3,
      '素纸竖题 · 纯西文标题与副标题拉开字阶',
      en[0].size && enSub ? en[0].size.toFixed(1) + ' vs ' + enSub.size.toFixed(1) : 'missing');

    // 还原标题，检查右上层级与印章/饰线开关
    ta.value = '留白\n即是语言';
    fire(ta, 'input');
    await sleep(200);
    await settle();
    var all = $('#poster').__blocks || [];
    var kb = all.filter(function (b) { return b.role === 'kicker'; })[0];
    var sb = all.filter(function (b) { return b.role === 'sub'; })[0];
    ok(kb && sb && kb.y < sb.y && sb.size > kb.size,
      '素纸竖题 · 右上眉标在上且副标题字号更大',
      kb && sb ? (kb.y.toFixed(0) + '<' + sb.y.toFixed(0) + ', ' + kb.size.toFixed(1) + '<' + sb.size.toFixed(1)) : 'missing');
    // 长中文副标题：均衡断行，不出现孤字落单
    var fSub = document.getElementById('f-sub');
    fSub.value = '舒伯特与德彪西：弦乐四重奏之夜';
    fire(fSub, 'input');
    await sleep(200);
    await settle();
    var sbLong = ($('#poster').__blocks || []).filter(function (b) { return b.role === 'sub'; })[0];
    ok(sbLong && sbLong.lines === 1, '素纸竖题 · 长副标题不落孤字', sbLong && sbLong.lines + ' 行');
    fSub.value = '2026 当代器物与空间展';
    fire(fSub, 'input');
    await sleep(200);
    await settle();
    function accentCount() {
      var c = $('#poster');
      var d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      var n = 0;
      for (var i = 0; i < d.length; i += 16) {
        if (d[i] > 120 && d[i] - d[i + 1] > 38 && d[i + 1] - d[i + 2] > 6) n++;
      }
      return n;
    }
    var rows = $$('#elemList .elemRow');
    ok(rows[0] && rows[0].className.indexOf('disabled') < 0, '素纸竖题 · 印章开关可用',
      rows[0] ? rows[0].className : 'none');
    var a1 = accentCount();
    rows[0].querySelector('.elemBtn').click();
    await settle();
    var a2 = accentCount();
    ok(a1 > 40 && a2 < a1, '素纸竖题 · 隐藏印章后强调色像素减少', a1 + '→' + a2);
    $$('#elemList .elemRow')[1].querySelector('.elemBtn').click();
    await settle();
    var a3 = accentCount();
    ok(a3 < a2, '素纸竖题 · 隐藏版式饰线后强调色像素再减少', a2 + '→' + a3);
  }

  /* ---------------- 用例：暖色叠字（第 10 套版式） ---------------- */
  async function runWarmtypeLayout() {
    await document.fonts.ready;
    await settle();
    $('#tplGrid .tpl[data-id="warmtype"]').click();
    await settle();
    eq('暖色叠字 · 已切换版式', JSON.parse(localStorage.getItem(KEY)).layout, 'warmtype');
    var cv = $('#poster'), all = cv.__blocks || [];
    function role(r) { return ($('#poster').__blocks || []).filter(function (b) { return b.role === r; }); }
    var t = role('title');
    ok(t.length === 2 && t[0].color !== t[1].color,
      '暖色叠字 · 双行标题墨色与暖纸反白分色',
      t.map(function (b) { return b.color; }).join(' | '));
    ok(all.every(function (b) {
      return b.x >= -1 && b.y >= -1 && b.x + b.w <= DESIGN.w + 1 && b.y + b.h <= DESIGN.h + 1;
    }), '暖色叠字 · 所有块不越出画布', all.length + ' 块');
    ok(t[0].x + t[0].w <= DESIGN.w * 0.45 && t[1].x >= DESIGN.w * 0.45,
      '暖色叠字 · 墨字在左、反白字压圆错位',
      t.map(function (b) { return b.x.toFixed(0) + '..' + (b.x + b.w).toFixed(0); }).join(' | '));
    // 满版底色由 accent 派生，不是暖纸也不是纯黑
    var px = cv.getContext('2d').getImageData(4, 4, 1, 1).data;
    ok(px[0] > 140 && px[0] > px[2] + 50 && px[1] > px[2] + 20,
      '暖色叠字 · 满版暖调底色', px[0] + ',' + px[1] + ',' + px[2]);

    // 纯西文：整词横排不拆字母
    var ta = $('#f-title');
    ta.value = 'LIGHT\nMATERIAL';
    fire(ta, 'input');
    await sleep(200);
    await settle();
    var en = role('title');
    ok(en.length === 2 && en.every(function (b) { return b.lines === 1 && b.w > b.h; }),
      '暖色叠字 · 纯西文标题整词不拆',
      en.map(function (b) { return b.lines + ' 行 ' + b.w.toFixed(0) + '×' + b.h.toFixed(0); }).join(' | '));

    // 长标题：走圆外墨色横排，不压圆、不越界
    ta.value = '让日常重新被看见：城市公共艺术季十周年纪念特展';
    fire(ta, 'input');
    await sleep(200);
    await settle();
    var lg = role('title');
    ok(lg.length >= 1 && lg.length <= 2 && lg[0].x + lg[0].w <= DESIGN.w * 0.45,
      '暖色叠字 · 长标题走圆外横排不压图',
      lg.map(function (b) { return (b.x + b.w).toFixed(0); }).join(','));
    ok(($('#poster').__blocks || []).every(function (b) {
      return b.x >= -1 && b.y >= -1 && b.x + b.w <= DESIGN.w + 1 && b.y + b.h <= DESIGN.h + 1;
    }), '暖色叠字 · 长标题不越出画布');

    // 印章开关可用且生效（对比右下区域像素变化）
    ta.value = '留白\n即是语言';
    fire(ta, 'input');
    await sleep(200);
    await settle();
    var rows = $$('#elemList .elemRow');
    ok(rows[0] && rows[0].className.indexOf('disabled') < 0,
      '暖色叠字 · 印章开关可用', rows[0] ? rows[0].className : 'none');
    function region() {
      var c = $('#poster'), g = c.getContext('2d');
      var x = Math.round(c.width * 0.80), y = Math.round(c.height * 0.72);
      return g.getImageData(x, y, Math.round(c.width * 0.18), Math.round(c.height * 0.22)).data;
    }
    var before = region();
    rows[0].querySelector('.elemBtn').click();
    await settle();
    var after = region();
    var diff = 0;
    for (var i = 0; i < before.length; i += 4) {
      if (Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1]) +
          Math.abs(before[i + 2] - after[i + 2]) > 30) diff++;
    }
    ok(diff > 100, '暖色叠字 · 隐藏印章后右下区域像素变化', diff + ' 像素');
  }

  function restoreFixturePng(a, b) {
    var c = document.createElement('canvas');
    c.width = 540; c.height = 720;
    var g = c.getContext('2d');
    var gr = g.createLinearGradient(0, 0, 540, 720);
    gr.addColorStop(0, a); gr.addColorStop(1, b);
    g.fillStyle = gr; g.fillRect(0, 0, 540, 720);
    return c.toDataURL('image/png');
  }

  function injectProjectImport(imgData) {
    var payload = {
      format: 'posterlab.project', version: 1, app: 'PosterLab',
      savedAt: new Date().toISOString(),
      state: {
        ratio: '3:4', size: { w: 1080, h: 1440 }, lockRatio: true, layout: 'center',
        content: { kicker: '', title: '导入前标题', sub: '', body: '', footer: '' },
        style: baseStyle({ mask: 'none', tone: 'dark' }),
        overlays: [], bg: { scale: 1, dx: 0, dy: 0 }, imgData: imgData
      }
    };
    var file = new File([JSON.stringify(payload)], 'p.json', { type: 'application/json' });
    var dt = new DataTransfer();
    dt.items.add(file);
    var input = $('#jsonInput');
    input.files = dt.files;
    fire(input, 'change');
  }

  /* 恢复窗口内用户编辑不能被吞：撤销回到恢复后的基线，重做回到窗口内编辑 */
  async function runFixRestoreWindow() {
    await document.fonts.ready;
    await frames(2);
    var d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    var origConfirm = window.confirm;
    var imgData = restoreFixturePng('#123a6b', '#c05a3a');
    try {
      window.confirm = function () { return true; };
      var sets = 0;
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true, enumerable: d.enumerable, get: d.get,
        set: function (v) {
          if (typeof v === 'string' && v.indexOf('data:image/png;base64') === 0 && v.length > 5000) {
            var idx = sets++;
            if (idx === 1) {
              var self = this;
              setTimeout(function () { d.set.call(self, v); }, 650);
              return;
            }
          }
          return d.set.call(this, v);
        }
      });
      injectProjectImport(imgData);
      await sleep(250);
      ok($('#f-title').value !== '导入前标题', '恢复窗口 · 图片解码期间界面尚未切换',
        $('#f-title').value);
      var ta = $('#f-title');
      ta.focus();
      ta.value = '窗口内输入';
      fire(ta, 'input');
      await sleep(1400);
      eq('恢复窗口 · 窗口内输入未被恢复覆盖', ta.value, '窗口内输入');
      ok(!$('#btnUndo').disabled, '恢复窗口 · 窗口内编辑可撤销');
      $('#btnUndo').click();
      await settle();
      eq('恢复窗口 · 撤销回到恢复后的基线', $('#f-title').value, '导入前标题');
      ok(!$('#btnRedo').disabled, '恢复窗口 · 撤销后可重做');
      $('#btnRedo').click();
      await settle();
      eq('恢复窗口 · 重做恢复窗口内编辑', $('#f-title').value, '窗口内输入');
    } finally {
      Object.defineProperty(HTMLImageElement.prototype, 'src', d);
      window.confirm = origConfirm;
    }
  }

  /* 恢复期间抛错必须回滚并解锁历史，不能永久锁死撤销 */
  async function runFixRestoreFailure() {
    await document.fonts.ready;
    await frames(2);
    var origAnalyze = PL().analyze;
    var origConfirm = window.confirm;
    var imgData = restoreFixturePng('#1b5e20', '#e0b040');
    try {
      window.confirm = function () { return true; };
      PL().analyze = function () { throw new Error('forced analyze failure'); };
      injectProjectImport(imgData);
      await sleep(1400);
      ok(/恢复失败/.test($('#toast').textContent), '恢复异常 · 给出失败提示',
        $('#toast').textContent);
      eq('恢复异常 · 当前文案已回滚', $('#f-title').value, '把春天\n穿在身上');
      var before = tplOn();
      document.querySelector('.tpl[data-id="band"]').click();
      await sleep(700);
      ok(tplOn() !== before, '恢复异常 · 恢复后仍可继续操作');
      ok(!$('#btnUndo').disabled, '恢复异常 · 撤销按钮未锁死');
      $('#btnUndo').click();
      await settle();
      eq('恢复异常 · 撤销能回到切换前版式', tplOn(), before);
    } finally {
      PL().analyze = origAnalyze;
      window.confirm = origConfirm;
    }
  }

  function histSteps(sel) {
    var m = /·\s*(\d+)\s*步/.exec($(sel).title);
    return m ? parseInt(m[1], 10) : 0;
  }

  /* 撤销恢复失败时，被弹出的历史条目必须保留，否则重试会跳过一步 */
  async function runFixUndoFailKeep() {
    await document.fonts.ready;
    await frames(2);
    var origAnalyze = PL().analyze;
    var newImg = colorFixture('#7a1f1f');   // 300×400，与起点 540×720 不同
    try {
      ok(await waitFor(function () { return $('#imgMeta').textContent === '540×720'; }, 5000),
        '撤销保步 · 起点底图已就绪', $('#imgMeta').textContent);

      document.querySelector('.tpl[data-id="band"]').click();
      await settle();
      ok(await dropDataUrl(newImg, 'undo-fail.png'), '撤销保步 · 新底图已上传');
      ok(await waitFor(function () { return $('#imgMeta').textContent === '300×400'; }, 5000),
        '撤销保步 · 新底图已生效', $('#imgMeta').textContent);
      var beforeSteps = histSteps('#btnUndo');
      eq('撤销保步 · 失败前有两步可撤销', beforeSteps, 2);

      var boom = true;
      PL().analyze = function () {
        if (boom) { boom = false; throw new Error('forced undo failure'); }
        return origAnalyze.apply(this, arguments);
      };
      $('#btnUndo').click();
      ok(await waitFor(function () { return /恢复失败/.test($('#toast').textContent); }, 4000),
        '撤销保步 · 恢复失败有提示', $('#toast').textContent);
      eq('撤销保步 · 失败后撤销步数不减', histSteps('#btnUndo'), beforeSteps);
      eq('撤销保步 · 失败后版式未变', tplOn(), 'band');
      eq('撤销保步 · 失败后底图未变', $('#imgMeta').textContent, '300×400');
      PL().analyze = origAnalyze;

      $('#btnUndo').click();
      ok(await waitFor(function () { return $('#imgMeta').textContent === '540×720'; }, 5000),
        '撤销保步 · 重试撤销回到目标底图', $('#imgMeta').textContent);
      eq('撤销保步 · 重试撤销命中被弹出的 band 快照', tplOn(), 'band');
      $('#btnUndo').click();
      ok(await waitFor(function () { return tplOn() === 'center'; }, 5000),
        '撤销保步 · 前一步仍在撤销栈中', tplOn());
    } finally {
      PL().analyze = origAnalyze;
    }
  }

  /* 重做恢复失败时，被弹出的重做条目必须保留，重做栈不能清空 */
  async function runFixRedoFailKeep() {
    await document.fonts.ready;
    await frames(2);
    var origAnalyze = PL().analyze;
    var newImg = colorFixture('#1b5e20');   // 300×400
    try {
      ok(await waitFor(function () { return $('#imgMeta').textContent === '540×720'; }, 5000),
        '重做保步 · 起点底图已就绪', $('#imgMeta').textContent);

      ok(await dropDataUrl(newImg, 'redo-fail.png'), '重做保步 · 新底图已上传');
      ok(await waitFor(function () { return $('#imgMeta').textContent === '300×400'; }, 5000),
        '重做保步 · 新底图已生效', $('#imgMeta').textContent);
      $('#btnUndo').click();
      ok(await waitFor(function () { return $('#imgMeta').textContent === '540×720'; }, 5000),
        '重做保步 · 已撤销回起点底图', $('#imgMeta').textContent);
      var beforeSteps = histSteps('#btnRedo');
      eq('重做保步 · 失败前有一项可重做', beforeSteps, 1);

      var boom = true;
      PL().analyze = function () {
        if (boom) { boom = false; throw new Error('forced redo failure'); }
        return origAnalyze.apply(this, arguments);
      };
      $('#btnRedo').click();
      ok(await waitFor(function () { return /恢复失败/.test($('#toast').textContent); }, 4000),
        '重做保步 · 恢复失败有提示', $('#toast').textContent);
      ok(!$('#btnRedo').disabled, '重做保步 · 失败后重做按钮仍可用');
      eq('重做保步 · 失败后重做步数不减', histSteps('#btnRedo'), beforeSteps);
      eq('重做保步 · 失败后底图未变', $('#imgMeta').textContent, '540×720');
      PL().analyze = origAnalyze;

      $('#btnRedo').click();
      ok(await waitFor(function () { return $('#imgMeta').textContent === '300×400'; }, 5000),
        '重做保步 · 重试重做命中被弹出的底图快照', $('#imgMeta').textContent);
    } finally {
      PL().analyze = origAnalyze;
    }
  }

  var CASES = {
    'layouts': { title: '8 种版式渲染 + 缩略图', run: runLayouts },
    'title-px': { title: 'bestFit 标题字号（magazine / minimal / festg）', run: runTitlePx },
    'wrap-long-token': { title: 'wrapText 超长无空格 token', run: runWrapLongToken },
    'color-parse': { title: '颜色解析（hex / 3 位 hex / hsl / 非法值）', run: runColorParse },
    'state-roundtrip': { title: '存档 posterlab.state.v1 读 + 写往返', run: runStateRoundtrip },
    'state-dirty': { title: '脏存档校验与收敛', run: runStateDirty },
    'state-legacy': { title: '旧存档（仅比例）兼容', run: runStateLegacy },
    'state-corrupt': { title: '损坏 JSON 存档回落', run: runStateCorrupt },
    'undo-redo': { title: '撤销 / 重做一致性', run: runUndoRedo },
    'undo-boot-noimg': { title: '无底图旧存档 · 启动首次操作可撤销', run: runUndoBootNoImage },
    'race-layout': {
      title: '启动竞态 · 慢解码窗口内切换版式可撤销', kind: 'race', run: runRaceLayout
    },
    'race-text': {
      title: '启动竞态 · 慢解码窗口内输入文案可撤销', kind: 'race', run: runRaceText
    },
    'size-guard': { title: '锁定比例输入 + 数字框 Ctrl+Z 豁免', run: runSizeGuard },
    'export-png': { title: '2× PNG 导出（真实点击 + 落盘）', kind: 'export' },
    'blur': { title: '磨砂虚化跨渲染倍率一致性', run: runBlur },
    'drag-drop': { title: '拖拽落图 / 非图片提示 / dragover 拦截', run: runDragDrop },
    'shortcuts': { title: '快捷键 · 输入豁免与滑杆聚焦撤销', run: runShortcuts },
    'export-guard': { title: '导出防护 · 互斥 / 尺寸上限', run: runExportGuard },
    'quota': { title: '配额不足警告条与未保存徽标', run: runQuota },
    'json-roundtrip': { title: '项目 JSON 导出 / 导入 / 取消 / 非法', kind: 'json' },
    'corrupt-save': { title: '损坏存档 · 提示 / 保留 / 清除', run: runCorruptSave },
    'corrupt-img': { title: '坏 imgData 启动清理', run: runCorruptImg },
    'shuffle': { title: '随机换一套 · 六连换不重复 + 提示', run: runShuffle },
    'shuffle-tone': { title: '随机换一套 · 明暗跟随底图', run: runShuffleTone },
    'advice': { title: '智能建议 · 预览 / 高亮 / 应用 / 关闭', run: runAdvice },
    'advice-noimg': { title: '智能建议 · 无底图理由 / 装饰标注', run: runAdviceNoImg },
    'reset-scope': { title: '复位 · 文案 / 作用域 / 撤销提示', run: runResetScope },
    'double-click': { title: '双击 · 聚焦输入框 / 装饰归零 / 空白不取景', run: runDoubleClick },
    'copy-count': { title: '文案计数与粘贴截断提示', run: runCopyCount },
    'demo-content': { title: '示例内容提示条与标记', run: runDemoContent },
    'terms': { title: '术语与单位 · 字号区 / 锁定比例 / 位置 px', run: runTerms },
    'seal-row': { title: '印章行 · 置灰与节日版式开关', run: runSealRow },
    'pan-space': { title: '空格 / 中键平移 · 真实 pointer 路径', run: runPanSpace },
    'a11y-sections': { title: '可访问性 · 分区标题折叠与状态持久化', run: runSections },
    'a11y-names': { title: '可访问性 · 可访问名称与术语', run: runNames },
    'a11y-toast': { title: '可访问性 · toast role / aria-live 切换', run: runToastA11y },
    'a11y-pressed': { title: '可访问性 · aria-pressed 与选中态同步', run: runPressed },
    'a11y-focus': { title: '可访问性 · 键盘焦点可见', run: runFocusRing },
    'a11y-pos': { title: '可访问性 · 位置占位零值', run: runPosPlaceholder },
    'p2-copy': { title: 'P2 · 取景按钮与说明文案', run: runP2Copy },
    'p2-mask': { title: 'P2 · 遮罩强度禁用与分组名', run: runP2Mask },
    'p2-files': { title: 'P2 · 文件格式 / 装饰拖入 / 换图入口', run: runP2Files },
    'p2-multi': { title: 'P2 · 装饰眼睛与多选字号限制', run: runP2Multi },
    'p2-zoom': { title: 'P2 · 缩放条与空格/中键平移', run: runP2Zoom },
    'p2-contrast': { title: 'P2 · 说明文本对比度与焦点环', run: runP2Contrast },
    'p2-grid': { title: 'P2 · 版式网格 2 列与导出文案位置', run: runP2Grid },
    'p2-noimg': { title: 'P2 · 无底图启动空态', run: runP2NoImage },
    'p2-remove': { title: 'P2 · 移除底图后的空态', run: runP2RemoveImage },
    'p2-tscale': { title: 'P2 · 8 版式标题量程与数值上限', run: runP2TitleRange },
    'fix-align-row': { title: '修复 · 未选中时对齐行真正隐藏', run: runFixAlignRow },
    'fix-align-state': { title: '修复 · 对齐按钮选中态同步', run: runFixAlignState },
    'fix-align-margin': { title: '修复 · 对齐保留安全边距', run: runFixAlignMargin },
    'fix-undo-pos': { title: '修复 · 撤销后位置读数刷新', run: runFixUndoPos },
    'fix-size-label': { title: '修复 · 字号名义/实际消歧', run: runFixSizeLabel },
    'fix-img-store': { title: '修复 · 底图存储上限与压缩提示', run: runFixImgStore },
    'fix-font-fail': { title: '修复 · 字体失败提示与孤儿键清理', run: runFixFontFail },
    'fix-advice-font': { title: '修复 · 建议保留自定义字体', run: runFixAdviceFont },
    'fix-sanitize': { title: '修复 · 存档导入边界收敛', run: runFixSanitize },
    'fix-export-recover': { title: '修复 · 导出异常后按钮恢复', run: runFixExportRecover },
    'fix-img-race': { title: '修复 · 换图异步竞态防护', run: runFixImgRace },
    'fix-str-domain': { title: '修复 · 存档字符串字段值域收敛', run: runFixStrDomain },
    'fix-reset-tone': { title: '修复 · 复位后明暗跟随底图', run: runFixResetTone },
    'fix-render-edge': { title: '修复 · 公共渲染入口数值边界', run: runFixRenderEdge },
    'fix-demo-hue': { title: '修复 · 示例种子覆盖全色相', run: runFixDemoHue },
    'fix-restore-window': { title: '修复 · 恢复窗口内编辑不丢历史', run: runFixRestoreWindow },
    'fix-restore-failure': { title: '修复 · 恢复异常回滚并解锁撤销', run: runFixRestoreFailure },
    'fix-undo-fail-keep': { title: '修复 · 撤销失败后历史步数保留', run: runFixUndoFailKeep },
    'fix-redo-fail-keep': { title: '修复 · 重做失败后历史步数保留', run: runFixRedoFailKeep },
    'style-preset': { title: '风格 · 预设套用与我的风格', run: runStylePreset },
    'paper-layout': { title: '素纸竖题 · 竖排分列、长标题缩排与印章饰线', run: runPaperLayout },
    'warmtype-layout': { title: '暖色叠字 · 满版暖调、双色巨字与长标题避让', run: runWarmtypeLayout }
  };

  window.__RT = {
    meta: Object.keys(CASES).map(function (id) {
      return { id: id, title: CASES[id].title, kind: CASES[id].kind || 'page' };
    }),

    ready: function () {
      try {
        return !!(window.PosterLab && document.readyState === 'complete' &&
          $('#poster') && $('#poster').__blocks && $$('#tplGrid .tpl').length === 10);
      } catch (e) { return false; }
    },

    seed: async function (id) {
      /* 上一条用例可能还有 saveLazy / nudge 的延迟保存没落完；先等它落盘，
         否则 reload 触发的 pagehide flushSave 会把旧状态写回来覆盖种子。 */
      await sleep(480);
      var v = STATE_FNS[id] ? STATE_FNS[id]() : baseState({ imgData: uiFixture() });
      try {
        if (v === null) {           // 用例要求「本地没有任何存档」的首次访问态
          localStorage.removeItem(KEY);
          return 'ok';
        }
        localStorage.setItem(KEY, typeof v === 'string' ? v : JSON.stringify(v));
        return 'ok';
      } catch (e) {
        return 'ERR:' + e.message;
      }
    },

    run: async function (id, part) {
      T = [];
      try {
        if (id === 'export-png') {
          if (part === 'pre') await runExportPreview();
          else await runExportEngine();
        } else if (id === 'json-roundtrip') {
          await runJsonPart(part);
        } else if (CASES[id] && CASES[id].run) {
          await CASES[id].run();
        } else {
          T.push({ name: '未知用例 ' + id, ok: false, detail: '' });
        }
      } catch (e) {
        T.push({ name: '用例执行异常', ok: false, detail: (e && (e.stack || e.message)) || String(e) });
      }
      var out = T;
      T = null;
      return JSON.stringify(out);
    }
  };
})();
