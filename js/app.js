/* =====================================================================
 * PosterLab · 界面逻辑
 * ===================================================================== */
(function () {
  'use strict';

  var PL = window.PosterLab;
  var $ = function (s) { return document.querySelector(s); };
  var KEY = 'posterlab.state.v1';

  /* 风格预设：一组只管风格的 style 字段。预设与版式正交，不改文案、底图、装饰、字块位移。
     默认「素纸」对应主张：简约而不简单，克制而有温度，理性中蕴含诗意。 */
  var PRESET_KEYS = ['font', 'tone', 'accent', 'mask', 'maskStrength', 'grain',
    'padding', 'titleScale', 'letterSpacing', 'lineHeight', 'decorOff', 'sealOff'];
  var PRESETS = [
    { id: 'suzhi', name: '素纸', font: 'editorial', tone: 'dark', accent: '#9a5b3e',
      mask: 'none', maskStrength: 0.62, grain: true, padding: 1.18, titleScale: 0.94,
      letterSpacing: 3, lineHeight: 1.5, decorOff: false, sealOff: false },
    { id: 'qingming', name: '清冥', font: 'editorial', tone: 'dark', accent: '#1d3f6e',
      mask: 'none', maskStrength: 0.62, grain: true, padding: 1.18, titleScale: 0.94,
      letterSpacing: 3, lineHeight: 1.5, decorOff: true, sealOff: false },
    { id: 'muying', name: '暮影', font: 'classic', tone: 'light', accent: '#c8a878',
      mask: 'duotone', maskStrength: 0.58, grain: true, padding: 1.06, titleScale: 0.98,
      letterSpacing: 2, lineHeight: 1.45, decorOff: true, sealOff: false },
    { id: 'lixu', name: '礼序', font: 'classic', tone: 'dark', accent: '#b3332b',
      mask: 'full', maskStrength: 0.72, grain: true, padding: 0.95, titleScale: 0.92,
      letterSpacing: 3, lineHeight: 1.5, decorOff: false, sealOff: false }
  ];

  var DEFAULTS = {
    ratio: '3:4',
    size: { w: 1080, h: 1440 },   // 画布像素尺寸；ratio 只是"当前尺寸的近似比例"标签
    lockRatio: true,             // 改宽/高时是否联动另一边
    layout: 'paper',
    content: {
      kicker: '独立设计展 · 中国上海',
      title: '留白\n即是语言',
      sub: '2026 当代器物与空间展',
      body: 'Light, material and silence. 以克制的比例与材质对话，邀请观者重新审视日常之物。',
      footer: 'EXHIBITION / 2026.04 — 06'
    },
    style: {
      font: 'editorial',
      titleScale: 0.94,
      lineHeight: 1.5,
      letterSpacing: 3,
      mask: 'none',        // 默认浅调底图不压暗，避免深色文字被渐变吃掉
      maskStrength: 0.62,
      grain: true,
      tone: 'dark',        // 浅调示例底图配深色文字
      accent: '#9a5b3e',
      padding: 1.18,
      decorOff: false,  // 隐藏版式自带的装饰线 / 框
      sealOff: false,   // 单独隐藏节日版式的印章
      fonts: {},    // 上传字体元信息：{ id: { id, family, name } }，二进制在 IndexedDB
      blocks: {},   // 分块样式：{ title: { font, scale, hidden } }，跟着文案走
      pos: {},      // 分块位移：{ 版式id: { title: { dx, dy } } }，跟着版式走
      customPresets: []  // 用户另存的风格：[{ id, name, ...PRESET_KEYS }]
    },
    overlays: [],   // 装饰贴图：{ id, src, iw, ih, cx, cy, size, rot }
    bg: { scale: 1, dx: 0, dy: 0 }   // 底图变换：相对铺满的倍率 + 位移（以画布短边为单位）
  };

  /* 画布尺寸上下限：与界面输入一致，存档导入也要走同一范围 */
  var MIN_SIDE = 200, MAX_SIDE = 6000;
  /* 示例底图种子上限：procedural 色相按 seed*16807 mod 2147483647 线性铺开，
     上限取一个完整的模周期，种子才能覆盖全色相 */
  var SAMPLE_SEED_MAX = 127772;
  /* 存档清洗用的合法角色白名单；必须在 loadState() 之前初始化。
     用无原型对象，避免 __proto__ / constructor 经原型链混入白名单 */
  var VALID_ROLES = Object.create(null);
  PL.ROLES.forEach(function (r) { VALID_ROLES[r.id] = 1; });
  function hasOwn(obj, key) {
    return !!(obj && Object.prototype.hasOwnProperty.call(obj, key));
  }

  /* 数值收敛：防止脏存档里的 NaN / 越界值把画面拖坏 */
  function clampNum(v, lo, hi, dflt) {
    v = Number(v);
    if (!isFinite(v)) return dflt;
    return Math.round(Math.min(hi, Math.max(lo, v)) * 1e4) / 1e4;
  }
  /* 有限数夹取但保留原精度；无效值返回 null，供调用方丢弃或补默认 */
  function finiteClamp(v, lo, hi) {
    if (typeof v !== 'number' && typeof v !== 'string') return null;
    if (typeof v === 'string' && !v.trim()) return null;
    var n = Number(v);
    if (!isFinite(n)) return null;
    return Math.min(hi, Math.max(lo, n));
  }
  var COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))$/;
  function sanitizeBg(b) {
    b = b || {};
    return {
      scale: clampNum(b.scale, 0.2, 5, 1),
      dx: clampNum(b.dx, -1.5, 1.5, 0),
      dy: clampNum(b.dy, -1.5, 1.5, 0)
    };
  }

  var MASKS = [
    { id: 'bottom', name: '下渐变' },
    { id: 'top', name: '上渐变' },
    { id: 'full', name: '全屏压暗' },
    { id: 'duotone', name: '双色叠加' },
    { id: 'blur', name: '磨砂虚化' },
    { id: 'none', name: '无' }
  ];

  /* 存档里的 style 数值字段逐个校验：字符串/number 混用会让 render 算出 NaN，
     进而让 createLinearGradient 抛异常、整个画面画不出来 */
  var STYLE_NUM = {
    titleScale: [0.4, 1.6, 1],
    lineHeight: [0.95, 2, 1.4],
    letterSpacing: [0, 14, 0],
    maskStrength: [0, 1, 0.62],
    padding: [0.5, 3, 1]
  };
  /* 存档里的 style 字符串字段按值域收敛，非法值回落 DEFAULTS。
     只判 typeof 会让任意字母串注进内部状态，导致 UI 分段无选中态 */
  var STYLE_STR = {
    font: function (v, fonts) { return hasOwn(PL.FONT_PAIRS, v) || hasOwn(fonts, v); },
    mask: function (v) { return MASKS.some(function (m) { return m.id === v; }); },
    tone: function (v) { return v === 'light' || v === 'dark'; },
    accent: function (v) { return v === '' || COLOR_RE.test(v); }
  };

  var loadCorrupt = '';     // 存档损坏原因（空字符串 = 正常）
  var loadReadError = '';   // 读取存档异常
  var imgLoadSeq = 0;       // 底图加载序号：只有最后一次发起的解码能写回全局状态

  var S = loadState();
  var img = null;
  var imgName = '';
  var imgSrcFull = '';   // 当前底图的原始 dataURL（撤销恢复时保留导出的清晰度）
  var analysis = null;
  var toastTimer = 0;
  var thumbTimer = 0;
  var sel = null;      // 主选中（多选时为最后选中的那个），面板编辑作用于它
  var selRoles = [];   // 多选集合，顺序即选择顺序；空数组表示没选文字块
  var selOv = null;    // 当前选中的装饰贴图 id
  var bgMode = false;  // 底图调整模式：画布拖动 = 平移底图，右下角圆点 = 缩放
  var ovImgs = {};  // 装饰 id → HTMLImageElement

  /* ---------------- 自定义字体 ----------------
     元信息在 S.style.fonts（随存档走），二进制在 IndexedDB（不进存档，避免爆 5MB）。
     family 用固定前缀 PLFont_，渲染层靠动态注入 PL.FAMILIES / PL.FONT_PAIRS 识别。 */
  var FONT_DB = 'posterlab-fonts';
  var FONT_STORE = 'faces';
  var fontDB = null;
  var fontFaces = {};   // id → FontFace，删除时要从 document.fonts 移除

  function openFontDB() {
    if (fontDB) return Promise.resolve(fontDB);
    return new Promise(function (res, rej) {
      var q = indexedDB.open(FONT_DB, 1);
      q.onupgradeneeded = function () {
        if (!q.result.objectStoreNames.contains(FONT_STORE)) q.result.createObjectStore(FONT_STORE);
      };
      q.onsuccess = function () { fontDB = q.result; res(fontDB); };
      q.onerror = function () { rej(q.error); };
    });
  }
  function fontBinPut(id, buf) {
    return openFontDB().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(FONT_STORE, 'readwrite');
        tx.objectStore(FONT_STORE).put(buf, id);
        tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
      });
    });
  }
  function fontBinGet(id) {
    return openFontDB().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(FONT_STORE, 'readonly');
        var q = tx.objectStore(FONT_STORE).get(id);
        q.onsuccess = function () { res(q.result); };
        q.onerror = function () { rej(q.error); };
      });
    });
  }
  function fontBinDel(id) {
    return openFontDB().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(FONT_STORE, 'readwrite');
        tx.objectStore(FONT_STORE).delete(id);
        tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
      });
    });
  }

  function registerFace(meta, buf) {
    return new Promise(function (res, rej) {
      var ff = new FontFace(meta.family, buf);
      ff.load().then(function (loaded) {
        document.fonts.add(loaded);
        fontFaces[meta.id] = loaded;
        res(loaded);
      }).catch(rej);
    });
  }

  // 把字体元信息注进渲染层的两个注册表（对象引用暴露，改了立即生效）
  function injectFontRegistries() {
    Object.keys(PL.FONT_PAIRS).forEach(function (k) {
      if (k.indexOf('PLFont_') === 0) delete PL.FONT_PAIRS[k];
    });
    Object.keys(PL.FAMILIES).forEach(function (k) {
      if (k.indexOf('PLFont_') === 0) delete PL.FAMILIES[k];
    });
    Object.keys(S.style.fonts).forEach(function (id) {
      var m = S.style.fonts[id];
      var stack = '"' + m.family + '",sans-serif';
      PL.FAMILIES[id] = { label: m.name, stack: stack };
      PL.FONT_PAIRS[id] = {
        label: m.name,
        title: stack, titleWeight: 700,
        body: stack, bodyWeight: 400,
        kicker: stack, kickerWeight: 500
      };
    });
  }

  // 启动恢复：把 IndexedDB 里的字体二进制注册回来，就绪后重绘（元信息/选项在 init 同步阶段已注入）
  function loadFontBins() {
    var metas = Object.keys(S.style.fonts).map(function (id) { return S.style.fonts[id]; });
    if (!metas.length) return;
    Promise.all(metas.map(function (m) {
      return fontBinGet(m.id).then(function (buf) {
        if (!buf) throw new Error('missing binary ' + m.id);
        return registerFace(m, buf);
      });
    })).catch(function (e) {
      // 二进制丢失（换机器、清缓存）时保留元信息，字形回落到 sans-serif，不阻塞启动
      console.warn('自定义字体恢复失败：' + (e && e.message));
    }).then(function () {
      drawMain(); drawThumbs();
    });
  }

  // 上传：读二进制 → 存 IDB → 注 FontFace → 写元信息 → 刷新 UI
  function addFontFile(file) {
    var id = 'PLFont_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    var meta = { id: id, family: id, name: file.name.replace(/\.(ttf|otf|ttc|otc|woff2?)$/i, '') || file.name };
    file.arrayBuffer().then(function (buf) {
      return fontBinPut(id, buf).then(function () { return registerFace(meta, buf); });
    }).then(function () {
      S.style.fonts[id] = meta;
      injectFontRegistries();
      rebuildFontUI();
      if ($('#b-font')) $('#b-font').value = id;
      syncUI(); refresh(); save();
      toast('已添加字体：' + meta.name);
    }).catch(function () {
      // 解析失败 / 写入 IndexedDB 失败：把可能已经写进去的二进制删掉，避免留下孤儿键
      if (fontFaces[id]) {
        try { document.fonts.delete(fontFaces[id]); } catch (e) {}
        delete fontFaces[id];
      }
      fontBinDel(id).catch(function () {});
      toast('无法识别的字体文件，请换一个 TTF / OTF / TTC / WOFF2 字体。', true);
    });
  }

  function removeFont(id) {
    if (!S.style.fonts[id]) return;
    delete S.style.fonts[id];
    // 清掉引用：当前全局搭配、以及各块的分块字体
    if (S.style.font === id) S.style.font = 'editorial';
    Object.keys(S.style.blocks).forEach(function (role) {
      if (S.style.blocks[role] && S.style.blocks[role].font === id) delete S.style.blocks[role].font;
    });
    if (fontFaces[id]) { document.fonts.delete(fontFaces[id]); delete fontFaces[id]; }
    injectFontRegistries();
    rebuildFontUI();
    syncUI(); refresh(); save();
    fontBinDel(id).catch(function () {});
    toast('已删除字体');
  }

  /* ---------------- 状态持久化 ---------------- */

  /* 存档里的 blocks / pos / overlays 是嵌套对象，逐层按白名单收敛：
     只保留引擎真正读的字段，脏条目直接丢，避免 null 或非数值在换图/渲染时抛异常 */
  function cleanBlocks(v) {
    var out = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.keys(v).forEach(function (role) {
        if (!VALID_ROLES[role]) return;
        var b = v[role];
        if (!b || typeof b !== 'object' || Array.isArray(b)) return;
        var clean = {};
        if (typeof b.font === 'string' && b.font.length <= 128) clean.font = b.font;
        var sc = finiteClamp(b.scale, 0.25, 3);
        if (sc !== null) clean.scale = sc;
        if (typeof b.color === 'string' && COLOR_RE.test(b.color)) clean.color = b.color;
        if (typeof b.hidden === 'boolean') clean.hidden = b.hidden;
        if (Object.keys(clean).length) out[role] = clean;
      });
    }
    return out;
  }

  function cleanPos(v) {
    var out = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.keys(v).forEach(function (layout) {
        if (!hasOwn(PL.TEMPLATES, layout)) return;
        var L = v[layout];
        if (!L || typeof L !== 'object' || Array.isArray(L)) return;
        var cleanL = {};
        Object.keys(L).forEach(function (role) {
          if (!VALID_ROLES[role]) return;
          var p = L[role];
          if (!p || typeof p !== 'object' || Array.isArray(p)) return;
          var clean = {};
          var dx = finiteClamp(p.dx, -100, 100), dy = finiteClamp(p.dy, -100, 100);
          if (dx !== null) clean.dx = dx;
          if (dy !== null) clean.dy = dy;
          if (Object.keys(clean).length) cleanL[role] = clean;
        });
        if (Object.keys(cleanL).length) out[layout] = cleanL;
      });
    }
    return out;
  }

  function cleanOverlays(v) {
    if (!Array.isArray(v)) return [];
    function nz(val, lo, hi, dflt) {
      var n = finiteClamp(val, lo, hi);
      return n === null ? dflt : n;
    }
    return v.filter(function (o) {
      return o && typeof o === 'object' && typeof o.id === 'string' && o.id &&
             typeof o.src === 'string' && o.src.indexOf('data:image') === 0 &&
             finiteClamp(o.iw, 1, 100000) !== null && finiteClamp(o.ih, 1, 100000) !== null;
    }).map(function (o) {
      var clean = {
        id: o.id, src: o.src,
        iw: Math.round(nz(o.iw, 1, 100000, 1)),
        ih: Math.round(nz(o.ih, 1, 100000, 1)),
        cx: nz(o.cx, -0.25, 1.25, 0.5),
        cy: nz(o.cy, -0.25, 1.25, 0.5),
        size: nz(o.size, 0.04, 2.2, 0.3),
        rot: nz(o.rot, -36000, 36000, 0)
      };
      if (typeof o.hidden === 'boolean') clean.hidden = o.hidden;
      return clean;
    });
  }

  function cleanPresets(v, fonts) {
    if (!Array.isArray(v)) return [];
    return v.slice(0, 24).filter(function (p) {
      return p && typeof p === 'object' && !Array.isArray(p) &&
        typeof p.id === 'string' && p.id.indexOf('user-') === 0 &&
        typeof p.name === 'string' && p.name.trim() && p.name.length <= 20;
    }).map(function (p) {
      var out = { id: p.id, name: p.name.trim() };
      PRESET_KEYS.forEach(function (k) {
        if (STYLE_NUM[k]) {
          var rg = STYLE_NUM[k];
          out[k] = clampNum(p[k], rg[0], rg[1], rg[2]);
        } else if (STYLE_STR[k]) {
          if (typeof p[k] === 'string' && STYLE_STR[k](p[k], fonts)) out[k] = p[k];
        } else if (k === 'grain' || k === 'decorOff' || k === 'sealOff') {
          out[k] = !!p[k];
        }
      });
      return out;
    });
  }

  /* 把一份存档对象收敛成可用状态；启动读取和导入项目共用这套校验 */
  function normalizeSaved(saved) {
    var base = JSON.parse(JSON.stringify(DEFAULTS));
    if (saved.ratio && hasOwn(PL.RATIOS, saved.ratio)) base.ratio = saved.ratio;
    var sw = saved.size ? finiteClamp(saved.size.w, -Infinity, Infinity) : null;
    var sh = saved.size ? finiteClamp(saved.size.h, -Infinity, Infinity) : null;
    if (sw !== null && sh !== null && sw > 0 && sh > 0) {
      base.size = {
        w: Math.round(Math.min(MAX_SIDE, Math.max(MIN_SIDE, sw))),
        h: Math.round(Math.min(MAX_SIDE, Math.max(MIN_SIDE, sh)))
      };
    } else if (hasOwn(PL.RATIOS, base.ratio)) {
      base.size = { w: PL.RATIOS[base.ratio][0], h: PL.RATIOS[base.ratio][1] };  // 旧存档只有比例
    }
    base.ratio = ratioOf(base.size);
    if (typeof saved.lockRatio === 'boolean') base.lockRatio = saved.lockRatio;
    if (saved.layout && hasOwn(PL.TEMPLATES, saved.layout)) base.layout = saved.layout;
    if (saved.content) Object.keys(base.content).forEach(function (k) {
      if (typeof saved.content[k] === 'string') base.content[k] = saved.content[k];
    });
    // 字体元信息先清洗，再让 font 值域白名单接受合法的自定义字体 id
    if (saved.style) {
      var sf = saved.style.fonts;
      if (sf && typeof sf === 'object' && !Array.isArray(sf)) {
        var clean = {};
        Object.keys(sf).forEach(function (id) {
          var f = sf[id];
          if (f && typeof f === 'object' && typeof f.family === 'string' &&
              f.family.indexOf('PLFont_') === 0 && typeof f.name === 'string') {
            clean[id] = { id: id, family: f.family, name: f.name };
          }
        });
        base.style.fonts = clean;
      }
    }
    if (saved.style) Object.keys(base.style).forEach(function (k) {
      var v = saved.style[k];
      if (v === undefined || v === null) return;
      if (STYLE_NUM[k]) {
        var rg = STYLE_NUM[k];
        base.style[k] = clampNum(v, rg[0], rg[1], rg[2]);
      } else if (STYLE_STR[k]) {
        if (typeof v === 'string' && STYLE_STR[k](v, base.style.fonts)) base.style[k] = v;
      } else if (k === 'grain' || k === 'decorOff' || k === 'sealOff') {
        if (typeof v === 'boolean') base.style[k] = v;
      } else if (k === 'blocks') {
        base.style.blocks = cleanBlocks(v);
      } else if (k === 'pos') {
        base.style.pos = cleanPos(v);
      } else if (k === 'customPresets') {
        base.style.customPresets = cleanPresets(v, base.style.fonts);
      }
    });
    if (typeof saved.imgData === 'string' && saved.imgData.indexOf('data:image') === 0) base.imgData = saved.imgData;
    if (Array.isArray(saved.overlays)) base.overlays = cleanOverlays(saved.overlays);
    if (saved.bg && typeof saved.bg === 'object') base.bg = sanitizeBg(saved.bg);
    base._restored = true;
    return base;
  }

  function loadState() {
    var base = JSON.parse(JSON.stringify(DEFAULTS));
    var raw;
    try {
      raw = localStorage.getItem(KEY);
    } catch (e) {
      loadReadError = (e && (e.message || e.name)) || '读取失败';
      return base;
    }
    if (!raw) return base;
    var saved;
    try {
      saved = JSON.parse(raw);
    } catch (e) {
      loadCorrupt = 'JSON 解析失败';
      return base;
    }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      loadCorrupt = '根节点不是对象';
      return base;
    }
    try {
      return normalizeSaved(saved);
    } catch (e) {
      loadCorrupt = '字段格式异常';
      return base;
    }
  }

  /* ---------------- 画幅尺寸 ----------------
     画布尺寸可自由输入；ratio 只用于高亮顶部的预设按钮（同比例即算命中） */
  function ratioOf(size) {
    var keys = Object.keys(PL.RATIOS);
    for (var i = 0; i < keys.length; i++) {
      var r = PL.RATIOS[keys[i]];
      if (Math.abs(r[0] * size.h - r[1] * size.w) <= Math.max(2, size.w * 0.002)) return keys[i];
    }
    return '';
  }

  function setSize(w, h) {
    S.size = { w: Math.max(MIN_SIDE, Math.min(MAX_SIDE, Math.round(w))),
               h: Math.max(MIN_SIDE, Math.min(MAX_SIDE, Math.round(h))) };
    S.ratio = ratioOf(S.size);
  }

  /* ---------------- 存储异常提示 ----------------
     配额不足等写入失败不再用 1.9 秒 toast，而是可停留的警告条；
     保存成功后自动消失，顶栏同时显示「未保存」。 */
  function isQuotaError(e) {
    if (!e) return false;
    return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
           e.code === 22 || e.code === 1014 ||
           /quota/i.test(e.name || '') || /quota/i.test(e.message || '');
  }

  function noticeWarn(msg) {
    showWarn('notice', msg, [{ label: '知道了', fn: hideWarn }]);
  }

  function showWarn(kind, msg, actions) {
    var bar = $('#warnBar'), t = $('#warnTxt'), box = $('#warnActions');
    if (!bar || !t || !box) return;
    t.textContent = msg;
    box.innerHTML = '';
    (actions || []).forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn mini ghost';
      b.textContent = a.label;
      b.addEventListener('click', a.fn);
      box.appendChild(b);
    });
    bar.hidden = false;
    var badge = $('#saveBadge');
    if (badge) badge.hidden = !(kind === 'quota' || kind === 'error');
  }

  function hideWarn() {
    var bar = $('#warnBar');
    if (bar) bar.hidden = true;
    var badge = $('#saveBadge');
    if (badge) badge.hidden = true;
  }

  function showStorageIssue(e) {
    var quota = isQuotaError(e);
    var kind = quota ? 'quota' : 'error';
    var bar = $('#warnBar');
    if (bar && !bar.hidden && storeWarnKind === kind) return;   // 同一种异常不重复刷屏
    storeWarnKind = kind;
    showWarn(kind,
      quota ? '浏览器存储空间不足，最近的改动未保存。请导出备份，或清理浏览器空间后再试。'
            : '无法写入浏览器存储，最近的改动未保存。请先导出备份。',
      [{ label: '导出 PNG', fn: exportPNG },
       { label: '导出项目数据', fn: exportJSON }]);
  }
  var storeWarnKind = '';

  function writeState() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        ratio: S.ratio, size: S.size, lockRatio: S.lockRatio,
        layout: S.layout, content: S.content, style: S.style, imgData: S.imgData || '',
        overlays: S.overlays, bg: S.bg
      }));
      storeWarnKind = '';
      hideWarn();          // 保存成功：配额/损坏提示随之消失
      return true;
    } catch (e) {
      showStorageIssue(e);
      return false;
    }
  }

  function save() {
    writeState();
    recordChange(true);   // 离散操作（按钮、下拉、拖完）立刻结算成一步历史
    syncBlocks();
  }

  /* 连续拖动/打字时不必每一帧都落盘：合并成一次写，手感更跟手 */
  var saveTimer = 0;
  function saveLazy(delay) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveTimer = 0; writeState(); }, delay || 260);
  }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    writeState();
    recordChange(true);
    syncBlocks();
  }
  function flushSave() {
    if (saveTimer) saveNow();
  }

  /* ---------------- 撤销 / 重做 ----------------
     快照式历史：所有会改状态的入口（refresh / save）都会登记；
     连续操作（拖滑块、拖文字、打字）在 550ms 内合并成一步，避免一拖就是几十步。
     底图 / 装饰的大字符串只保存引用，不重复拷贝。 */
  var HIST_LIMIT = 40;
  var hist = {
    undo: [], redo: [],
    committed: null, committedSig: '',
    pendingBefore: null, pendingSig: '',
    timer: 0
  };

  function fp(s) {                       // 大字符串指纹：长度 + 头尾，避免每次全量序列化
    s = s || '';
    return s.length + ':' + s.slice(0, 40) + ':' + s.slice(-40);
  }

  function stateSig() {
    return JSON.stringify({
      r: S.ratio, s: S.size, lk: S.lockRatio, L: S.layout,
      c: S.content, st: S.style,
      ov: S.overlays.map(function (o) {
        return [o.id, o.cx, o.cy, o.size, o.rot, o.iw, o.ih, fp(o.src)];
      }),
      bg: [S.bg.scale, S.bg.dx, S.bg.dy],
      im: fp(S.imgData), full: fp(imgSrcFull), nm: imgName
    });
  }

  function snap() {
    return {
      ratio: S.ratio,
      size: { w: S.size.w, h: S.size.h },
      lockRatio: S.lockRatio,
      layout: S.layout,
      content: Object.assign({}, S.content),
      style: JSON.parse(JSON.stringify(S.style)),
      imgData: S.imgData || '',
      imgFull: imgSrcFull || '',
      imgName: imgName || '',
      bg: Object.assign({}, S.bg),
      overlays: S.overlays.map(function (o) { return Object.assign({}, o); })
    };
  }

  function recordChange(instant) {
    if (!hist.committed) { hist.committed = snap(); hist.committedSig = stateSig(); }
    var sig = stateSig();
    if (sig !== hist.committedSig) {
      if (!hist.pendingBefore) {
        hist.pendingBefore = hist.committed;   // 记下这一段操作开始前的状态
        hist.pendingSig = hist.committedSig;
      }
      hist.committed = snap();
      hist.committedSig = sig;
    }
    if (instant) commitSegment();
    else {
      clearTimeout(hist.timer);
      hist.timer = setTimeout(commitSegment, 550);
    }
  }

  function commitSegment() {
    clearTimeout(hist.timer);
    hist.timer = 0;
    if (!hist.pendingBefore) return;
    if (hist.pendingSig !== hist.committedSig) {   // 改了又改回去就不占一步
      hist.undo.push(hist.pendingBefore);
      if (hist.undo.length > HIST_LIMIT) hist.undo.shift();
      hist.redo = [];
    }
    hist.pendingBefore = null;
    syncHistoryUI();
  }

  /* 启动时的初始底图不算一步历史，把基线挪到它之后 */
  function histRebase() {
    clearTimeout(hist.timer);
    hist.timer = 0;
    hist.pendingBefore = null;
    hist.committed = snap();
    hist.committedSig = stateSig();
    syncHistoryUI();
  }

  function syncHistoryUI() {
    var u = $('#btnUndo'), r = $('#btnRedo');
    if (u) {
      u.disabled = !hist.undo.length;
      u.title = '撤销 (Ctrl+Z / ⌘Z)' + (hist.undo.length ? ' · ' + hist.undo.length + ' 步' : '');
    }
    if (r) {
      r.disabled = !hist.redo.length;
      r.title = '重做 (Ctrl+Shift+Z / Ctrl+Y)' + (hist.redo.length ? ' · ' + hist.redo.length + ' 步' : '');
    }
  }

  function undo() {
    commitSegment();
    if (!hist.undo.length) { toast('没有可撤销的操作'); return; }
    /* 失败回滚要包含刚弹出的这一步，所以先取栈快照再 pop */
    var oldUndo = hist.undo.slice(), oldRedo = hist.redo.slice();
    var prev = hist.undo.pop();
    hist.redo.push(hist.committed || snap());
    applyState(prev, '已撤销 · Ctrl+Shift+Z 重做', function () {
      hist.undo = oldUndo; hist.redo = oldRedo;
    });
  }

  function redo() {
    commitSegment();
    if (!hist.redo.length) { toast('没有可重做的操作'); return; }
    var oldUndo = hist.undo.slice(), oldRedo = hist.redo.slice();
    var next = hist.redo.pop();
    hist.undo.push(hist.committed || snap());
    applyState(next, '已重做', function () {
      hist.undo = oldUndo; hist.redo = oldRedo;
    });
  }

  /* 恢复快照：把目标写入 S，但界面等图片解码完成后统一重建，避免闪旧画面。
     历史基线在写入 S 的同一刻换成目标状态；恢复窗口内的用户编辑仍能正常入栈。 */
  var restoreToken = 0;
  function adoptSnapshot(s) {
    S.ratio = s.ratio;
    S.size = { w: s.size.w, h: s.size.h };
    S.lockRatio = s.lockRatio;
    S.layout = s.layout;
    S.content = Object.assign({}, s.content);
    S.style = JSON.parse(JSON.stringify(s.style));
    if (!S.style.blocks) S.style.blocks = {};
    if (!S.style.pos) S.style.pos = {};
    S.imgData = s.imgData || '';
    imgName = s.imgName || '';
    imgSrcFull = s.imgFull || s.imgData || '';
    S.bg = sanitizeBg(s.bg);
    S.overlays = s.overlays.map(function (o) { return Object.assign({}, o); });
    bgMode = false;
  }

  function applyState(s, msg, onFail) {
    var my = ++restoreToken;      // 连续按 Ctrl+Z 时，只让最后一次恢复生效
    ++imgLoadSeq;                 // 作废仍在解码的旧底图，避免它覆盖本次恢复
    var oldW = S.size.w, oldH = S.size.h;
    var before = snap();
    var prevImg = img, prevAnalysis = analysis, prevDown = imgDownscaled, prevOvImgs = ovImgs;

    adoptSnapshot(s);
    if (oldW !== S.size.w || oldH !== S.size.h) zoom = 0;
    clearSel();

    clearTimeout(hist.timer);
    hist.timer = 0;
    hist.pendingBefore = null;
    hist.committed = snap();
    hist.committedSig = stateSig();
    syncHistoryUI();

    var left = 2, settled = false;
    function done() {
      if (my !== restoreToken || settled || --left > 0) return;
      settled = true;
      syncFields();
      syncUI();
      syncBgUI();
      syncOvList();
      refresh();
      writeState();
      syncHistoryUI();
      toast(msg);
    }
    function fail() {
      if (my !== restoreToken || settled) return;
      settled = true;
      adoptSnapshot(before);
      img = prevImg; analysis = prevAnalysis; imgDownscaled = prevDown; ovImgs = prevOvImgs;
      if (imgSrcFull) {
        $('#thumb').src = imgSrcFull;
        $('#dropEmpty').hidden = true;
        $('#dropFilled').hidden = false;
        $('#imgMeta').textContent = (img ? img.width : 0) + '×' + (img ? img.height : 0);
      } else {
        $('#thumb').removeAttribute('src');
        $('#dropEmpty').hidden = false;
        $('#dropFilled').hidden = true;
        $('#imgMeta').textContent = '未选择';
      }
      clearSel();
      clearTimeout(hist.timer);
      hist.timer = 0;
      hist.pendingBefore = null;
      hist.committed = snap();
      hist.committedSig = stateSig();
      syncFields();
      syncUI();
      syncBgUI();
      syncOvList();
      refresh();
      writeState();
      if (onFail) onFail();
      syncHistoryUI();
      toast('恢复失败，已保持当前内容', true);
    }
    try {
      restoreBaseImage(s, done, fail);
      ensureOvImgs(done);
    } catch (e) {
      fail();
    }
  }

  function restoreBaseImage(s, cb, fail) {
    var want = s.imgData || '';
    if (!want) {
      ++imgLoadSeq;
      img = null; imgName = ''; imgSrcFull = ''; analysis = null;
      imgDownscaled = null;
      $('#dropEmpty').hidden = false;
      $('#dropFilled').hidden = true;
      $('#imgMeta').textContent = '未选择';
      syncBgUI();
      cb();
      return;
    }
    var full = s.imgFull || want;
    if (img && img.__fullSrc === full) { cb(); return; }   // 同一张图，不重新解码
    loadImage(full, s.imgName || '底图', true, false, cb, undefined, fail);
  }

  function ensureOvImgs(cb) {
    var left = 0;
    S.overlays.forEach(function (o) {
      var cur = ovImgs[o.id];
      if (cur && cur.__src === o.src) return;
      var im = new Image();
      im.__src = o.src;
      ovImgs[o.id] = im;
      left++;
      im.onload = im.onerror = function () { if (--left === 0) cb(); };
      im.src = o.src;
    });
    if (!left) cb();
  }

  /* 复位版式：回到出厂画幅 / 版式 / 风格，清掉文字位移；
     文案、底图、装饰、分块字体颜色都保留；这一步本身也能被 Ctrl+Z 撤销 */
  function resetLayout() {
    commitSegment();
    var d = DEFAULTS;
    var oldW = S.size.w, oldH = S.size.h;
    S.size = { w: d.size.w, h: d.size.h };
    S.ratio = d.ratio;
    S.lockRatio = d.lockRatio;
    S.layout = d.layout;
    ['font', 'titleScale', 'lineHeight', 'letterSpacing', 'mask', 'maskStrength',
     'grain', 'tone', 'accent', 'padding', 'decorOff', 'sealOff'].forEach(function (k) { S.style[k] = d.style[k]; });
    S.style.pos = {};
    if (oldW !== S.size.w || oldH !== S.size.h) zoom = 0;
    clearSel();
    syncUI(); autoTone(); refresh(); save();   // tone 跟随保留的底图，不强行回出厂明暗
    toast('已恢复默认版式与画幅：3:4 · 1080×1440 · 素纸竖题 · 素纸风格，可按 Ctrl+Z 撤销');
  }

  /* ---------------- 小工具 ---------------- */
  function toast(msg, assertive) {
    var el = $('#toast');
    el.textContent = msg;
    el.setAttribute('aria-live', assertive ? 'assertive' : 'polite');
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, 1900);
  }

  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  /* ---------------- 字号 px 换算 ----------------
     引擎内部按"画布短边比例"定字号；这里把它换算成人能理解的画布像素。
     名义值 = 版式给这个块的基准字号；实际值 = 渲染后真正画上去的字号
     （空间不足时引擎会自动缩小，两者可能不一致，界面会把差异标出来）。 */
  var PX_RANGE = {
    kicker: [8, 90], title: [30, 420], sub: [12, 160], body: [10, 100], footer: [8, 80]
  };

  function titleBasePx() {
    var s = designSize();
    return Math.min(s.W, s.H * 1.35) * 0.105;
  }
  var lastTitleF = 1;
  function titleF() {
    var f = $('#poster').__titleF;
    if (f && f > 0.05) { lastTitleF = f; return f; }
    return lastTitleF;   // 标题为空时沿用上一次的版式倍率
  }
  function titleNominalPx() { return titleBasePx() * titleF() * (S.style.titleScale || 1); }

  /* 留白边距：引擎里存的是倍率（100% = 版面短边的 7.2%），界面按 px 显示/输入 */
  function padBasePx() {
    var s = designSize();
    return Math.min(s.W, s.H * 1.35) * 0.072;
  }

  function roleBasePx(role) {
    var b = ($('#poster').__bases || {})[role];
    if (b) return b;
    var t = titleBasePx() * (S.style.titleScale || 1);
    return t * ({ kicker: 0.185, title: 1, sub: 0.4, body: 0.215, footer: 0.155 }[role] || 0.3);
  }

  function actualPx(role) {
    var bs = $('#poster').__blocks || [];
    for (var i = 0; i < bs.length; i++) if (bs[i].role === role) return bs[i].size;
    return 0;
  }

  function fmtPx(nom, act) {
    /* 数字框显示名义字号；这里标出引擎实际画出来的字号与原因 */
    if (act && Math.abs(act - nom) > nom * 0.03) {
      return '<i title="版式空间不够时引擎会自动缩小字号；名义字号是输入值，实际字号是最终画出来的大小">实际 ' + Math.round(act) + 'px（空间不足自动缩小）</i>';
    }
    return '';
  }

  /* 字号数字框：滑块旁可直接输入 px，与滑块双向同步 */
  function bindPxInput(numSel, sliderSel, apply) {
    var el = $(numSel), sl = $(sliderSel);
    if (!el || !sl) return;
    var commit = function (commit) {
      var v = parseFloat(el.value);
      if (isNaN(v)) { if (commit) syncSizeUI(); return; }
      var px = Math.min(+sl.max, Math.max(+sl.min, Math.round(v)));
      apply(px);
      sl.value = px;
      commit ? saveNow() : saveLazy();
    };
    el.addEventListener('input', function () { commit(false); });
    el.addEventListener('change', function () { commit(true); });
    el.addEventListener('blur', saveNow);
  }

  /* 渲染后同步字号滑块的范围与数值（用户正在拖的不动，避免打断） */
  function syncSizeUI() {
    var t = $('#s-title');
    if (t) {
      /* 量程必须覆盖「实际可达」的标题字号：引擎把 titleScale 夹在 0.4–1.6，
         可达区间就是 基准 × 0.4 ~ 基准 × 1.6。之前按 0.6~1.45 固定算，
         titleScale 大于 1.45 时显示值必然越上限（画布字号却照旧按 titleScale 走）。 */
      var base = titleBasePx() * titleF();
      var lo = Math.max(24, Math.round(base * 0.4));
      var hi = Math.max(lo + 20, Math.round(base * 1.6));
      t.min = lo; t.max = hi; t.step = 1;
      if (document.activeElement !== t) t.value = Math.round(titleNominalPx());
      var nT = $('#n-title');
      if (nT) {
        nT.min = lo; nT.max = hi; nT.step = 1;   // 与滑杆量程保持一致
        if (document.activeElement !== nT) nT.value = Math.round(titleNominalPx());
      }
      $('#o-title').innerHTML = fmtPx(titleNominalPx(), actualPx('title'));
    }
    var bs = $('#s-bsize');
    if (bs && sel) {
      var rg = PX_RANGE[sel] || [10, 200];
      bs.min = rg[0]; bs.max = rg[1]; bs.step = 1;
      var blk = blockOf(sel);
      var nom = roleBasePx(sel) * (blk.scale || 1);
      if (document.activeElement !== bs) bs.value = Math.min(rg[1], Math.max(rg[0], Math.round(nom)));
      var nb = $('#n-bsize');
      if (nb && document.activeElement !== nb) nb.value = Math.min(rg[1], Math.max(rg[0], Math.round(nom)));
      $('#o-bsize').innerHTML = fmtPx(nom, actualPx(sel));
    }
    syncExportBtn();
  }

  /* ---------------- 构建控件 ---------------- */
  function buildRatios() {
    var box = $('#ratioPills');
    Object.keys(PL.RATIOS).forEach(function (k) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.ratio = k;
      b.textContent = k;
      b.addEventListener('click', function () {
        var r = PL.RATIOS[k];
        setSize(r[0], r[1]);
        zoom = 0;   // 换画幅回到适应窗口
        syncUI(); refresh(); save();
      });
      box.appendChild(b);
    });
  }

  function buildTemplates() {
    var grid = $('#tplGrid');
    PL.ORDER.forEach(function (id) {
      var el = document.createElement('button');
      el.type = 'button';
      el.className = 'tpl';
      el.dataset.id = id;
      el.innerHTML = '<canvas></canvas><span>' + PL.TEMPLATES[id].name + '</span>';
      el.addEventListener('click', function () {
        S.layout = id;
        syncUI(); refresh(); save();
      });
      grid.appendChild(el);
    });
  }

  function buildSeg(boxSel, items, key, after) {
    var box = $(boxSel);
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.val = it.id;
      b.textContent = it.name;
      b.addEventListener('click', function () {
        if (key) S.style[key] = it.id;
        syncUI(); refresh(); save();
        if (after) after();
      });
      box.appendChild(b);
    });
  }

  function allPresets() { return PRESETS.concat(S.style.customPresets || []); }

  /* 当前风格与哪套预设完全一致；有一项手动改过就返回空串（界面显示「自定义」）。
     派生而非存一个需要处处同步的字段，避免漏更新。 */
  function activePresetId() {
    var list = allPresets();
    for (var i = 0; i < list.length; i++) {
      var p = list[i], same = true;
      for (var j = 0; j < PRESET_KEYS.length; j++) {
        var k = PRESET_KEYS[j];
        if (p[k] !== S.style[k]) { same = false; break; }
      }
      if (same) return p.id;
    }
    return '';
  }

  function applyPreset(p) {
    if (!p) return;
    PRESET_KEYS.forEach(function (k) { S.style[k] = p[k]; });
    syncUI(); refresh(); save();
    toast('已应用「' + p.name + '」风格，可按 Ctrl+Z 撤销');
  }

  function buildPresets() {
    var box = $('#presetSeg');
    if (!box) return;
    box.innerHTML = '';
    PRESETS.forEach(function (p) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.val = p.id;
      b.textContent = p.name;
      b.addEventListener('click', function () { applyPreset(p); });
      box.appendChild(b);
    });
    var custom = $('#presetList');
    if (custom) {
      custom.innerHTML = '';
      (S.style.customPresets || []).forEach(function (p) {
        var row = document.createElement('div');
        row.className = 'presetRow';
        row.dataset.val = p.id;
        var nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.className = 'presetName';
        nameBtn.textContent = p.name;
        nameBtn.addEventListener('click', function () { applyPreset(p); });
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'presetDel';
        del.textContent = '×';
        del.title = '删除「' + p.name + '」';
        del.setAttribute('aria-label', '删除风格 ' + p.name);
        del.addEventListener('click', function () {
          S.style.customPresets = (S.style.customPresets || []).filter(function (x) { return x.id !== p.id; });
          syncUI(); refresh(); save();
          toast('已删除「' + p.name + '」风格，可按 Ctrl+Z 撤销');
        });
        row.appendChild(nameBtn); row.appendChild(del);
        custom.appendChild(row);
      });
    }
  }

  function buildFonts() {
    var items = Object.keys(PL.FONT_PAIRS).map(function (k) {
      return { id: k, name: PL.FONT_PAIRS[k].label };
    });
    buildSeg('#fontSeg', items, 'font');
  }

  function buildMasks() {
    buildSeg('#maskSeg', MASKS, 'mask', function () {
      // 强度被拉到 0 时，切换遮罩类型看不出任何变化，容易以为坏了：自动给一个可见的强度
      if (S.style.mask !== 'none' && Number(S.style.maskStrength) < 0.08) {
        S.style.maskStrength = 0.62;
        $('#s-mask').value = 62;
        $('#o-mask').textContent = '62%';
        refresh(); saveNow();
      }
    });
  }

  function buildTones() {
    buildSeg('#toneSeg', [{ id: 'light', name: '亮色文字' }, { id: 'dark', name: '深色文字' }], 'tone');
  }

  /* ---------------- 文字块：单独字体 / 字号 / 位移 ---------------- */
  function roleName(id) {
    for (var i = 0; i < PL.ROLES.length; i++) if (PL.ROLES[i].id === id) return PL.ROLES[i].name;
    return '';
  }

  function blockOf(role, create) {
    var b = S.style.blocks[role];
    if (!b && create) b = S.style.blocks[role] = {};
    return b || {};
  }

  function posOf(role, create) {
    var L = S.style.pos[S.layout];
    if (!L && create) L = S.style.pos[S.layout] = {};
    var p = L && L[role];
    if (!p && create) p = L[role] = {};
    return p || {};
  }

  function tidy(list, key) {
    var o = list[key];
    if (o && !Object.keys(o).length) delete list[key];
  }

  /* 换图/应用建议时清掉所有分块手动色，让文字跟随新 tone 重算。
     只删 color 字段，保留字体、字号、位移等其它分块设置。 */
  function clearBlockColors() {
    Object.keys(S.style.blocks).forEach(function (role) {
      delete S.style.blocks[role].color;
      tidy(S.style.blocks, role);
    });
  }

  function buildBlockChips() {
    var box = $('#blockChips');
    PL.ROLES.forEach(function (r) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.role = r.id;
      b.textContent = r.name;
      b.addEventListener('click', function (ev) {
        selectBlock(r.id, ev.shiftKey || ev.ctrlKey || ev.metaKey);
      });
      box.appendChild(b);
    });
  }

  function buildBlockFonts() {
    var selEl = $('#b-font');
    if (!selEl) return;
    var keep = selEl.value;
    selEl.innerHTML = '';
    var inherit = document.createElement('option');
    inherit.value = '';
    inherit.textContent = '跟随字体搭配';
    selEl.appendChild(inherit);
    Object.keys(PL.FAMILIES).forEach(function (k) {
      var op = document.createElement('option');
      op.value = k;
      op.textContent = PL.FAMILIES[k].label;
      selEl.appendChild(op);
    });
    selEl.value = keep;
  }

  function bindFontControls() {
    var input = $('#fontInput');
    if (input) input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      if (f) addFontFile(f);
      input.value = '';
    });
    var btn = $('#btnAddFont');
    if (btn) btn.addEventListener('click', function () { if (input) input.click(); });
  }

  // 字体搭配段 + 字体库列表 + 分块下拉，统一重建
  function rebuildFontUI() {
    if ($('#fontSeg')) {
      $('#fontSeg').innerHTML = '';
      buildFonts();
      markPressed('#fontSeg button');
    }
    buildBlockFonts();
    renderFontLib();
  }

  // 只重绘字体库列表（启动与运行时增删共用）
  function renderFontLib() {
    var lib = $('#fontLib');
    if (!lib) return;
    lib.innerHTML = '';
    var metas = Object.keys(S.style.fonts).map(function (id) { return S.style.fonts[id]; });
    metas.forEach(function (m) {
      var row = document.createElement('div');
      row.className = 'fontRow';
      row.setAttribute('data-fid', m.id);
      var nm = document.createElement('span');
      nm.className = 'fontName';
      nm.textContent = m.name;
      var del = document.createElement('button');
      del.className = 'fontDel';
      del.type = 'button';
      del.title = '删除字体 ' + m.name;
      del.textContent = '×';
      del.addEventListener('click', function () { removeFont(m.id); });
      row.appendChild(nm);
      row.appendChild(del);
      lib.appendChild(row);
    });
    var tip = $('#fontEmpty');
    if (tip) tip.hidden = metas.length > 0;
  }

  /* 选中集合工具：sel 始终等于集合最后一个（主选中） */
  function isSel(role) { return selRoles.indexOf(role) >= 0; }

  function setSelRoles(list) {
    // 去重 + 保序
    var out = [];
    (list || []).forEach(function (r) { if (r && out.indexOf(r) < 0) out.push(r); });
    selRoles = out;
    sel = out.length ? out[out.length - 1] : null;
    selOv = null;
    syncBlocks();
    syncOvList();
    updateOverlay();
  }

  function clearSel() {
    selRoles = [];
    sel = null;
    selOv = null;
    syncBlocks();
    syncOvList();
    updateOverlay();
  }

  /* additive：Shift/Ctrl 点击 → 追加或取消，不替换已有选择 */
  function selectBlock(role, additive) {
    if (!additive) { setSelRoles([role]); return; }
    var list = selRoles.slice();
    var i = list.indexOf(role);
    if (i >= 0) list.splice(i, 1); else list.push(role);
    setSelRoles(list);
  }

  /* ---------------- 装饰贴图（艺术字 / 印章） ---------------- */
  function ovOf(id) {
    for (var i = 0; i < S.overlays.length; i++) if (S.overlays[i].id === id) return S.overlays[i];
    return null;
  }

  /* 传给渲染引擎的装饰列表（贴上已加载的 Image 对象） */
  function ovRenderList() {
    return S.overlays.filter(function (o) { return !o.hidden; }).map(function (o) {
      return { cx: o.cx, cy: o.cy, size: o.size, rot: o.rot, img: ovImgs[o.id] };
    });
  }

  /* cx/cy 为画布宽高比例，size 为画布宽度比例，rot 为角度 */
  function ovGeom(o) {
    var W = designSize();
    var ow = o.size * W.W;
    return { cx: o.cx * W.W, cy: o.cy * W.H, w: ow, h: ow * o.ih / o.iw };
  }

  function ovHit(x, y) {
    for (var i = S.overlays.length - 1; i >= 0; i--) {   // 数组靠后的画在上层，先命中
      var o = S.overlays[i];
      if (o.hidden) continue;
      var g = ovGeom(o);
      var a = -(o.rot || 0) * Math.PI / 180;
      var dx = x - g.cx, dy = y - g.cy;
      var lx = dx * Math.cos(a) - dy * Math.sin(a);
      var ly = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(lx) <= g.w / 2 + 4 && Math.abs(ly) <= g.h / 2 + 4) return o.id;
    }
    return null;
  }

  function selectOv(id) {
    selOv = id;
    sel = null;
    selRoles = [];
    syncBlocks();
    syncOvList();
    updateOverlay();
  }

  function removeOv(id) {
    for (var i = 0; i < S.overlays.length; i++) {
      if (S.overlays[i].id === id) { S.overlays.splice(i, 1); break; }
    }
    delete ovImgs[id];
    if (selOv === id) selOv = null;
    syncOvList();
    updateOverlay();
    refresh();
    save();
    toast('已删除装饰');
  }

  function toggleOvHidden(id) {
    var o = ovOf(id);
    if (!o) return;
    o.hidden = !o.hidden;
    if (o.hidden && selOv === id) selOv = null;
    syncOvList();
    updateOverlay();
    refresh();
    save();
    toast(o.hidden ? '已隐藏装饰' : '已显示装饰');
  }

  function loadOvImg(o, cb) {
    var im = new Image();
    im.__src = o.src;
    im.onload = function () {
      ovImgs[o.id] = im;
      if (cb) cb();
      refreshMain();
    };
    im.src = o.src;
  }

  function addOvFiles(files) {
    var rejected = 0;
    Array.prototype.slice.call(files || []).forEach(function (f) {
      if (!isImageFile(f)) { rejected++; return; }
      var rd = new FileReader();
      rd.onerror = function () { toast('装饰图片读取失败，请重试', true); };
      rd.onload = function () {
        var im = new Image();
        im.onerror = function () { toast('装饰图片解码失败，换一张试试', true); };
        im.onload = function () {
          // 压到最长边 ≤ 800px 的 PNG（保留透明通道），控制 localStorage 体积
          var MAXD = 800;
          var k = Math.min(1, MAXD / Math.max(im.width, im.height));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(im.width * k));
          c.height = Math.max(1, Math.round(im.height * k));
          c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
          var src;
          try { src = c.toDataURL('image/png'); } catch (err) { src = rd.result; }

          var W = designSize();
          var o = {
            id: 'ov' + Date.now() + Math.floor(Math.random() * 1000),
            src: src,
            iw: im.width, ih: im.height,
            cx: 0.5, cy: 0.42,
            // 初始宽度：不超过画布宽 38%，高度不超过画布高 46%
            size: Math.min(0.38, 0.46 * W.H * (im.width / im.height) / W.W),
            rot: 0
          };
          S.overlays.push(o);
          syncOvList();
          updateOverlay();
          refresh();
          save();
          loadOvImg(o, function () {
            selectOv(o.id);
            toast('已添加装饰，拖到合适位置');
          });
        };
        im.src = rd.result;
      };
      rd.readAsDataURL(f);
    });
    if (rejected) toast('装饰只支持 JPG / PNG / WebP 图片', true);
  }

  function syncOvList() {
    var el = $('#ovList');
    if (!el) return;
    el.innerHTML = '';
    el.hidden = !S.overlays.length;
    S.overlays.forEach(function (o) {
      var it = document.createElement('div');
      it.className = 'ovItem' + (o.id === selOv ? ' on' : '') + (o.hidden ? ' off' : '');
      it.title = '点击选中，画布中拖动调整';
      var im = document.createElement('img');
      im.src = o.src;
      it.appendChild(im);
      var eye = document.createElement('button');
      eye.className = 'ovEye';
      eye.type = 'button';
      eye.textContent = o.hidden ? '显示' : '隐藏';
      eye.setAttribute('aria-label', o.hidden ? '显示装饰' : '隐藏装饰');
      eye.setAttribute('aria-pressed', String(!o.hidden));
      eye.title = o.hidden ? '显示这个装饰' : '隐藏这个装饰';
      eye.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleOvHidden(o.id);
      });
      it.appendChild(eye);
      var del = document.createElement('button');
      del.className = 'ovDel';
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', '删除装饰');
      del.title = '删除';
      del.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeOv(o.id);
      });
      it.appendChild(del);
      it.addEventListener('click', function () {
        selectOv(o.id);
        refreshMain();
      });
      el.appendChild(it);
    });
  }

  /* 底图以外的元素清单：只列版式自带元素，贴图归「装饰」区管理 */
  function syncElemList() {
    var el = $('#elemList');
    if (!el) return;
    el.innerHTML = '';

    var sealRow = document.createElement('div');
    var sealOff = !!S.style.sealOff;
    var isFest = S.layout === 'festv' || S.layout === 'festg' || S.layout === 'paper' || S.layout === 'warmtype';
    var sealName = document.createElement('span');
    sealName.className = 'elemName';
    sealName.textContent = '印章';
    sealRow.appendChild(sealName);
    if (!isFest) {
      // 非节日版式没有印章：置灰并说明，不提供无意义的开关
      sealRow.className = 'elemRow disabled';
      var sealNote = document.createElement('span');
      sealNote.className = 'elemNote';
      sealNote.textContent = '当前版式没有印章';
      sealRow.appendChild(sealNote);
    } else {
      sealRow.className = 'elemRow' + (sealOff ? ' off' : '');
      var sealBtn = document.createElement('button');
      sealBtn.className = 'elemBtn';
      sealBtn.type = 'button';
      sealBtn.textContent = sealOff ? '显示' : '隐藏';
      sealBtn.setAttribute('aria-pressed', String(!sealOff));
      sealBtn.title = '只隐藏节日版式的印章，不影响框线和饰线';
      sealBtn.addEventListener('click', function () {
        S.style.sealOff = !S.style.sealOff;
        syncElemList();
        refresh();
        save();
        toast(S.style.sealOff ? '已隐藏印章' : '已显示印章');
      });
      sealRow.appendChild(sealBtn);
    }
    el.appendChild(sealRow);

    var decorRow = document.createElement('div');
    var decorOff = !!S.style.decorOff;
    decorRow.className = 'elemRow' + (decorOff ? ' off' : '');
    var decorName = document.createElement('span');
    decorName.className = 'elemName';
    decorName.textContent = '版式元素（框线 / 饰线）';
    var decorBtn = document.createElement('button');
    decorBtn.className = 'elemBtn';
    decorBtn.type = 'button';
    decorBtn.textContent = decorOff ? '显示' : '隐藏';
    decorBtn.setAttribute('aria-pressed', String(!decorOff));
    decorBtn.title = '隐藏版式自带的框线和饰线，不影响印章';
    decorBtn.addEventListener('click', function () {
      S.style.decorOff = !S.style.decorOff;
      syncElemList();
      refresh();
      save();
      toast(S.style.decorOff ? '已隐藏框线与饰线' : '已显示框线与饰线');
    });
    decorRow.appendChild(decorName);
    decorRow.appendChild(decorBtn);
    el.appendChild(decorRow);
  }

  function bindOvControls() {
    var btn = $('#btnAddOv'), input = $('#ovInput');
    if (!btn || !input) return;
    btn.addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () {
      addOvFiles(input.files);
      input.value = '';
    });

    /* 装饰区拖拽：落在装饰区的文件归装饰处理，并阻止冒泡到 document，
       否则会被全局底图 drop 接走（还会提示成底图的格式错误）。
       列表为空时 #ovList 是隐藏的，落点扩到整个「装饰」区，空态也能拖。 */
    var list = $('#ovList');
    var zone = (list && list.closest('.sec')) || list;
    if (zone) {
      ['dragenter', 'dragover'].forEach(function (ev) {
        zone.addEventListener(ev, function (e) {
          if (!isFileDrag(e)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        });
      });
      zone.addEventListener('drop', function (e) {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();   // 全局底图 drop 不该接管落在装饰区的文件
        showDropMask(false);
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length) addOvFiles(files);
      });
    }
  }

  function syncBlocks() {
    var multi = selRoles.length > 1;
    document.querySelectorAll('#blockChips button').forEach(function (b) {
      var r = b.dataset.role;
      var has = !!(S.content[r] || '').trim();
      var styled = Object.keys(blockOf(r)).length > 0 || Object.keys(posOf(r)).length > 0;
      b.classList.toggle('on', isSel(r));
      b.classList.toggle('dim', !has);
      b.classList.toggle('mod', styled);
    });
    markPressed('#blockChips button');

    $('#blockEmpty').hidden = !!sel;
    $('#blockBox').hidden = !sel;
    if (!sel) { $('#posVal').textContent = 'X 0 px · Y 0 px'; return; }

    var b = blockOf(sel);
    $('#b-font').value = b.font || '';
    $('#b-font').options[0].textContent = '跟随字体搭配 · ' + (PL.FONT_PAIRS[S.style.font] || {}).label;
    $('#b-color').value = b.color ? normalizeHex(b.color) : blockColor(sel);

    var p = posOf(sel);
    $('#posVal').textContent = multi
      ? '已选 ' + selRoles.length + ' 块'
      : fmtPos(p);

    // 多选时字号含义会歧义（各块基准字号不同），先只允许单选调整
    var sizeLocked = multi;
    $('#s-bsize').disabled = sizeLocked;
    $('#n-bsize').disabled = sizeLocked;
    $('#s-bsize').title = sizeLocked ? '多选时请单选调整字号' : '';
    $('#n-bsize').title = sizeLocked ? '多选时请单选调整字号' : '';
    var multiNote = $('#multiNote');
    if (multiNote) multiNote.hidden = !sizeLocked;

    syncSizeUI();
  }

  function bindBlockControls() {
    /* 字体 / 颜色：多选时统一应用到所有选中块 */
    $('#b-font').addEventListener('change', function () {
      if (!selRoles.length) return;
      var v = this.value;
      selRoles.forEach(function (role) {
        var b = blockOf(role, true);
        if (v) b.font = v; else delete b.font;
        tidy(S.style.blocks, role);
      });
      refresh(); save();
    });

    $('#s-bsize').addEventListener('input', function () {
      if (!sel || selRoles.length > 1) return;
      var px = parseFloat(this.value);
      var base = roleBasePx(sel) || 1;
      var v = Math.min(3, Math.max(0.25, px / base));
      var b = blockOf(sel, true);
      if (Math.abs(v - 1) < 0.02) delete b.scale; else b.scale = v;
      tidy(S.style.blocks, sel);
      $('#o-bsize').innerHTML = fmtPx(px, actualPx(sel));
      refresh(); saveLazy();
    });
    ['change', 'pointerup', 'keyup', 'blur'].forEach(function (ev) {
      $('#s-bsize').addEventListener(ev, saveNow);
    });

    /* 分块颜色：input 拖动取色实时预览，change 落盘 */
    $('#b-color').addEventListener('input', function () {
      if (!selRoles.length) return;
      var v = this.value;
      selRoles.forEach(function (role) { blockOf(role, true).color = v; });
      refresh(); saveLazy();
    });
    $('#b-color').addEventListener('change', saveNow);
    $('#btnClearColor').addEventListener('click', function () {
      if (!selRoles.length) return;
      selRoles.forEach(function (role) {
        var b = blockOf(role);
        delete b.color;
        tidy(S.style.blocks, role);
      });
      syncBlocks(); refresh(); save();
    });

    /* 分块字号数字框 */
    bindPxInput('#n-bsize', '#s-bsize', function (px) {
      if (!sel || selRoles.length > 1) return;
      var base = roleBasePx(sel) || 1;
      var v = Math.min(3, Math.max(0.25, px / base));
      var b = blockOf(sel, true);
      if (Math.abs(v - 1) < 0.02) delete b.scale; else b.scale = v;
      tidy(S.style.blocks, sel);
      $('#o-bsize').innerHTML = fmtPx(px, actualPx(sel));
      refresh();
    });

    $('#btnResetPos').addEventListener('click', function () {
      if (!selRoles.length) return;
      resetPos(selRoles.slice());
      toast((selRoles.length > 1 ? '所选 ' + selRoles.length + ' 块位置已归零' : roleName(sel) + ' 位置已归零') + '，可按 Ctrl+Z 撤销');
    });

    $('#btnResetAll').addEventListener('click', function () {
      S.style.blocks = {};
      S.style.pos = {};
      syncBlocks(); refresh(); save();
      toast('已清除文字微调（分块字体、颜色与位移），可按 Ctrl+Z 撤销');
    });
  }

  /* 位移显示：与方向键一致，按画布短边折算成 px 并带正负号 */
  function fmtPos(p) {
    var s = designSize(), unit = Math.min(s.W, s.H);
    var x = Math.round((p.dx || 0) * unit), y = Math.round((p.dy || 0) * unit);
    return 'X ' + (x > 0 ? '+' : '') + x + ' px · Y ' + (y > 0 ? '+' : '') + y + ' px';
  }

  /* 复位位移：可传单个 role 或 role 数组 */
  function resetPos(roles) {
    var L = S.style.pos[S.layout];
    if (L) {
      (Array.isArray(roles) ? roles : [roles]).forEach(function (r) { delete L[r]; });
      if (!Object.keys(L).length) delete S.style.pos[S.layout];
    }
    refresh(); save();
  }

  /* ---------------- 文案输入 ---------------- */
  var FIELD_MAP = [
    { sel: '#f-kicker', key: 'kicker', max: 48, label: '眉标', count: '#c-kicker' },
    { sel: '#f-title', key: 'title', max: 64, label: '标题', count: '#c-title' },
    { sel: '#f-sub', key: 'sub', max: 80, label: '副标题', count: '#c-sub' },
    { sel: '#f-body', key: 'body', max: 260, label: '正文', count: '#c-body' },
    { sel: '#f-footer', key: 'footer', max: 80, label: '落款', count: '#c-footer' }
  ];

  /* 撤销后把输入框的值与状态重新对齐 */
  function syncFields() {
    FIELD_MAP.forEach(function (f) {
      var el = $(f.sel);
      if (el) el.value = S.content[f.key] || '';
    });
    updateCounts();
  }

  function updateCounts() {
    FIELD_MAP.forEach(function (f) {
      var el = $(f.sel), out = $(f.count);
      if (!el || !out) return;
      var n = el.value.length;
      out.textContent = n >= f.max ? n + ' / ' + f.max + ' · 已达上限' : n + ' / ' + f.max;
      out.classList.toggle('near', n >= f.max * 0.9 && n < f.max);
      out.classList.toggle('full', n >= f.max);
    });
  }

  function bindFields() {
    FIELD_MAP.forEach(function (f) {
      var el = $(f.sel);
      el.value = S.content[f.key] || '';
      el.addEventListener('input', function () {
        S.content[f.key] = el.value;
        updateCounts();
        dismissDemo();
        refresh(); saveLazy();
      });
      // 逐字输入撞到上限时给出明确提示，不再静默吞字
      el.addEventListener('keydown', function (e) {
        if (el.value.length < f.max || e.ctrlKey || e.metaKey || e.altKey) return;
        if ((el.selectionEnd || 0) > (el.selectionStart || 0)) return;
        if (e.key.length === 1 || e.key === 'Enter' || e.key === 'Process') {
          toast(f.label + '最多 ' + f.max + ' 字，已截断');
        }
      });
      // 粘贴被 maxlength 截断时给出明确提示
      el.addEventListener('paste', function (e) {
        var text = (e.clipboardData && e.clipboardData.getData('text')) || '';
        var start = el.selectionStart || 0, end = el.selectionEnd || 0;
        if (text && el.value.length - (end - start) + text.length > f.max) {
          setTimeout(function () {
            toast(f.label + '最多 ' + f.max + ' 字，已截断');
          }, 0);
        }
      });
    });
    updateCounts();
  }

  /* 首次进入的示例内容提示：关闭提示条只收条，标签留到第一次编辑 */
  function closeDemoBar() {
    var bar = $('#demoBar');
    if (bar) bar.hidden = true;
  }

  function dismissDemo() {
    closeDemoBar();
    var tag = $('#demoTag');
    if (tag) tag.hidden = true;
  }

  /* ---------------- 底图 ---------------- */
  function bindImage() {
    var drop = $('#drop');
    var input = $('#fileInput');

    drop.addEventListener('click', function (e) {
      if (e.target.closest('.dropActions')) return;
      // 有底图时点击缩略图只做预览，换图请用「更换图片」按钮
      if (img || e.target.closest('#dropFilled')) return;
      input.click();
    });
    drop.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!img) input.click();
      }
    });
    input.addEventListener('change', function () {
      if (input.files && input.files[0]) setImageFromFile(input.files[0]);
      input.value = '';
    });

    /* 底图区自身的拖拽只做高亮；落点统一由 document 级接管（bindGlobalDrop），
       避免同一 drop 事件被处理两次。 */
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) {
        if (isFileDrag(e)) drop.classList.add('over');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { drop.classList.remove('over'); });
    });

    document.addEventListener('paste', function (e) {
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') === 0) {
          setImageFromFile(items[i].getAsFile());
          toast('已粘贴图片');
          break;
        }
      }
    });

    $('#btnReplace').addEventListener('click', function (e) { e.stopPropagation(); input.click(); });
    $('#btnClearImg').addEventListener('click', function (e) {
      e.stopPropagation();
      ++imgLoadSeq;   // 作废在途解码，防止旧图在移除后又冒出来
      img = null; imgName = ''; imgSrcFull = ''; analysis = null; S.imgData = '';
      imgDownscaled = null;
      S.bg = { scale: 1, dx: 0, dy: 0 };
      setBgMode(false);
      $('#dropEmpty').hidden = false;
      $('#dropFilled').hidden = true;
      $('#imgMeta').textContent = '未选择';
      syncBgUI();
      refresh(); save();
      toast('已移除底图');
    });

    $('#btnDemo').addEventListener('click', function () {
      // procedural 的色相由 rng 首值决定：hue ≈ (seed*16807 % M) / M * 360，
      // 种子必须铺满 1..127772 才能让色相覆盖全 360°，旧范围 100..9199 只有 0°~25°
      var seed = Math.floor(Math.random() * SAMPLE_SEED_MAX) + 1;
      var url = PL.makeSample(seed, 900, 1100, Math.floor(Math.random() * 4));
      loadImage(url, '示例底图 #' + seed);
    });
  }

  function setImageFromFile(file) {
    if (!isImageFile(file)) { toast('只支持 JPG / PNG / WebP 图片', true); return; }
    var my = ++imgLoadSeq;   // 读取阶段就占位，慢 FileReader 不会覆盖后选的图
    var r = new FileReader();
    r.onerror = function () { toast('图片读取失败，换一张试试', true); };
    r.onload = function (e) { loadImage(e.target.result, file.name, false, false, null, my); };
    r.readAsDataURL(file);
  }

  /* 底图只接受三种格式：文件类型优先，取不到类型时退回看扩展名 */
  var IMG_TYPES = { 'image/jpeg': 1, 'image/jpg': 1, 'image/png': 1, 'image/webp': 1 };
  function isImageFile(f) {
    if (!f) return false;
    if (IMG_TYPES[(f.type || '').toLowerCase()]) return true;
    return /\.(jpe?g|png|webp)$/i.test(f.name || '');
  }

  /* ---------------- 全局拖拽落点 ----------------
     document 级统一接管 dragover/drop：阻止浏览器把拖入的图片当页面打开；
     拖到画布区域时显示投放遮罩。左上角底图区只保留高亮，落点也走这里，
     保证一个 drop 事件只被处理一次。 */
  function isFileDrag(e) {
    var dt = e.dataTransfer;
    if (!dt || !dt.types) return false;
    for (var i = 0; i < dt.types.length; i++) if (dt.types[i] === 'Files') return true;
    return false;
  }

  function overCanvas(e) {
    var wrap = document.querySelector('.canvasWrap');
    if (!wrap) return false;
    var r = wrap.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right &&
           e.clientY >= r.top && e.clientY <= r.bottom;
  }

  function showDropMask(on) {
    var m = $('#dropMask');
    if (m) m.hidden = !on;
  }

  function bindGlobalDrop() {
    document.addEventListener('dragover', function (e) {
      if (!isFileDrag(e)) return;
      e.preventDefault();   // 不阻止默认行为的话，松手会直接打开图片
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      showDropMask(overCanvas(e));
    });
    document.addEventListener('dragleave', function (e) {
      if (!e.relatedTarget) showDropMask(false);   // 拖出窗口
    });
    document.addEventListener('dragend', function () { showDropMask(false); });
    document.addEventListener('drop', function (e) {
      if (!isFileDrag(e)) { showDropMask(false); return; }
      e.preventDefault();
      showDropMask(false);
      var f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      if (!isImageFile(f)) { toast('只支持 JPG / PNG / WebP 图片', true); return; }
      setImageFromFile(f);
    });
  }

  /* 底图解码是异步的：快速连续换图 / 移除 / 撤销时，旧请求可能后完成。
     用 imgLoadSeq 保证只有最后一次发起的请求能改状态；过期的回调仍调 onDone
     让 applyState 的收尾计数不卡住（它有自己的 restoreToken 校验）。
     boot：启动时的初始底图，只重设历史基线、不算一步可撤销操作 */
  function loadImage(src, name, silent, boot, onDone, ticket, onFail) {
    var my = ticket != null ? ticket : ++imgLoadSeq;
    function stale() { return my !== imgLoadSeq; }
    var im = new Image();
    im.onload = function () {
      if (stale()) { if (onDone) onDone(); return; }
      try {
        // 启动底图解码期间用户可能已经改过内容：先结算这些未提交的操作，
        // 否则下面的 histRebase 会把它们从历史里清掉（界面已变，却撤销不回去）。
        if (boot) commitSegment();
        var an = PL.analyze(im);
        im.__fullSrc = src;
        img = im;
        imgName = name || '底图';
        imgSrcFull = src;
        analysis = an;

        $('#thumb').src = src;
        $('#dropEmpty').hidden = true;
        $('#dropFilled').hidden = false;
        $('#imgMeta').textContent = im.width + '×' + im.height;
        syncBgUI();

        if (!silent) S.imgData = shrinkImage(im);
        if (!silent) syncImgSizeTip();
        if (!S.style.accent) syncAccentInput();
        var switched = silent ? '' : autoTone();
        // 用户主动换图：清掉分块手动色，让所有文字跟随新底图重算
        if (!silent) clearBlockColors();
        refresh();
        if (switched) toast(switched);

        // 上传/换图以前不会主动落盘，下一次操作才顺带保存；这里补上
        if (!silent) {
          if (boot) { writeState(); syncBlocks(); }
          else save();
        }
        if (boot) histRebase();
      } catch (e) {
        if (onFail) { onFail(e); return; }
        toast('图片处理失败，请换一张图片', true);
        return;
      }
      if (onDone) onDone();
    };
    im.onerror = function () {
      if (stale()) { if (onDone) onDone(); return; }
      if (onFail) { onFail(new Error('image decode failed')); return; }
      if (boot && S.imgData) {
        // 启动底图解码失败：清掉存档里的坏数据，避免每次启动都失败
        img = null; imgName = ''; imgSrcFull = ''; analysis = null; S.imgData = '';
        imgDownscaled = null;
        S.bg = { scale: 1, dx: 0, dy: 0 };
        setBgMode(false);
        $('#dropEmpty').hidden = false;
        $('#dropFilled').hidden = true;
        $('#imgMeta').textContent = '未选择';
        $('#thumb').removeAttribute('src');
        syncBgUI();
        writeState();
        histRebase();
        refresh();
        toast('底图数据已损坏，已清除，请重新选择底图', true);
      } else {
        toast('图片读取失败，换一张试试', true);
      }
      if (boot) commitSegment();
      if (boot) histRebase();
      if (onDone) onDone();
    };
    im.src = src;
  }

  /* 存一份小尺寸底图，刷新后仍能看到同样的画面 */
  /* 存一份底图：最长边 1920、JPEG 0.84，保证刷新后 2× 导出仍有足够像素；
     只有超过上限才压缩，并在底图区说明「会放大」。 */
  var IMG_MAX_SIDE = 1920;
  var imgDownscaled = null;   // 本次会话里被压缩后的尺寸（未压缩为 null）

  function shrinkImage(im) {
    var k = Math.min(1, IMG_MAX_SIDE / Math.max(im.width, im.height));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(im.width * k));
    c.height = Math.max(1, Math.round(im.height * k));
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    imgDownscaled = k < 1 ? { w: c.width, h: c.height } : null;
    try { return c.toDataURL('image/jpeg', 0.84); } catch (e) { imgDownscaled = null; return ''; }
  }

  /* 底图区提示：只有真的压过才显示，避免误导 */
  function syncImgSizeTip() {
    var tip = $('#imgCompressTip');
    if (!tip) return;
    if (imgDownscaled) {
      tip.hidden = false;
      tip.textContent = '已压缩到 ' + imgDownscaled.w + '×' + imgDownscaled.h + '，导出会放大';
    } else {
      tip.hidden = true;
      tip.textContent = '';
    }
  }

  /* 底图明暗决定文字明暗：每次换图都按新图重设，与智能建议共用 PL.toneForLum。
     去掉原来的 0.34/0.56 死区——落在中间调时也跟新图走，避免文字颜色不随图变化。 */
  function autoTone() {
    if (!analysis) return '';
    var cur = S.style.tone;
    var next = PL.toneForLum(analysis.lum);
    if (next === cur) return '';
    S.style.tone = next;
    syncUI();
    // 素纸竖题恒为暖纸墨色，不随底图翻转，弹「已改用亮色文字」会与实际画面矛盾
    if (S.layout === 'paper') return '';
    return next === 'dark' ? '底图偏亮，已自动改用深色文字' : '底图偏暗，已自动改用亮色文字';
  }

  function normalizeHex(c) {
    if (!c) return '#ffffff';
    if (c.charAt(0) === '#') return c;
    var d = document.createElement('canvas').getContext('2d');
    d.fillStyle = c;
    return d.fillStyle;
  }

  /* 没有手动色时，色块显示当前 tone 的主题字色，而不是写死的白色。
     主题色只在 render 的 buildPalette 里定义，这里直接取同一个来源。 */
  function themeInk() {
    var pal = PL.buildPalette ? PL.buildPalette(S.style, analysis) : null;
    return pal && pal.ink ? normalizeHex(pal.ink) : '#ffffff';
  }

  /* 自动强调色与画布共用 buildPalette 的对比度收敛结果；手动色仍原样显示。 */
  function syncAccentInput() {
    if (S.style.accent) $('#accentColor').value = normalizeHex(S.style.accent);
    else if (analysis && PL.buildPalette) {
      $('#accentColor').value = normalizeHex(PL.buildPalette(S.style, analysis).accent);
    }
  }

  /* 把 ink2/ink3 这类带透明度的字色合成到主题底色上，得到 color input 能显示的实色。 */
  function flattenColor(c, bg) {
    var cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    var x = cv.getContext('2d');
    x.fillStyle = bg || '#000000';
    x.fillRect(0, 0, 1, 1);
    x.fillStyle = c || '#000000';
    x.fillRect(0, 0, 1, 1);
    var d = x.getImageData(0, 0, 1, 1).data;
    return '#' + [d[0], d[1], d[2]].map(function (v) {
      return ('0' + v.toString(16)).slice(-2);
    }).join('');
  }

  /* 当前字块实际用的颜色。渲染层已经把每块最终 color 记录在 __blocks 上，
     没有手动色时直接读它；还没渲染过才回落到主题主字色。 */
  function blockColor(role) {
    var cv = $('#poster');
    var boxes = cv && cv.__blocks;
    var pal = cv && cv.__palette;
    if (boxes) {
      for (var i = 0; i < boxes.length; i++) {
        if (boxes[i].role === role && boxes[i].color) {
          return flattenColor(boxes[i].color, pal && pal.panel);
        }
      }
    }
    return themeInk();
  }

  /* ---------------- 底图变换 ----------------
     缩放 + 平移存在 S.bg 里（跟着底图走，换版式 / 撤销 / 导出都一致）。
     画布操作单独用一个「调整模式」，避免和文字块、装饰的点击选择抢事件。 */
  function syncBgUI() {
    var box = $('#bgTool');
    if (!box) return;
    var has = !!img;
    if (!has) bgMode = false;
    box.hidden = !has;
    var empty = $('#canvasEmpty');
    if (empty) empty.hidden = has;
    var drop = $('#drop');
    if (drop) drop.setAttribute('aria-label', has ? '底图预览，使用「更换图片」按钮换底图' : '上传底图');
    var sc = Math.round((S.bg.scale || 1) * 100);
    var sl = $('#s-bgScale'), num = $('#n-bgScale'), out = $('#o-bgScale');
    if (sl && document.activeElement !== sl) sl.value = sc;
    if (num && document.activeElement !== num) num.value = sc;
    if (out) out.textContent = sc + '%';
    var btn = $('#btnBgMove');
    if (btn) {
      btn.disabled = !has;
      btn.classList.toggle('on', bgMode);
      btn.setAttribute('aria-pressed', String(bgMode));
      btn.title = has ? '' : '先选择底图，才能调整位置';
      btn.textContent = bgMode ? '✓ 调整中 · 点此结束' : '调整底图位置';
    }
    syncImgSizeTip();
  }

  function applyBgScale(pct, commit) {
    S.bg.scale = clampNum(pct / 100, 0.2, 5, 1);
    var p = Math.round(S.bg.scale * 100);
    $('#o-bgScale').textContent = p + '%';
    $('#s-bgScale').value = p;
    var nEl = $('#n-bgScale');
    if (nEl && document.activeElement !== nEl) nEl.value = p;   // 别打断正在输入的人
    refresh();
    commit ? saveNow() : saveLazy();
  }

  function resetBg() {
    S.bg = { scale: 1, dx: 0, dy: 0 };
    syncBgUI();
    refresh(); save();
    toast('底图已恢复铺满、居中');
  }

  function bindBgControls() {
    var sl = $('#s-bgScale'), num = $('#n-bgScale');
    if (!sl || !num) return;
    sl.addEventListener('input', function () { applyBgScale(+this.value, false); });
    ['change', 'pointerup', 'keyup', 'blur'].forEach(function (ev) {
      sl.addEventListener(ev, saveNow);
    });
    num.addEventListener('input', function () {
      var v = parseFloat(this.value);
      if (!isNaN(v)) applyBgScale(v, false);
    });
    num.addEventListener('change', function () {
      var v = parseFloat(this.value);
      if (isNaN(v)) { syncBgUI(); return; }
      applyBgScale(v, true);
      num.value = Math.round(S.bg.scale * 100);   // 越界值收敛后回填真实值
    });
    num.addEventListener('blur', function () { saveNow(); syncBgUI(); });
    $('#btnBgMove').addEventListener('click', function () { setBgMode(!bgMode); });
    $('#btnBgReset').addEventListener('click', resetBg);
  }

  /* 进入 / 退出调整模式：与文字、装饰的选中状态互斥，避免同时出现两套选框 */
  function setBgMode(on) {
    if (on && !img) { toast('请先上传或选一张示例底图'); return; }
    bgMode = !!on;
    if (bgMode) {
      clearSel();
      hover = null;
      var cv = $('#poster');
      if (cv) cv.classList.remove('pick');
    }
    syncBgUI();
    updateOverlay();
  }

  /* 画布选框：整幅虚线框 + 右下角缩放点 */
  function paintBgSel(ovl) {
    if (!bgMode || !img) return false;
    var cr = $('#poster').getBoundingClientRect();
    var wr = $('.canvasWrap').getBoundingClientRect();
    var box = document.createElement('div');
    box.className = 'bgSel';
    box.style.left = (cr.left - wr.left) + 'px';
    box.style.top = (cr.top - wr.top) + 'px';
    box.style.width = cr.width + 'px';
    box.style.height = cr.height + 'px';
    var label = document.createElement('b');
    label.textContent = '底图 ' + Math.round(S.bg.scale * 100) + '% · 拖动取景 / 右下角缩放';
    box.appendChild(label);
    var dot = document.createElement('i');
    dot.className = 'ovDot scale';
    box.appendChild(dot);
    ovl.appendChild(box);
    return true;
  }

  /* 右下角圆点的命中区（设计坐标），其余画布区域都算拖动底图 */
  function bgHandleHit(x, y) {
    if (!bgMode) return null;
    var W = designSize();
    var cr = $('#poster').getBoundingClientRect();
    var k = cr.width / W.W;          // 屏幕px / 设计px
    var m = 16 / k, r = 21 / k;
    if (Math.hypot(x - (W.W - m), y - (W.H - m)) <= r) return 'scale';
    if (x >= 0 && x <= W.W && y >= 0 && y <= W.H) return 'move';
    return null;
  }

  function startBgDrag(mode, d, e) {
    var W = designSize();
    drag = {
      bg: true, mode: mode,
      x: d.x, y: d.y, cx: e.clientX, cy: e.clientY,
      odx: S.bg.dx || 0, ody: S.bg.dy || 0,
      oscale: S.bg.scale || 1,
      // 缩放以画布中心为锚点，与渲染里的中心锚点保持一致
      dist0: Math.max(8, Math.hypot(d.x - W.W / 2, d.y - W.H / 2)),
      active: mode !== 'move'
    };
    $('#poster').classList.add('dragging');
    try { $('#poster').setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  }

  /* ---------------- 画布交互：拖动文字微调 ---------------- */
  var drag = null;
  var hover = null;

  function designSize() {
    if (S.size && S.size.w > 0 && S.size.h > 0) return { W: S.size.w, H: S.size.h };
    var r = PL.RATIOS[S.ratio] || PL.RATIOS['3:4'];
    return { W: r[0], H: r[1] };
  }

  function roleRects(role) {
    var all = $('#poster').__blocks || [];
    var out = [];
    for (var i = 0; i < all.length; i++) if (all[i].role === role) out.push(all[i]);
    return out;
  }

  function paintRole(ovl, role, cls, withLabel) {
    var rects = roleRects(role);
    if (!rects.length) return false;
    var cr = $('#poster').getBoundingClientRect();
    var wr = $('.canvasWrap').getBoundingClientRect();
    var k = cr.width / designSize().W;

    rects.forEach(function (r, i) {
      var el = document.createElement('i');
      el.className = cls;
      el.style.left = (cr.left - wr.left + r.x * k) + 'px';
      el.style.top = (cr.top - wr.top + r.y * k) + 'px';
      el.style.width = Math.max(2, r.w * k) + 'px';
      el.style.height = Math.max(2, r.h * k) + 'px';
      if (withLabel && i === 0) {
        var b = document.createElement('b');
        b.textContent = roleName(role);
        el.appendChild(b);
      }
      ovl.appendChild(el);
    });
    return true;
  }

  /* 一组文字块的包围盒（设计坐标） */
  function unionBox(roles) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, any = false;
    (roles || []).forEach(function (role) {
      roleRects(role).forEach(function (r) {
        any = true;
        x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
        x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
      });
    });
    return any ? { x0: x0, y0: y0, x1: x1, y1: y1 } : null;
  }

  /* 多选时的虚线外包围盒：说明对齐/拖动是相对这一组 */
  function paintMultiBox(ovl) {
    if (selRoles.length < 2) return false;
    var b = unionBox(selRoles);
    if (!b) return false;
    var cr = $('#poster').getBoundingClientRect();
    var wr = $('.canvasWrap').getBoundingClientRect();
    var k = cr.width / designSize().W;
    var el = document.createElement('div');
    el.className = 'multiBox';
    el.style.left = (cr.left - wr.left + b.x0 * k - 3) + 'px';
    el.style.top = (cr.top - wr.top + b.y0 * k - 3) + 'px';
    el.style.width = Math.max(4, (b.x1 - b.x0) * k + 6) + 'px';
    el.style.height = Math.max(4, (b.y1 - b.y0) * k + 6) + 'px';
    var tag = document.createElement('b');
    tag.textContent = selRoles.length + ' 块';
    el.appendChild(tag);
    ovl.appendChild(el);
    return true;
  }

  /* 框选矩形 */
  function paintMarquee(ovl) {
    if (!drag || !drag.marquee || !drag.active) return false;
    var cr = $('#poster').getBoundingClientRect();
    var wr = $('.canvasWrap').getBoundingClientRect();
    var k = cr.width / designSize().W;
    var x0 = Math.min(drag.x0, drag.x1), y0 = Math.min(drag.y0, drag.y1);
    var x1 = Math.max(drag.x0, drag.x1), y1 = Math.max(drag.y0, drag.y1);
    var el = document.createElement('div');
    el.className = 'marquee';
    el.style.left = (cr.left - wr.left + x0 * k) + 'px';
    el.style.top = (cr.top - wr.top + y0 * k) + 'px';
    el.style.width = Math.max(1, (x1 - x0) * k) + 'px';
    el.style.height = Math.max(1, (y1 - y0) * k) + 'px';
    ovl.appendChild(el);
    return true;
  }

  /* 拖动时若元素中心接近画布中轴，显示水平/垂直提示线 */
  function paintGuides(ovl) {
    if (!drag) return false;
    var W = designSize();
    var cr = $('#poster').getBoundingClientRect();
    var wr = $('.canvasWrap').getBoundingClientRect();
    var k = cr.width / W.W;
    var tol = 7 / k;   // 7 屏幕px 容差（折算成设计 px）
    var showV = false, showH = false;

    if (drag.bg) {
      var ub = Math.min(W.W, W.H);
      var eff = $('#poster').__bgEff || { dx: S.bg.dx || 0, dy: S.bg.dy || 0 };
      showV = Math.abs(eff.dx * ub) < tol;
      showH = Math.abs(eff.dy * ub) < tol;
    } else if (drag.ov) {
      var o = ovOf(drag.ov);
      if (o) {
        var g = ovGeom(o);
        showV = Math.abs(g.cx - W.W / 2) < tol;
        showH = Math.abs(g.cy - W.H / 2) < tol;
      }
    } else if (drag.roles || drag.role) {
      var b = unionBox(drag.roles || [drag.role]);
      if (b) {
        showV = Math.abs((b.x0 + b.x1) / 2 - W.W / 2) < tol;
        showH = Math.abs((b.y0 + b.y1) / 2 - W.H / 2) < tol;
      }
    }
    if (!showV && !showH) return false;

    var left = cr.left - wr.left, top = cr.top - wr.top;
    if (showV) {
      var v = document.createElement('i');
      v.className = 'guide v';
      v.style.left = (left + W.W / 2 * k) + 'px';
      ovl.appendChild(v);
    }
    if (showH) {
      var h = document.createElement('i');
      h.className = 'guide h';
      h.style.top = (top + W.H / 2 * k) + 'px';
      ovl.appendChild(h);
    }
    return true;
  }

  /* ---------------- 对齐（文字块 / 装饰通用） ----------------
     单个文字块 / 装饰 → 相对画布；
     多选文字块 → 相对选中集合的包围盒（左、右、上、下、水平中线、垂直中线） */
  function alignSel(kind) {
    var W = designSize();

    if (selOv) {
      var o = ovOf(selOv);
      if (!o) return;
      var g = ovGeom(o);
      if (kind === 'left') o.cx = (g.w / 2) / W.W;
      else if (kind === 'hcenter') o.cx = 0.5;
      else if (kind === 'right') o.cx = (W.W - g.w / 2) / W.W;
      else if (kind === 'top') o.cy = (g.h / 2) / W.H;
      else if (kind === 'vcenter') o.cy = 0.5;
      else if (kind === 'bottom') o.cy = (W.H - g.h / 2) / W.H;
      else return;
      o.cx = Math.round(o.cx * 5000) / 5000;
      o.cy = Math.round(o.cy * 5000) / 5000;
      refresh();
      save();
      return;
    }

    if (!selRoles.length) return;
    var unit = Math.min(W.W, W.H);

    /* 多选：以整组包围盒为基准，逐块平移 */
    if (selRoles.length > 1) {
      var b = unionBox(selRoles);
      if (!b) return;
      selRoles.forEach(function (role) {
        var rb = unionBox([role]);
        if (!rb) return;
        var p = posOf(role, true);
        if (kind === 'left') p.dx = (p.dx || 0) + (b.x0 - rb.x0) / unit;
        else if (kind === 'hcenter') p.dx = (p.dx || 0) + ((b.x0 + b.x1) / 2 - (rb.x0 + rb.x1) / 2) / unit;
        else if (kind === 'right') p.dx = (p.dx || 0) + (b.x1 - rb.x1) / unit;
        else if (kind === 'top') p.dy = (p.dy || 0) + (b.y0 - rb.y0) / unit;
        else if (kind === 'vcenter') p.dy = (p.dy || 0) + ((b.y0 + b.y1) / 2 - (rb.y0 + rb.y1) / 2) / unit;
        else if (kind === 'bottom') p.dy = (p.dy || 0) + (b.y1 - rb.y1) / unit;
        else return;
        p.dx = Math.round((p.dx || 0) * 1e6) / 1e6;
        p.dy = Math.round((p.dy || 0) * 1e6) / 1e6;
      });
      refresh();
      save();
      return;
    }

    var rects = roleRects(sel);
    if (!rects.length) return;
    var rb0 = unionBox([sel]);
    var p1 = posOf(sel, true);
    /* 对齐保留安全边距：不小于 24 设计 px，也不小于当前版式留白，避免字形贴边被裁 */
    var m = alignMargin();
    var bw = rb0.x1 - rb0.x0, bh = rb0.y1 - rb0.y0;
    if (kind === 'left') p1.dx = (p1.dx || 0) - (rb0.x0 - m) / unit;
    else if (kind === 'hcenter') p1.dx = (p1.dx || 0) - ((rb0.x0 + rb0.x1) / 2 - W.W / 2) / unit;
    else if (kind === 'right') p1.dx = (p1.dx || 0) - (rb0.x1 - Math.max(W.W - m, m + bw)) / unit;
    else if (kind === 'top') p1.dy = (p1.dy || 0) - (rb0.y0 - m) / unit;
    else if (kind === 'vcenter') p1.dy = (p1.dy || 0) - ((rb0.y0 + rb0.y1) / 2 - W.H / 2) / unit;
    else if (kind === 'bottom') p1.dy = (p1.dy || 0) - (rb0.y1 - Math.max(W.H - m, m + bh)) / unit;
    else return;
    p1.dx = Math.round((p1.dx || 0) * 1e6) / 1e6;
    p1.dy = Math.round((p1.dy || 0) * 1e6) / 1e6;
    $('#posVal').textContent = fmtPos(p1);
    refresh();
    save();
  }

  /* 对齐安全边距：至少 24 设计 px，且不小于当前版式留白（px） */
  function alignMargin() {
    var pad = padBasePx() * (S.style.padding || 1);
    return Math.max(24, Math.round(pad));
  }

  /* 当前对齐方式：拿渲染后的实际矩形与安全边距/中线比对，供按钮选中态使用 */
  function currentAlignKind() {
    if (!sel || selRoles.length > 1) return '';
    var b = unionBox([sel]);
    if (!b) return '';
    var W = designSize(), m = alignMargin(), tol = 2;
    if (Math.abs(b.x0 - m) <= tol) return 'left';
    if (Math.abs(b.x1 - (W.W - m)) <= tol) return 'right';
    if (Math.abs(b.y0 - m) <= tol) return 'top';
    if (Math.abs(b.y1 - (W.H - m)) <= tol) return 'bottom';
    if (Math.abs((b.x0 + b.x1) / 2 - W.W / 2) <= tol) return 'hcenter';
    if (Math.abs((b.y0 + b.y1) / 2 - W.H / 2) <= tol) return 'vcenter';
    return '';
  }

  function syncAlignRow() {
    var el = $('#alignRow');
    var multi = selRoles.length > 1;
    if (el) el.hidden = !(sel || selOv);
    var lb = $('#alignLabel');
    if (lb) lb.textContent = multi ? '对齐所选' : '对齐';
    var tip = $('#multiTip');
    if (tip) {
      tip.hidden = !multi;
      tip.textContent = '已选 ' + selRoles.length + ' 个文字块 · 拖动/方向键一起移动，对齐按钮让它们彼此对齐';
    }
    // 按钮提示同步改语义
    var titles = multi
      ? { left: '左对齐（以所选最左缘为准）', hcenter: '水平居中对齐（所选中线）', right: '右对齐（以所选最右缘为准）',
          top: '上对齐（以所选最高处为准）', vcenter: '垂直居中对齐（所选中线）', bottom: '下对齐（以所选最低处为准）' }
      : { left: '对齐画布左缘', hcenter: '水平居中', right: '对齐画布右缘',
          top: '对齐画布上缘', vcenter: '垂直居中', bottom: '对齐画布下缘' };
    if (el) {
      var cur = currentAlignKind();
      el.querySelectorAll('button').forEach(function (b) {
        var on = !!cur && b.dataset.al === cur;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
        if (titles[b.dataset.al]) b.title = titles[b.dataset.al];
      });
    }
  }

  function bindAlign() {
    var row = $('#alignRow');
    if (!row) return;
    row.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () { alignSel(b.dataset.al); });
    });
  }

  function paintOvSel(ovl) {
    var o = ovOf(selOv);
    if (!o) return false;
    var cr = $('#poster').getBoundingClientRect();
    var wr = $('.canvasWrap').getBoundingClientRect();
    var k = cr.width / designSize().W;
    var g = ovGeom(o);
    var box = document.createElement('div');
    box.className = 'ovSel';
    box.style.left = (cr.left - wr.left + g.cx * k - g.w * k / 2) + 'px';
    box.style.top = (cr.top - wr.top + g.cy * k - g.h * k / 2) + 'px';
    box.style.width = Math.max(4, g.w * k) + 'px';
    box.style.height = Math.max(4, g.h * k) + 'px';
    box.style.transform = 'rotate(' + (o.rot || 0) + 'deg)';
    var label = document.createElement('b');
    label.textContent = '装饰';
    box.appendChild(label);
    var stem = document.createElement('i');
    stem.className = 'ovStem';
    box.appendChild(stem);
    var rot = document.createElement('i');
    rot.className = 'ovDot rotate';
    rot.title = '拖动旋转 · Shift 吸附 15°';
    box.appendChild(rot);
    var sc = document.createElement('i');
    sc.className = 'ovDot scale';
    sc.title = '拖动缩放';
    box.appendChild(sc);
    ovl.appendChild(box);
    return true;
  }

  function updateOverlay() {
    var ovl = $('#ovl');
    if (!ovl) return;
    ovl.innerHTML = '';
    var on = false;
    if (bgMode && paintBgSel(ovl)) on = true;
    else if (selOv && paintOvSel(ovl)) on = true;

    if (!bgMode && selRoles.length > 1) {
      selRoles.forEach(function (r) {
        if (paintRole(ovl, r, 's', r === sel)) on = true;
      });
      if (paintMultiBox(ovl)) on = true;
    } else if (sel && paintRole(ovl, sel, 's', true)) {
      on = true;
    }

    if (!bgMode && hover && !isSel(hover) && paintRole(ovl, hover, 'h', false)) on = true;
    if (paintGuides(ovl)) on = true;
    if (paintMarquee(ovl)) on = true;
    ovl.classList.toggle('on', on);
    syncAlignRow();
  }

  function hitTest(x, y) {
    var all = $('#poster').__blocks || [];
    var pad = designSize().W * 0.006;
    for (var i = all.length - 1; i >= 0; i--) {
      var b = all[i];
      if (!b.role) continue;
      if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) return b.role;
    }
    return null;
  }

  /* 与矩形相交的文字块角色（框选用） */
  function blocksInRect(x0, y0, x1, y1) {
    var all = $('#poster').__blocks || [];
    var out = [];
    all.forEach(function (b) {
      if (!b.role || out.indexOf(b.role) >= 0) return;
      if (b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0) out.push(b.role);
    });
    return out;
  }

  function toDesign(e) {
    var cr = $('#poster').getBoundingClientRect();
    var k = designSize().W / cr.width;
    return { x: (e.clientX - cr.left) * k, y: (e.clientY - cr.top) * k };
  }

  /* 选中装饰的手柄命中：返回 'scale' / 'rotate' / null（屏幕像素换算回设计坐标） */
  function ovHandleHit(x, y) {
    var o = ovOf(selOv);
    if (!o) return null;
    var cr = $('#poster').getBoundingClientRect();
    var k = cr.width / designSize().W;   // 屏幕px / 设计px
    var g = ovGeom(o);
    var a = (o.rot || 0) * Math.PI / 180;
    var ca = Math.cos(a), sa = Math.sin(a);
    function local(lx, ly) {
      return { x: g.cx + lx * ca - ly * sa, y: g.cy + lx * sa + ly * ca };
    }
    var r = 16 / k;
    var p1 = local(g.w / 2, g.h / 2);          // 右下角缩放点
    if (Math.hypot(x - p1.x, y - p1.y) <= r) return 'scale';
    var p2 = local(0, -g.h / 2 - 26 / k);      // 顶部旋转点
    if (Math.hypot(x - p2.x, y - p2.y) <= r) return 'rotate';
    return null;
  }

  function startOvDrag(mode, d, e) {
    var o = ovOf(selOv);
    var g = ovGeom(o);
    drag = {
      ov: selOv, mode: mode,
      x: d.x, y: d.y, cx: e.clientX, cy: e.clientY,
      ocx: o.cx, ocy: o.cy,
      osize: o.size, orot: o.rot || 0,
      dist0: Math.max(8, Math.hypot(d.x - g.cx, d.y - g.cy)),
      ang0: Math.atan2(d.y - g.cy, d.x - g.cx) * 180 / Math.PI,
      active: mode !== 'move'   // 手柄操作立即生效；移动沿用 3px 启动阈值
    };
    $('#poster').classList.add('dragging');
    try { $('#poster').setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  }

  /* 开始拖动文字块（多选时整组一起动） */
  function startBlockDrag(role, d, e) {
    var cv = $('#poster');
    var roles = selRoles.length ? selRoles.slice() : [role];
    drag = {
      roles: roles, role: role, x: d.x, y: d.y,
      cx: e.clientX, cy: e.clientY,
      pos0: roles.map(function (r) {
        var p0 = posOf(r);
        return { role: r, dx: p0.dx || 0, dy: p0.dy || 0 };
      }),
      active: false
    };
    cv.classList.add('dragging');
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  }

  function bindCanvas() {
    var cv = $('#poster');

    cv.addEventListener('pointerdown', function (e) {
      if (e.button && e.button !== 0) return;
      var d = toDesign(e);

      // 0) 底图调整模式：整个画布都归底图，右下角圆点缩放、其余拖动平移
      if (bgMode) {
        var bm = bgHandleHit(d.x, d.y);
        if (bm) { startBgDrag(bm, d, e); return; }
      }

      // 1) 装饰贴图优先：选中状态下先查手柄，再查本体
      if (selOv) {
        var hm = ovHandleHit(d.x, d.y);
        if (hm) { startOvDrag(hm, d, e); return; }
      }
      var ovid = ovHit(d.x, d.y);
      if (ovid) {
        selectOv(ovid);
        startOvDrag('move', d, e);
        return;
      }

      // 2) 文字块
      var role = hitTest(d.x, d.y);
      var additive = e.shiftKey || e.ctrlKey || e.metaKey;

      if (!role) {
        // 多选包围盒内的空白：按整组拖动（有虚线框提示这是一个整体）
        if (selRoles.length > 1 && !additive) {
          var ub = unionBox(selRoles);
          if (ub && d.x >= ub.x0 && d.x <= ub.x1 && d.y >= ub.y0 && d.y <= ub.y1) {
            startBlockDrag(sel, d, e);
            return;
          }
        }
        // 空白处按下 → 框选；没拖出矩形就松开 = 取消选择
        drag = {
          marquee: true, x0: d.x, y0: d.y, x1: d.x, y1: d.y,
          cx: e.clientX, cy: e.clientY, active: false,
          add: additive, base: additive ? selRoles.slice() : []
        };
        try { cv.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault();
        return;
      }

      // Shift / Ctrl 点击：追加或从选择中移除
      if (additive) {
        selectBlock(role, true);
        return;
      }

      // 点在已选中的块上 → 保留整组选择，一起拖动；否则改为单选
      if (!isSel(role)) {
        selectBlock(role);
      } else if (selRoles.length > 1) {
        sel = role;
        syncBlocks();
        updateOverlay();
      }
      startBlockDrag(role, d, e);
    });

    cv.addEventListener('pointermove', function (e) {
      var d = toDesign(e);

      if (drag) {
        /* 框选：拖出矩形实时显示 */
        if (drag.marquee) {
          if (!drag.active) {
            if (Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 3) return;
            drag.active = true;
          }
          drag.x1 = d.x; drag.y1 = d.y;
          updateOverlay();
          return;
        }

        if (drag.bg) {
          if (!drag.active) {
            if (Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 3) return;
            drag.active = true;
            drag.x = d.x; drag.y = d.y;
          }
          var Wb = designSize();
          var ub = Math.min(Wb.W, Wb.H);
          if (drag.mode === 'move') {
            S.bg.dx = clampNum(drag.odx + (d.x - drag.x) / ub, -1.5, 1.5, 0);
            S.bg.dy = clampNum(drag.ody + (d.y - drag.y) / ub, -1.5, 1.5, 0);
          } else {
            var dist = Math.hypot(d.x - Wb.W / 2, d.y - Wb.H / 2);
            S.bg.scale = clampNum(drag.oscale * dist / drag.dist0, 0.2, 5, 1);
          }
          syncBgUI();
          refreshMain();
          return;
        }

        if (drag.ov) {
          if (!drag.active) {
            if (Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 3) return;
            drag.active = true;
            drag.x = d.x; drag.y = d.y;
          }
          var o = ovOf(drag.ov);
          if (o) {
            var W = designSize();
            if (drag.mode === 'move') {
              // 允许稍微出血，但别完全跑出画布
              o.cx = Math.min(1.25, Math.max(-0.25, drag.ocx + (d.x - drag.x) / W.W));
              o.cy = Math.min(1.25, Math.max(-0.25, drag.ocy + (d.y - drag.y) / W.H));
            } else if (drag.mode === 'scale') {
              var g2 = ovGeom(o);
              var dist = Math.hypot(d.x - g2.cx, d.y - g2.cy);
              o.size = Math.min(2.2, Math.max(0.04, drag.osize * dist / drag.dist0));
            } else if (drag.mode === 'rotate') {
              var g3 = ovGeom(o);
              var a = Math.atan2(d.y - g3.cy, d.x - g3.cx) * 180 / Math.PI - drag.ang0 + drag.orot;
              if (e.shiftKey) a = Math.round(a / 15) * 15;
              o.rot = Math.round(a * 10) / 10;
            }
            refreshMain();
          }
          return;
        }
        if (!drag.active) {
          if (Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 3) return;
          drag.active = true;
          drag.x = d.x; drag.y = d.y;
          cv.classList.add('dragging');
        }
        var size = designSize();
        var unit = Math.min(size.W, size.H);
        var nx = (d.x - drag.x) / unit;
        var ny = (d.y - drag.y) / unit;
        // 按住 Shift 锁定单方向
        if (e.shiftKey) {
          if (Math.abs(nx) > Math.abs(ny)) ny = 0; else nx = 0;
        }
        var list = drag.pos0 || [{ role: drag.role, dx: drag.dx || 0, dy: drag.dy || 0 }];
        list.forEach(function (it) {
          var p = posOf(it.role, true);
          p.dx = Math.round((it.dx + nx) * 1e6) / 1e6;
          p.dy = Math.round((it.dy + ny) * 1e6) / 1e6;
        });
        var pm = posOf(drag.role);
        $('#posVal').textContent = list.length > 1
          ? '已选 ' + list.length + ' 块'
          : 'X ' + Math.round((pm.dx || 0) * 1000) / 10 + ' · Y ' + Math.round((pm.dy || 0) * 1000) / 10;
        refreshMain();
        return;
      }

      if (bgMode) return;    // 调整底图时不显示文字 hover 框
      var ovid = ovHit(d.x, d.y);
      var role = ovid ? null : hitTest(d.x, d.y);
      var pick = !!(role || ovid);
      if (role !== hover) {
        hover = role;
        cv.classList.toggle('pick', pick);
        updateOverlay();
      } else {
        cv.classList.toggle('pick', pick);
      }
    });

    function endDrag(e) {
      if (!drag) return;
      var md = drag.marquee ? drag : null;
      drag = null;
      cv.classList.remove('dragging');
      try { cv.releasePointerCapture(e.pointerId); } catch (err) {}

      if (md) {
        if (md.active) {
          var list = blocksInRect(
            Math.min(md.x0, md.x1), Math.min(md.y0, md.y1),
            Math.max(md.x0, md.x1), Math.max(md.y0, md.y1)
          );
          if (md.add) {
            md.base.forEach(function (r) { if (list.indexOf(r) < 0) list.push(r); });
          }
          setSelRoles(list);
          if (list.length > 1) toast('已选中 ' + list.length + ' 个文字块');
          else if (list.length === 1) toast('已选中 ' + roleName(list[0]));
        } else {
          clearSel();
        }
        updateOverlay();
        refresh();
        return;
      }

      refresh(); save();
    }
    cv.addEventListener('pointerup', endDrag);
    cv.addEventListener('pointercancel', endDrag);

    cv.addEventListener('pointerleave', function () {
      if (drag) return;
      hover = null;
      cv.classList.remove('pick');
      updateOverlay();
    });

    cv.addEventListener('dblclick', function (e) {
      var d = toDesign(e);
      if (bgMode) { resetBg(); return; }   // 调整模式下双击 = 底图复位
      var ovid = ovHit(d.x, d.y);
      if (ovid) {
        var o = ovOf(ovid);
        o.rot = 0;
        updateOverlay();
        refreshMain();
        save();
        toast('装饰旋转已归零，可按 Ctrl+Z 撤销');
        return;
      }
      var role = hitTest(d.x, d.y);
      if (role) { focusRoleField(role); return; }
      // 空白双击不再进入底图取景，取景请用左侧「在画布中取景」按钮
    });
  }

  /* 双击文字：聚焦对应文案输入框 */
  function focusRoleField(role) {
    var f = FIELD_MAP.filter(function (x) { return x.key === role; })[0];
    if (!f) return;
    var el = $(f.sel);
    if (!el) return;
    el.focus();
    el.select();
  }

  /* Ctrl+Z / Ctrl+E 是否让给浏览器原生行为：
     只有文本/数字/多行输入需要保留原生撤销；
     range / color / checkbox / select 聚焦时仍走全局撤销。 */
  function isTypingTarget(el) {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName !== 'INPUT') return false;
    var t = (el.type || 'text').toLowerCase();
    return ['text', 'search', 'email', 'number', 'password', 'tel', 'url'].indexOf(t) >= 0;
  }

  /* 方向键微调：1px，Shift 10px */
  function nudge(e) {
    var tag = (document.activeElement && document.activeElement.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return false;

    /* 底图调整模式：方向键平移，Esc 退出 */
    if (bgMode) {
      if (e.key === 'Escape') { setBgMode(false); return true; }
      var stepB = e.shiftKey ? 10 : 1, mxB = 0, myB = 0;
      if (e.key === 'ArrowLeft') mxB = -stepB;
      else if (e.key === 'ArrowRight') mxB = stepB;
      else if (e.key === 'ArrowUp') myB = -stepB;
      else if (e.key === 'ArrowDown') myB = stepB;
      else return false;
      e.preventDefault();
      var Wb = designSize(), ub = Math.min(Wb.W, Wb.H);
      S.bg.dx = clampNum((S.bg.dx || 0) + mxB / ub, -1.5, 1.5, 0);
      S.bg.dy = clampNum((S.bg.dy || 0) + myB / ub, -1.5, 1.5, 0);
      refresh();
      clearTimeout(nudge.saveT);
      nudge.saveT = setTimeout(save, 400);
      return true;
    }

    /* 装饰贴图的键盘操作 */
    if (selOv) {
      var o = ovOf(selOv);
      if (!o) { selOv = null; return false; }
      if (e.key === 'Escape') { selOv = null; syncOvList(); updateOverlay(); return true; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeOv(selOv); return true; }
      var Wz = designSize();
      var st2 = e.shiftKey ? 10 : 1, mx = 0, my = 0;
      if (e.key === 'ArrowLeft') mx = -st2;
      else if (e.key === 'ArrowRight') mx = st2;
      else if (e.key === 'ArrowUp') my = -st2;
      else if (e.key === 'ArrowDown') my = st2;
      else return false;
      e.preventDefault();
      o.cx = Math.min(1.25, Math.max(-0.25, o.cx + mx / Wz.W));
      o.cy = Math.min(1.25, Math.max(-0.25, o.cy + my / Wz.H));
      refresh();
      clearTimeout(nudge.saveT);
      nudge.saveT = setTimeout(save, 400);
      return true;
    }

    if (!sel) return false;

    var step = e.shiftKey ? 10 : 1, dx = 0, dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    else if (e.key === 'Escape') { clearSel(); return true; }
    else return false;

    e.preventDefault();
    var size = designSize();
    var unit = Math.min(size.W, size.H);
    var roles = selRoles.length ? selRoles.slice() : [sel];
    roles.forEach(function (role) {
      var p = posOf(role, true);
      p.dx = Math.round(((p.dx || 0) + dx / unit) * 1e6) / 1e6;
      p.dy = Math.round(((p.dy || 0) + dy / unit) * 1e6) / 1e6;
      if (role === sel) {
        $('#posVal').textContent = roles.length > 1
          ? '已选 ' + roles.length + ' 块'
          : fmtPos(p);
      }
    });
    refresh();
    clearTimeout(nudge.saveT);
    nudge.saveT = setTimeout(save, 400);
    return true;
  }

  /* ---------------- 滑块与开关 ---------------- */
  function bindStyleControls() {
    var map = [
      { sel: '#s-lh', key: 'lineHeight', out: '#o-lh',
        read: function (v) { return v / 100; },
        show: function (v) { return v.toFixed(2); } },
      { sel: '#s-ls', key: 'letterSpacing', out: '#o-ls',
        read: function (v) { return v; },
        show: function (v) { return v + 'px'; } },
      { sel: '#s-mask', key: 'maskStrength', out: '#o-mask',
        read: function (v) { return v / 100; },
        show: function (v) { return Math.round(v * 100) + '%'; } }
    ];

    map.forEach(function (cfg) {
      var el = $(cfg.sel);
      var out = $(cfg.out);
      if (!el) return;

      el.addEventListener('input', function () {
        var val = cfg.read(parseFloat(el.value));
        S.style[cfg.key] = val;
        if (out) out.textContent = cfg.show(val);
        refresh();
        saveLazy();
      });

      // 松手/键盘调整结束立即落盘，避免只拖一下就被刷新吃掉
      ['change', 'pointerup', 'keyup', 'blur'].forEach(function (ev) {
        el.addEventListener(ev, saveNow);
      });
    });

    /* 标题字号：直接用 px。换算回引擎的 titleScale（相对基准的倍率） */
    var tEl = $('#s-title');
    if (tEl) {
      tEl.addEventListener('input', function () {
        var px = parseFloat(tEl.value);
        var base = titleBasePx() * titleF();
        var v = base > 0 ? px / base : 1;
        S.style.titleScale = Math.min(1.6, Math.max(0.4, v));
        $('#o-title').innerHTML = fmtPx(titleNominalPx(), actualPx('title'));
        refresh();
        saveLazy();
      });
      ['change', 'pointerup', 'keyup', 'blur'].forEach(function (ev) {
        tEl.addEventListener(ev, saveNow);
      });

      /* 标题字号数字框 */
      bindPxInput('#n-title', '#s-title', function (px) {
        var base = titleBasePx() * titleF();
        S.style.titleScale = base > 0 ? Math.min(1.6, Math.max(0.4, px / base)) : 1;
        $('#o-title').innerHTML = fmtPx(titleNominalPx(), actualPx('title'));
        refresh();
      });
    }

    /* 留白边距：直接用 px，换算回引擎的倍率（内部存倍率以兼容旧存档） */
    var pEl = $('#s-pad');
    if (pEl) {
      pEl.addEventListener('input', function () {
        var px = parseFloat(pEl.value);
        S.style.padding = px / padBasePx();
        $('#o-pad').textContent = Math.round(px) + 'px';
        refresh();
        saveLazy();
      });
      ['change', 'pointerup', 'keyup', 'blur'].forEach(function (ev) {
        pEl.addEventListener(ev, saveNow);
      });
    }

    $('#grainChk').addEventListener('change', function () {
      S.style.grain = this.checked;
      refresh(); save();
    });

    $('#accentColor').addEventListener('input', function () {
      S.style.accent = this.value;
      refresh(); saveLazy();
    });

    $('#btnAutoAccent').addEventListener('click', function () {
      S.style.accent = '';
      if (analysis) syncAccentInput();
      refresh(); save();
      toast(analysis ? '已从底图取色' : '先上传一张底图，再取色');
    });
  }

  /* ---------------- 画幅尺寸输入 ---------------- */
  function bindSizeControls() {
    var wEl = $('#n-w'), hEl = $('#n-h'), lk = $('#btnLock');
    if (!wEl || !hEl) return;

    // 锁定比例的输入基准固定在「本轮编辑开始时的尺寸」，不能用已经改过的
    // designSize()，否则逐字输入时比例会跟着上一次的结果漂移。
    var lockBase = null;
    var beginEdit = function () { lockBase = designSize(); };
    var apply = function (src) {
      var w = parseFloat(wEl.value), h = parseFloat(hEl.value);
      if (isNaN(w) || isNaN(h)) return;
      if (S.lockRatio) {
        var cur = lockBase || designSize();
        if (src === 'w') h = w * cur.H / cur.W;
        else w = h * cur.W / cur.H;
      }
      setSize(w, h);
      zoom = 0;   // 尺寸变了，旧的缩放倍率没有参考意义
      syncUI(); refresh(); saveLazy();
    };

    wEl.addEventListener('focus', beginEdit);
    hEl.addEventListener('focus', beginEdit);
    wEl.addEventListener('input', function () { apply('w'); });
    hEl.addEventListener('input', function () { apply('h'); });
    [wEl, hEl].forEach(function (el) {
      el.addEventListener('change', saveNow);
      el.addEventListener('blur', function () { lockBase = null; syncUI(); saveNow(); });
    });

    if (lk) {
      lk.addEventListener('click', function () {
        S.lockRatio = !S.lockRatio;
        syncUI(); save();
        toast(S.lockRatio ? '改宽高时会自动保持比例' : '宽高可各自独立调整');
      });
    }
  }

  /* ---------------- 随机换一套 ---------------- */
  function shuffle() {
    // 不会抽到当前版式；没有其他可选时才回退
    var pool = PL.ORDER.filter(function (id) { return id !== S.layout; });
    S.layout = pick(pool.length ? pool : PL.ORDER);
    S.style.font = pick(Object.keys(PL.FONT_PAIRS));
    S.style.mask = pick(['bottom', 'top', 'full', 'duotone', 'none', 'bottom']);
    // 明暗跟随底图亮度；没有底图时保持当前明暗
    if (img && analysis) S.style.tone = PL.toneForLum(analysis.lum);
    S.style.titleScale = 0.92 + Math.random() * 0.42;
    S.style.padding = 0.82 + Math.random() * 0.4;
    S.style.letterSpacing = Math.random() < 0.75 ? 0 : Math.round(Math.random() * 6);
    syncUI(); refresh(); save();
    var name = PL.TEMPLATES[S.layout] ? PL.TEMPLATES[S.layout].name : S.layout;
    toast('已换到「' + name + '」，可按 Ctrl+Z 撤销');
  }

  /* ---------------- 智能建议（形态 A 本地规则） ----------------
     推荐器是纯函数，只读这里产出的普通对象；应用时只写 patch 里的样式字段，
     文案、底图、装饰、分块字体与位移都不动。走 refresh()+save() 让它可撤销。 */
  var advVariant = 0;
  var advSuggestions = [];
  var advSel = -1;

  function suggest() {
    if (!PL.advise) { toast('建议模块未加载'); return; }
    var size = designSize();
    // 没有底图时明确告知推荐器，避免给出「底图偏亮 / 偏暗」这类不存在的理由
    var feat = img ? analysis : { noImage: true, lum: 0.5, detail: 0 };
    advSuggestions = PL.advise(feat || { noImage: true, lum: 0.5, detail: 0 }, S.content,
      { w: size.W, h: size.H }, advVariant);
    advSel = -1;
    renderAdvCards();
    $('#advPanel').hidden = false;
  }

  function closeAdvice() {
    $('#advPanel').hidden = true;
    advSel = -1;
  }

  function applySuggestion(sug) {
    if (!sug || !sug.patch) return;
    var p = sug.patch;
    /* 用户显式选中的自定义字体优先：建议只改版式与配色，不把字体换回内置搭配 */
    var keepFont = /^PLFont_/.test(S.style.font || '');
    S.layout = p.layout;
    if (!keepFont) S.style.font = p.font;
    S.style.mask = p.mask;
    S.style.maskStrength = p.maskStrength;
    S.style.tone = p.tone;
    S.style.titleScale = p.titleScale;
    S.style.padding = p.padding;
    S.style.letterSpacing = p.letterSpacing;
    if (p.accent) S.style.accent = p.accent;
    // 应用建议：清掉分块手动色，让所有文字跟随建议的 tone 重算
    clearBlockColors();
    syncUI(); refresh(); save();
    closeAdvice();
    toast('已应用建议：' + (PL.TEMPLATES[S.layout] ? PL.TEMPLATES[S.layout].name : S.layout) +
      (keepFont ? ' · 保留自定义字体' : ''));
  }

  function renderAdvCards() {
    var box = $('#advCards');
    if (!box) return;
    box.innerHTML = '';
    var size = designSize();
    var sc = Math.min(120 / size.W, 150 / size.H);
    /* 预览必须与「应用」后的结果一致：保留自定义字体时缩略图也用当前字体 */
    var keepFont = /^PLFont_/.test(S.style.font || '');
    advSuggestions.forEach(function (sug, idx) {
      var card = document.createElement('div');
      card.className = 'advCard' + (idx === advSel ? ' sel' : '');
      card.dataset.idx = idx;
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      var cv = document.createElement('canvas');
      var name = document.createElement('span');
      name.className = 'advName';
      name.textContent = (idx + 1) + '. ' + (PL.TEMPLATES[sug.layout] ? PL.TEMPLATES[sug.layout].name : sug.layout);
      var why = document.createElement('span');
      why.className = 'advWhy';
      why.textContent = sug.reasons.map(function (r) { return r.text; }).join(' · ') || '按文案长度与画幅匹配';
      card.appendChild(cv); card.appendChild(name); card.appendChild(why);
      // 缩略图不画装饰贴图；项目里有装饰时明确标注，避免误判
      if (S.overlays.length) {
        var badge = document.createElement('span');
        badge.className = 'advBadge';
        badge.textContent = '不含装饰';
        card.appendChild(badge);
      }
      var apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'advApply';
      apply.textContent = '应用这套';
      apply.addEventListener('click', function (e) {
        e.stopPropagation();
        applySuggestion(sug);
      });
      card.appendChild(apply);
      // 单击只选中并高亮，不写入状态；真正应用靠上面的按钮
      card.addEventListener('click', function () {
        advSel = idx;
        box.querySelectorAll('.advCard').forEach(function (c) {
          c.classList.toggle('sel', c === card);
        });
      });
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      });
      box.appendChild(card);
      // 缩略图复用 posterOpts + PL.render，只覆盖版式和 patch 里的样式
      var o = posterOpts();
      o.w = size.W; o.h = size.H; o.scale = sc; o.layout = sug.layout;
      o.overlays = [];
      o.style = Object.assign({}, o.style, sug.patch);
      if (keepFont) o.style.font = S.style.font;
      PL.render(cv, o);
    });
  }

  /* ---------------- 可访问名称 / 切换态 ----------------
     给缺少名称的输入控件补 aria-label，名称取界面上的术语。 */
  function cleanLabelText(node) {
    if (!node) return '';
    var c = node.cloneNode(true);
    c.querySelectorAll('em, output, input').forEach(function (n) { n.remove(); });
    return c.textContent.replace(/\s+/g, ' ').trim();
  }

  function labelTextFor(el) {
    var ctl = el.closest('.ctl');
    if (ctl) {
      var l = ctl.querySelector('.ctlLabel span');
      if (l) return cleanLabelText(l);
    }
    var field = el.closest('.field');
    if (field) {
      var sp = field.querySelector('span');
      if (sp) return cleanLabelText(sp);
    }
    return '';
  }

  function rowLabelFor(el) {
    var row = el.closest('.rowline');
    if (row) {
      var rl = row.querySelector('.rowLabel');
      if (rl) return cleanLabelText(rl);
    }
    return '';
  }

  function labelInputs() {
    document.querySelectorAll('input[type="range"], input[type="number"], select').forEach(function (el) {
      if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return;
      if (el.id && document.querySelector('label[for="' + el.id + '"]')) return;
      if (el.closest('label')) return;
      var name = labelTextFor(el) || el.title || rowLabelFor(el);
      if (name) el.setAttribute('aria-label', name);
    });
  }

  function labelButtons() {
    document.querySelectorAll('button').forEach(function (b) {
      if (b.getAttribute('aria-label') || b.getAttribute('aria-labelledby')) return;
      if ((b.textContent || '').trim()) return;
      if (b.title) b.setAttribute('aria-label', b.title);
    });
  }

  function markPressed(sel) {
    document.querySelectorAll(sel).forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.classList.contains('on')));
    });
  }

  /* ---------------- 同步 UI ---------------- */
  function syncUI() {
    document.querySelectorAll('#ratioPills button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.ratio === S.ratio);
    });
    var ds = designSize();
    var wEl = $('#n-w'), hEl = $('#n-h');
    if (wEl && document.activeElement !== wEl) wEl.value = ds.W;
    if (hEl && document.activeElement !== hEl) hEl.value = ds.H;
    var lk = $('#btnLock');
    if (lk) {
      lk.classList.toggle('on', !!S.lockRatio);
      lk.setAttribute('aria-pressed', String(!!S.lockRatio));
      lk.textContent = S.lockRatio ? '锁定比例 开' : '锁定比例 关';
    }
    document.querySelectorAll('#tplGrid .tpl').forEach(function (b) {
      b.classList.toggle('on', b.dataset.id === S.layout);
    });
    ['#fontSeg', '#maskSeg', '#toneSeg'].forEach(function (q) {
      var key = q === '#fontSeg' ? 'font' : q === '#maskSeg' ? 'mask' : 'tone';
      document.querySelectorAll(q + ' button').forEach(function (b) {
        b.classList.toggle('on', b.dataset.val === S.style[key]);
      });
    });
    buildPresets();
    var activeP = allPresets().filter(function (p) { return p.id === activePresetId(); })[0];
    var ph = $('#presetHint');
    if (ph) ph.textContent = activeP ? '当前：' + activeP.name : '自定义';
    var pl = $('#presetList');
    if (pl) pl.hidden = !(S.style.customPresets && S.style.customPresets.length);

    $('#s-lh').value = Math.round(S.style.lineHeight * 100);
    $('#o-lh').textContent = S.style.lineHeight.toFixed(2);
    $('#s-ls').value = S.style.letterSpacing;
    $('#o-ls').textContent = S.style.letterSpacing + 'px';
    $('#s-mask').value = Math.round(S.style.maskStrength * 100);
    $('#o-mask').textContent = Math.round(S.style.maskStrength * 100) + '%';
    // 「无」和「磨砂虚化」不使用强度，禁用滑杆并说明原因
    var noStrength = S.style.mask === 'none' || S.style.mask === 'blur';
    $('#s-mask').disabled = noStrength;
    $('#s-mask').title = noStrength ? '当前遮罩方式不使用强度' : '';
    var maskNote = $('#maskNote');
    if (maskNote) maskNote.hidden = !noStrength;
    $('#s-pad').min = Math.round(padBasePx() * 0.7);
    $('#s-pad').max = Math.round(padBasePx() * 1.4);
    $('#s-pad').step = 1;
    $('#s-pad').value = Math.round(padBasePx() * (S.style.padding || 1));
    $('#o-pad').textContent = Math.round(padBasePx() * (S.style.padding || 1)) + 'px';
    $('#grainChk').checked = !!S.style.grain;
    syncSizeUI();

    syncAccentInput();

    syncBlocks();
    syncElemList();

    var curPreset = activePresetId();
    document.querySelectorAll('#presetSeg button, #presetList .presetRow').forEach(function (b) {
      b.classList.toggle('on', b.dataset.val === curPreset);
    });
    markPressed('#ratioPills button');
    markPressed('#tplGrid .tpl');
    markPressed('#fontSeg button, #maskSeg button, #toneSeg button');
    markPressed('#zFit');
  }

  /* ---------------- 缩放 ----------------
     zoom = 0 表示「适应窗口」；>0 时为相对设计尺寸的倍率（0.1–4） */
  var zoom = 0;

  function fitScale() {
    var stage = $('#stage');
    var size = designSize();
    return Math.min(
      Math.max(120, stage.clientWidth - 58) / size.W,
      Math.max(120, stage.clientHeight - 98) / size.H
    );
  }

  function viewScale() { return zoom > 0 ? zoom : fitScale(); }

  function updateZoomLabel() {
    var pct = $('#zPct'), fitBtn = $('#zFit');
    if (pct) pct.textContent = Math.round(viewScale() * 100) + '%';
    if (fitBtn) {
      fitBtn.classList.toggle('on', zoom === 0);
      fitBtn.setAttribute('aria-pressed', String(zoom === 0));
    }
  }

  function setZoom(z, ax, ay) {
    var stage = $('#stage');
    var sc = $('#stageScroll') || stage;
    var prev = viewScale();
    zoom = Math.max(0.1, Math.min(4, z));
    drawMain();
    updateOverlay();
    /* 以 (ax, ay) 视口坐标为锚点保持内容不跑偏（Ctrl+滚轮缩放） */
    if (ax !== undefined) {
      var stR = sc.getBoundingClientRect();
      var f = viewScale() / prev;
      var cox = ax - stR.left + sc.scrollLeft;
      var coy = ay - stR.top + sc.scrollTop;
      sc.scrollLeft = Math.max(0, cox * f - (ax - stR.left));
      sc.scrollTop = Math.max(0, coy * f - (ay - stR.top));
    }
  }

  function bindZoom() {
    var stage = $('#stage');
    if (!stage) return;
    var sc = $('#stageScroll') || stage;
    var cur = function () { return viewScale(); };

    $('#zIn').addEventListener('click', function () { setZoom(cur() * 1.25); });
    $('#zOut').addEventListener('click', function () { setZoom(cur() / 1.25); });
    $('#zPct').addEventListener('click', function () {
      if (Math.abs(cur() - 1) < 0.001) { toast('当前已是 100%'); return; }
      setZoom(1);
    });
    $('#zFit').addEventListener('click', function () {
      zoom = 0;
      sc.scrollLeft = 0; sc.scrollTop = 0;
      drawMain(); updateOverlay();
    });

    stage.addEventListener('wheel', function (e) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom(cur() * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX, e.clientY);
    }, { passive: false });
  }

  /* 空格 / 中键拖动平移：只在舞台视口内滚动，不触发画布选择。
     必须监听 pointerdown 而不是 mousedown：画布自己的 pointerdown 会
     preventDefault()，兼容 mousedown 因此不会被派发，「空格 + 画布内左键」
     收不到事件，只有画布留白和中键能平移。捕获阶段拦下这次按下后，
     画布既不做文字拖动也不做框选。 */
  function bindPan() {
    var sc = $('#stageScroll');
    if (!sc) return;
    var spaceDown = false, pan = null;

    function typing(el) {
      if (!el) return false;
      var tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
             tag === 'BUTTON' || tag === 'A' || el.isContentEditable;
    }

    function endPan() {
      if (!pan) return;
      pan = null;
      sc.classList.remove('panning');
      if (!spaceDown) sc.classList.remove('panReady');
    }

    document.addEventListener('keydown', function (e) {
      if (e.code === 'Space' && !typing(e.target)) {
        spaceDown = true;
        if (!pan) sc.classList.add('panReady');
      }
    });
    document.addEventListener('keyup', function (e) {
      if (e.code === 'Space') {
        spaceDown = false;
        if (!pan) sc.classList.remove('panReady');
      }
    });
    window.addEventListener('blur', function () {
      spaceDown = false; pan = null;
      sc.classList.remove('panReady', 'panning');
    });

    sc.addEventListener('pointerdown', function (e) {
      if (e.button !== 1 && !(e.button === 0 && spaceDown)) return;
      e.preventDefault();
      e.stopPropagation();   // 画布不再收到这次按下：不拖文字、不框选
      pan = { x: e.clientX, y: e.clientY, l: sc.scrollLeft, t: sc.scrollTop };
      sc.classList.add('panning');
    }, true);
    window.addEventListener('pointermove', function (e) {
      if (!pan) return;
      sc.scrollLeft = pan.l - (e.clientX - pan.x);
      sc.scrollTop = pan.t - (e.clientY - pan.y);
    });
    window.addEventListener('pointerup', endPan);
    window.addEventListener('pointercancel', endPan);
  }

  /* ---------------- 渲染 ---------------- */
  function posterOpts() {
    return {
      content: S.content,
      style: S.style,
      analysis: analysis,
      img: img,
      bg: S.bg,
      seed: 7
    };
  }

  function drawMain() {
    var size = designSize();
    var W = size.W, H = size.H;
    var stage = $('#stage');
    var view = viewScale();
    var cssW = Math.round(W * view);
    var cssH = Math.round(H * view);

    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var scale = Math.min(3, Math.max(0.6, cssW * dpr / W));

    var canvas = $('#poster');
    var o = posterOpts();
    o.w = W; o.h = H; o.scale = scale; o.layout = S.layout;
    o.overlays = ovRenderList();
    PL.render(canvas, o);

    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';

    $('#sizeInfo').textContent = W + ' × ' + H + ' · ' + (S.ratio || '自定义') + ' · 拖动文字可微调 · 导出 2×';
    updateZoomLabel();
    syncSizeUI();
    syncBlocks();   // 渲染结果变了，色块要读这批新的实际字色
  }

  /* 缩略图逐个画：6 个版式一次性渲染会占住主线程约 70ms，拖动滑块时能明显感觉到顿 */
  var thumbQueue = null;
  var thumbRaf = 0;
  function drawThumbs() {
    var size = designSize();
    thumbQueue = {
      list: Array.prototype.slice.call(document.querySelectorAll('#tplGrid .tpl')),
      W: size.W, H: size.H,
      sc: Math.min(118 / size.W, 140 / size.H),
      i: 0
    };
    if (!thumbRaf) thumbRaf = requestAnimationFrame(stepThumbs);
  }

  function stepThumbs() {
    thumbRaf = 0;
    var q = thumbQueue;
    if (!q) return;
    var el = q.list[q.i++];
    if (el) {
      var c = el.querySelector('canvas');
      if (c) {
        var o = posterOpts();
        o.w = q.W; o.h = q.H; o.scale = q.sc; o.layout = el.dataset.id;
        PL.render(c, o);
      }
    }
    if (q.i < q.list.length) thumbRaf = requestAnimationFrame(stepThumbs);
    else thumbQueue = null;
  }

  var rafPending = 0;
  function refreshMain() {
    if (rafPending) return;
    rafPending = requestAnimationFrame(function () {
      rafPending = 0;
      drawMain();
      updateOverlay();
    });
  }

  function refresh() {
    recordChange(false);   // 兜底：任何改动都会重绘，这里统一登记历史
    refreshMain();
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(drawThumbs, 160);
  }

  /* ---------------- 导出 ----------------
     2× 导出的单边上限取 8192：Chrome 画布硬限约 16384 / 2.68 亿像素，
     但部分桌面浏览器与显卡在 8192 附近就会静默截断或让 toBlob 返回 null，
     取一半留余量（对应设计画幅 4096px）。 */
  var EXPORT_SCALE = 2;
  var EXPORT_MAX_SIDE = 8192;
  var exporting = false;

  function exportLimitMsg(W, H) {
    var ew = W * EXPORT_SCALE, eh = H * EXPORT_SCALE;
    if (ew <= EXPORT_MAX_SIDE && eh <= EXPORT_MAX_SIDE) return '';
    var limit = Math.floor(EXPORT_MAX_SIDE / EXPORT_SCALE);
    return '画布 ' + ew + '×' + eh + ' 超出浏览器上限，请把画幅调到 ' + limit + 'px 以内';
  }

  /* 按钮 title 始终标明 2× 与实际像素 */
  function syncExportBtn() {
    var b = $('#btnExport');
    if (!b || exporting) return;
    var s = designSize();
    b.title = '导出 2× PNG：' + s.W + '×' + s.H + ' → ' +
              (s.W * EXPORT_SCALE) + '×' + (s.H * EXPORT_SCALE) + ' 像素';
  }

  function exportPNG() {
    if (exporting) return;   // 防止连点重复下载
    var size = designSize();
    var W = size.W, H = size.H;
    var blocked = exportLimitMsg(W, H);
    if (blocked) { toast(blocked); return; }

    var btn = $('#btnExport');
    var txt = $('#btnExportTxt');
    exporting = true;
    if (btn) {
      btn.disabled = true;
      btn.title = '正在导出 ' + W * EXPORT_SCALE + '×' + H * EXPORT_SCALE + ' PNG…';
    }
    if (txt) txt.textContent = '导出中…';
    var settled = false;
    function done() {
      if (settled) return;
      settled = true;
      exporting = false;
      if (btn) btn.disabled = false;
      if (txt) txt.textContent = '导出 PNG';
      syncExportBtn();
    }
    function fail() {
      done();   // 先复位按钮，再提示，保证任何异常都不会把导出永久锁死
      toast('导出失败，请重试', true);
    }

    try {
      var c = document.createElement('canvas');
      var o = posterOpts();
      o.w = W; o.h = H; o.scale = EXPORT_SCALE; o.layout = S.layout;
      o.overlays = ovRenderList();
      PL.render(c, o);
      c.toBlob(function (blob) {
        if (!blob) { fail(); return; }
        try {
          var a = document.createElement('a');
          var tag = S.ratio ? S.ratio.replace(':', 'x') : W + 'x' + H;
          var name = (PL.TEMPLATES[S.layout].name || 'poster') + '-' + tag + '-' + Date.now() + '.png';
          a.href = URL.createObjectURL(blob);
          a.download = name;
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
          toast('已导出 ' + W * EXPORT_SCALE + '×' + H * EXPORT_SCALE + ' PNG');
          done();
        } catch (e) {
          fail();
        }
      }, 'image/png');
    } catch (e) {
      fail();
    }
  }

  /* ---------------- 项目备份 / 恢复 ----------------
     导出 .json 便于把项目整体带走；导入前先校验结构、版本并预解码图片，
     全部通过才替换当前状态，避免留下半套内容。 */
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function exportJSON() {
    var data = {
      format: 'posterlab.project',
      version: 1,
      app: 'PosterLab',
      savedAt: new Date().toISOString(),
      state: {
        ratio: S.ratio,
        size: { w: S.size.w, h: S.size.h },
        lockRatio: S.lockRatio,
        layout: S.layout,
        content: S.content,
        style: S.style,
        imgData: S.imgData || '',
        overlays: S.overlays,
        bg: S.bg
      }
    };
    var blob;
    try {
      blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    } catch (e) {
      noticeWarn('导出项目数据失败：数据过大，浏览器无法生成文件。');
      return;
    }
    var d = new Date();
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
                pad2(d.getHours()) + pad2(d.getMinutes());
    var size = designSize();
    var tag = S.ratio ? S.ratio.replace(':', 'x') : size.W + 'x' + size.H;
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'PosterLab-备份-' + tag + '-' + stamp + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    toast('已导出项目数据');
  }

  /* 导入前把底图与装饰都解码一遍，坏图直接拒绝，不动当前状态 */
  function checkProjectImages(st, cb) {
    var urls = [];
    if (st.imgData) urls.push(st.imgData);
    st.overlays.forEach(function (o) { urls.push(o.src); });
    if (!urls.length) { cb(null); return; }
    var left = urls.length, bad = null;
    urls.forEach(function (u) {
      var im = new Image();
      function done() { if (--left === 0) cb(bad); }
      im.onload = done;
      im.onerror = function () { bad = u; done(); };
      im.src = u;
    });
  }

  function importProjectFile(file) {
    var fr = new FileReader();
    fr.onerror = function () { noticeWarn('导入失败：文件读取失败，请重试。'); };
    fr.onload = function () {
      var data;
      try {
        data = JSON.parse(fr.result);
      } catch (e) {
        noticeWarn('导入失败：文件不是有效的 JSON。');
        return;
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        noticeWarn('导入失败：文件内容格式不正确。');
        return;
      }
      if (data.format !== 'posterlab.project') {
        noticeWarn('导入失败：这不是 PosterLab 项目备份文件。');
        return;
      }
      if (data.version !== 1) {
        noticeWarn('导入失败：项目版本 ' + data.version + ' 不受支持（当前支持版本 1）。');
        return;
      }
      if (!data.state || typeof data.state !== 'object') {
        noticeWarn('导入失败：备份里缺少项目数据。');
        return;
      }
      var st;
      try {
        st = normalizeSaved(data.state);
      } catch (e) {
        noticeWarn('导入失败：项目数据字段异常。');
        return;
      }
      checkProjectImages(st, function (bad) {
        if (bad) {
          noticeWarn('导入失败：备份里的图片无法解码，已保持当前内容不变。');
          return;
        }
        var lname = PL.TEMPLATES[st.layout] ? PL.TEMPLATES[st.layout].name : st.layout;
        var desc = '将用备份替换当前画布与存档：\n\n' +
                   st.size.w + '×' + st.size.h + ' · ' + lname + ' · ' +
                   (st.imgData ? '含底图' : '无底图') + ' · ' + st.overlays.length + ' 个装饰' +
                   (data.savedAt ? '\n备份时间：' + data.savedAt : '') + '\n\n确定继续？';
        if (!window.confirm(desc)) return;
        commitSegment();
        applyState({
          ratio: st.ratio,
          size: { w: st.size.w, h: st.size.h },
          lockRatio: st.lockRatio,
          layout: st.layout,
          content: Object.assign({}, st.content),
          style: JSON.parse(JSON.stringify(st.style)),
          imgData: st.imgData || '',
          imgFull: st.imgData || '',
          imgName: st.imgData ? '导入的底图' : '',
          bg: Object.assign({}, st.bg),
          overlays: st.overlays.map(function (o) { return Object.assign({}, o); })
        }, '已导入项目备份');
      });
    };
    fr.readAsText(file);
  }

  function bindProjectMenu() {
    var btn = $('#btnProject'), menu = $('#projMenu'), input = $('#jsonInput');
    if (!btn || !menu || !input) return;
    function setOpen(open) {
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      setOpen(menu.hidden);
    });
    document.addEventListener('click', function (e) {
      if (!menu.hidden && !(e.target.closest && e.target.closest('.projWrap'))) setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') setOpen(false);
    });
    $('#btnExportJson').addEventListener('click', function () { setOpen(false); exportJSON(); });
    $('#btnImportJson').addEventListener('click', function () { setOpen(false); input.click(); });
    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      input.value = '';
      if (f) importProjectFile(f);
    });
  }

  function clearCorruptSave() {
    try {
      localStorage.removeItem(KEY);
    } catch (e) {
      showStorageIssue(e);
      return;
    }
    hideWarn();
    toast('已清除损坏的存档');
  }

  /* ---------------- 折叠板块 ----------------
     点板块标题收起/展开；状态按标题名存 localStorage */
  var UI_KEY = 'posterlab.ui.v1';

  function bindFold() {
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem(UI_KEY)) || {}; }
    catch (e) { noticeWarn('无法读取界面偏好设置，已使用默认展开状态。'); }
    var folded = Array.isArray(saved.folded) ? saved.folded : [];

    document.querySelectorAll('.panel .sec').forEach(function (sec) {
      var head = sec.querySelector('.secHead');
      var h3 = sec.querySelector('.secHead h3');
      if (!head || !h3) return;
      var name = h3.textContent;

      sec.classList.toggle('folded', folded.indexOf(name) >= 0);
      head.setAttribute('role', 'button');
      head.tabIndex = 0;
      head.setAttribute('aria-expanded', String(!sec.classList.contains('folded')));

      function toggleSec() {
        sec.classList.toggle('folded');
        var isFolded = sec.classList.contains('folded');
        head.setAttribute('aria-expanded', String(!isFolded));
        var i = folded.indexOf(name);
        if (isFolded && i < 0) folded.push(name);
        if (!isFolded && i >= 0) folded.splice(i, 1);
        try { localStorage.setItem(UI_KEY, JSON.stringify({ folded: folded })); }
        catch (e) {
          noticeWarn(isQuotaError(e) ? '浏览器存储空间不足，界面偏好设置未保存。'
                                     : '界面偏好设置未能保存。');
        }
      }

      head.addEventListener('click', toggleSec);
      head.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault();
          toggleSec();
        }
      });
    });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    buildRatios();
    buildTemplates();
    injectFontRegistries();   // 自定义字体先注入，buildFonts 才能列出
    buildFonts();
    buildMasks();
    buildTones();
    buildBlockChips();
    buildBlockFonts();
    renderFontLib();
    bindFields();
    bindImage();
    bindGlobalDrop();
    bindProjectMenu();
    bindBgControls();
    bindStyleControls();
    bindBlockControls();
    bindSizeControls();
    bindCanvas();
    bindZoom();
    bindPan();
    bindFold();
    bindOvControls();
    bindAlign();
    bindFontControls();
    labelInputs();
    labelButtons();

    // 恢复已保存的装饰贴图（异步加载图片后再重绘）
    S.overlays.forEach(function (o) { loadOvImg(o); });
    syncOvList();

    $('#btnShuffle').addEventListener('click', shuffle);
    $('#btnAdvice').addEventListener('click', suggest);
    $('#btnAdvClose').addEventListener('click', closeAdvice);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#advPanel').hidden) closeAdvice();
    });
    document.addEventListener('click', function (e) {
      if (!$('#advPanel').hidden &&
          !(e.target.closest && e.target.closest('#advPanel')) &&
          !(e.target.closest && e.target.closest('#btnAdvice'))) closeAdvice();
    });
    $('#btnDemoClose').addEventListener('click', closeDemoBar);
    $('#btnAdvMore').addEventListener('click', function () {
      advVariant++;
      suggest();
    });
    $('#btnExport').addEventListener('click', exportPNG);
    $('#btnUndo').addEventListener('click', undo);
    $('#btnRedo').addEventListener('click', redo);
    $('#btnResetLayout').addEventListener('click', resetLayout);
    function closePresetSave() {
      $('#presetSave').hidden = true;
      $('#btnPresetAdd').hidden = false;
      $('#presetName').value = '';
    }
    $('#btnPresetAdd').addEventListener('click', function () {
      $('#presetSave').hidden = false;
      $('#btnPresetAdd').hidden = true;
      $('#presetName').value = '';
      $('#presetName').focus();
    });
    $('#btnPresetCancel').addEventListener('click', closePresetSave);
    function savePreset() {
      var name = ($('#presetName').value || '').trim();
      if (!name) { toast('请给风格起个名字'); $('#presetName').focus(); return; }
      var list = S.style.customPresets || (S.style.customPresets = []);
      if (list.length >= 24) { toast('最多保存 24 套自定义风格'); return; }
      if (list.some(function (p) { return p.name === name; })) { toast('已有同名风格，换个名字'); return; }
      var same = allPresets().filter(function (p) {
        return PRESET_KEYS.every(function (k) { return p[k] === S.style[k]; });
      })[0];
      if (same) { toast('当前风格与「' + same.name + '」相同，先微调再另存'); return; }
      var p = {
        id: 'user-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e4).toString(36),
        name: name
      };
      PRESET_KEYS.forEach(function (k) { p[k] = S.style[k]; });
      list.push(p);
      closePresetSave();
      syncUI(); refresh(); save();
      toast('已保存「' + name + '」风格，可按 Ctrl+Z 撤销');
    }
    $('#btnPresetSave').addEventListener('click', savePreset);
    $('#presetName').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); savePreset(); }
    });
    // 关页面/切后台时把没落盘的改动补上
    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flushSave();
    });
    document.addEventListener('keydown', function (e) {
      var mod = e.ctrlKey || e.metaKey;
      var k = (e.key || '').toLowerCase();
      if (mod && k === 'z') {
        // 文本/数字输入里交给浏览器原生撤销；其它控件聚焦时仍撤销画布操作
        if (isTypingTarget(document.activeElement)) return;
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (mod && k === 'y') {
        if (isTypingTarget(document.activeElement)) return;
        e.preventDefault(); redo(); return;
      }
      if (mod && k === 'e') {
        // 输入过程中不抢 Ctrl+E，避免打断输入
        if (isTypingTarget(document.activeElement)) return;
        e.preventDefault(); exportPNG(); return;
      }
      nudge(e);
    });

    syncHistoryUI();
    syncUI();
    syncBgUI();

    // 首次进入（本地没有任何存档）时说明示例内容，可直接关闭
    if (!S._restored && !loadCorrupt && !loadReadError) {
      var demoBar = $('#demoBar'), demoTag = $('#demoTag');
      if (demoBar) demoBar.hidden = false;
      if (demoTag) demoTag.hidden = false;
    }
    drawMain();
    updateOverlay();
    drawThumbs();
    loadFontBins();   // 自定义字体异步就绪后重绘，预览与导出共用同一批已注册字体

    // 内嵌思源宋体/黑体异步就绪后重绘：Canvas 不会因 @font-face 加载完成自动刷新
    if (document.fonts && document.fonts.load) {
      Promise.all([
        document.fonts.load('400 40px "PL Source Han Serif"'),
        document.fonts.load('600 40px "PL Source Han Serif"'),
        document.fonts.load('400 40px "PL Source Han Sans"'),
        document.fonts.load('700 40px "PL Source Han Sans"'),
        document.fonts.load('900 40px "PL Source Han Sans"')
      ]).then(function () {
        drawMain(); updateOverlay(); drawThumbs();
      }).catch(function () {});
    }

    // 先登记历史基线：底图解码是异步的，若等 boot 分支的 histRebase 才登记，
    // 解码期间用户的操作会因 hist.committed 为空而被当成初始状态，无法撤销。
    histRebase();

    // 存档异常：明确告知原因和可行动作，而不是静默回到示例
    if (loadCorrupt) {
      showWarn('corrupt',
        '存档已损坏（' + loadCorrupt + '），上次的内容无法恢复。可先导出当前内容备份，或清除损坏存档。',
        [{ label: '导出当前内容备份', fn: exportJSON },
         { label: '清除损坏存档', fn: clearCorruptSave }]);
    } else if (loadReadError) {
      showWarn('error',
        '无法读取浏览器存档（' + loadReadError + '），本次以默认内容启动。',
        [{ label: '导出 PNG', fn: exportPNG },
         { label: '导出项目数据', fn: exportJSON }]);
    }

    // 恢复上次的底图；首次访问给一张示例图，直接能看到效果
    // 存档损坏 / 读取失败时不自动写示例图，避免把坏存档直接覆盖掉
    if (S.imgData) {
      loadImage(S.imgData, '上次使用的底图', true, true);
    } else if (!S._restored && !loadCorrupt && !loadReadError) {
      var url = PL.makeSample(12777, 900, 1100, 3);
      loadImage(url, '示例底图 #12777', false, true);
    }

    var t = 0;
    window.addEventListener('resize', function () {
      clearTimeout(t);
      t = setTimeout(function () { drawMain(); drawThumbs(); updateOverlay(); }, 90);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
