/* =====================================================================
 * PosterLab · 排版渲染引擎
 * 纯 Canvas 2D 实现：所见即所得，预览与导出共用同一套绘制逻辑
 * ===================================================================== */
(function (global) {
  'use strict';

  /* ---------------- 字体 ---------------- */
  var SANS  = '"PL Source Han Sans","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif';
  var SERIF = '"PL Source Han Serif","Songti SC","Source Han Serif SC","Noto Serif SC","STSong",SimSun,"Times New Roman",serif';
  var HEAVY = '"PL Source Han Sans","PingFang SC","Microsoft YaHei","Noto Sans SC",Impact,"Arial Black",sans-serif';
  var MONO  = '"SF Mono",Menlo,Consolas,"Courier New",monospace';

  var FONT_PAIRS = {
    editorial: { label: '宋黑搭配', title: SERIF, titleWeight: 700, body: SANS, bodyWeight: 400, kicker: SANS, kickerWeight: 500 },
    modern:    { label: '现代黑体', title: SANS,  titleWeight: 800, body: SANS, bodyWeight: 400, kicker: SANS, kickerWeight: 600 },
    classic:   { label: '全宋衬线', title: SERIF, titleWeight: 600, body: SERIF, bodyWeight: 400, kicker: SERIF, kickerWeight: 500 },
    impact:    { label: '超粗标题', title: HEAVY, titleWeight: 900, body: SANS, bodyWeight: 400, kicker: MONO, kickerWeight: 700 }
  };

  /* 单个文本块可以单独指定的字体（不选则跟随上面的字体搭配） */
  var FAMILIES = {
    serif: { label: '宋体',    stack: SERIF },
    sans:  { label: '黑体',    stack: SANS },
    heavy: { label: '超粗黑',  stack: HEAVY, minWeight: 800 },
    mono:  { label: '等宽',    stack: MONO },
    kai:   { label: '楷体',    stack: 'KaiTi,"Kaiti SC","STKaiti","Songti SC",serif' }
  };

  /* 文本块角色：眉标 / 标题 / 副标题 / 正文 / 落款 */
  var ROLES = [
    { id: 'kicker', name: '眉标', field: 'kicker' },
    { id: 'title',  name: '标题', field: 'title' },
    { id: 'sub',    name: '副标题', field: 'sub' },
    { id: 'body',   name: '正文', field: 'body' },
    { id: 'footer', name: '落款', field: 'footer' }
  ];

  var RATIOS = {
    '3:4':  [1080, 1440],
    '1:1':  [1200, 1200],
    '4:5':  [1080, 1350],
    '9:16': [1080, 1920],
    '16:9': [1920, 1080],
    'A4':   [1240, 1754]
  };

  /* ---------------- 颜色工具 ---------------- */
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    var h = 0, s = 0, l = (mx + mn) / 2, d = mx - mn;
    if (d) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }

  function hslCss(h, s, l) {
    return 'hsl(' + ((h % 360) + 360) % 360 + ',' + Math.round(s * 100) + '%,' + Math.round(l * 100) + '%)';
  }

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    s = clamp(s, 0, 1); l = clamp(l, 0, 1);
    if (!s) { var v = Math.round(l * 255); return [v, v, v]; }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue(t) {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [Math.round(hue(h + 1 / 3) * 255), Math.round(hue(h) * 255), Math.round(hue(h - 1 / 3) * 255)];
  }

  function hexToRgb(hex) {
    hex = String(hex || '').trim();
    // buildPalette 生成的 accent 是 hsl(...) 字符串；hexA() 也走这里，必须能解析
    var m = /^hsl\(\s*([-\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/i.exec(hex);
    if (m) return hslToRgb(parseFloat(m[1]), parseFloat(m[2]) / 100, parseFloat(m[3]) / 100);
    hex = hex.replace('#', '');
    if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    var n = parseInt(hex, 16);
    if (isNaN(n)) return [255, 90, 60];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbToHex(r, g, b) {
    function p(v) { var s = Math.round(clamp(v, 0, 255)).toString(16); return s.length < 2 ? '0' + s : s; }
    return '#' + p(r) + p(g) + p(b);
  }

  function hexA(hex, a) {
    var c = hexToRgb(hex);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + clamp(a, 0, 1).toFixed(3) + ')';
  }

  function relativeLuminance(rgb) {
    var v = rgb.map(function (x) {
      x /= 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }

  function contrastRatio(a, b) {
    var la = relativeLuminance(a), lb = relativeLuminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  /* 只调整自动强调色：保留色相/饱和度，在整数明度档位中找离原色最近、
     且对目标 panel 达到 WCAG AA 4.5:1 的颜色。手动强调色不走这里。 */
  function readableAccent(color, panel) {
    if (contrastRatio(hexToRgb(color), hexToRgb(panel)) >= 4.5) return color;
    var hsl = rgbToHsl.apply(null, hexToRgb(color));
    var best = color, bestDist = Infinity;
    for (var i = 0; i <= 100; i++) {
      var candidate = hslCss(hsl[0], hsl[1], i / 100);
      if (contrastRatio(hexToRgb(candidate), hexToRgb(panel)) >= 4.5) {
        var dist = Math.abs(i / 100 - hsl[2]);
        if (dist < bestDist) { best = candidate; bestDist = dist; }
      }
    }
    return best;
  }

  /* ---------------- 底图分析（自动取色） ---------------- */
  function analyze(img) {
    var N = 44;
    var c = document.createElement('canvas');
    c.width = N; c.height = N;
    var g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, N, N);
    var d;
    try { d = g.getImageData(0, 0, N, N).data; } catch (e) {
      return { accent: '#ff5a3c', lum: 0.5, detail: 0, grid: [[0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]] };
    }

    var bins = [];
    for (var i = 0; i < 12; i++) bins.push({ w: 0, r: 0, g: 0, b: 0 });

    /* 排版建议用的两个特征，和取色共用这一份像素，不额外缩放。
       L = 每像素亮度；detail = 相邻像素亮度差均值（0-1，越高越花）；
       grid = 3×3 分区平均明度，用来判断文字放画面哪一侧。 */
    var count = N * N;
    var L = new Float32Array(count);
    var sr = 0, sg = 0, sb = 0;
    for (var p = 0, pi = 0; p < d.length; p += 4, pi++) {
      var R = d[p], G = d[p + 1], B = d[p + 2];
      sr += R; sg += G; sb += B;
      L[pi] = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
      var hsl = rgbToHsl(R, G, B);
      if (hsl[1] > 0.16 && hsl[2] > 0.12 && hsl[2] < 0.88) {
        var k = Math.floor(hsl[0] / 30) % 12;
        var w = hsl[1] * (1 - Math.abs(hsl[2] - 0.5) * 1.2);
        bins[k].w += w; bins[k].r += R * w; bins[k].g += G * w; bins[k].b += B * w;
      }
    }
    var dsum = 0, dn = 0;
    for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) {
      var li = y * N + x;
      if (x + 1 < N) { dsum += Math.abs(L[li] - L[li + 1]); dn++; }
      if (y + 1 < N) { dsum += Math.abs(L[li] - L[li + N]); dn++; }
    }
    var detail = dsum / dn;
    var cell = N / 3;
    var grid = [];
    for (var gy = 0; gy < 3; gy++) {
      var row = [];
      for (var gx = 0; gx < 3; gx++) {
        var gs = 0, gn = 0;
        for (var yy = Math.floor(gy * cell); yy < Math.floor((gy + 1) * cell); yy++)
          for (var xx = Math.floor(gx * cell); xx < Math.floor((gx + 1) * cell); xx++) { gs += L[yy * N + xx]; gn++; }
        row.push(+(gs / gn).toFixed(3));
      }
      grid.push(row);
    }

    var top = bins[0];
    for (var j = 1; j < bins.length; j++) if (bins[j].w > top.w) top = bins[j];

    var accent;
    if (top.w > count * 0.02) {
      accent = rgbToHex(top.r / top.w, top.g / top.w, top.b / top.w);
    } else {
      accent = '#ff5a3c';
    }

    // 让强调色足够"上镜"：提高饱和度、把明度夹到中间区间
    var ac = hexToRgb(accent);
    var ah = rgbToHsl(ac[0], ac[1], ac[2]);
    var s2 = Math.max(ah[1], 0.52);
    var l2 = clamp(ah[2], 0.44, 0.64);
    accent = hslCss(ah[0], s2, l2);

    var lum = (0.2126 * (sr / count) + 0.7152 * (sg / count) + 0.0722 * (sb / count)) / 255;
    return { accent: accent, accentHsl: [ah[0], s2, l2], lum: lum, detail: detail, grid: grid };
  }

  /* ---------------- 画布纹理（颗粒） ---------------- */
  var grainTile = null;
  function grainPattern(ctx) {
    if (grainTile) return grainTile;
    var s = 150;
    var c = document.createElement('canvas');
    c.width = c.height = s;
    var g = c.getContext('2d');
    var data = g.createImageData(s, s);
    for (var i = 0; i < data.data.length; i += 4) {
      var v = Math.random() * 255;
      data.data[i] = data.data[i + 1] = data.data[i + 2] = v;
      data.data[i + 3] = 22;
    }
    g.putImageData(data, 0, 0);
    grainTile = c;
    return c;
  }

  /* ---------------- 随机 ---------------- */
  function rng(seed) {
    var s = (seed || 1) % 2147483647;
    if (s <= 0) s += 2147483646;
    return function () {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
  }

  /* ---------------- 文字排版基础 ---------------- */
  var CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef\u2018\u2019\u201c\u201d]/;
  var LH_SCALE = 1; // 行高倍率（由 style.lineHeight 驱动）

  /* 单次渲染期的外部状态：分块样式、分块位移（相对短边的比例）、命中框 */
  var MODS = {};      // { role: { font, scale } } —— 跟着文案走，所有版式共享
  var POS = {};       // { role: { dx, dy } } —— 跟着版式走
  var UNIT = 1;       // 位移的换算基准（画布短边）
  var BOXES = [];     // 本次渲染绘制出的文本块位置，供画布拖拽命中
  var BASES = {};     // { role: 名义字号 }（不含分块缩放、不含自动适配）—— 供界面换算 px

  function modOf(role) { return (role && MODS[role]) || null; }

  function tokenize(str) {
    var out = [], buf = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (CJK.test(ch)) {
        if (buf) { out.push(buf); buf = ''; }
        out.push(ch);
      } else if (ch === ' ') {
        if (buf) { out.push(buf); buf = ''; }
        out.push(' ');
      } else {
        buf += ch;
      }
    }
    if (buf) out.push(buf);
    return out;
  }

  function setFont(ctx, size, weight, family) {
    ctx.font = (weight || 400) + ' ' + size + 'px ' + family;
    try { ctx.letterSpacing = '0px'; } catch (e) {}
  }

  function setSpacing(ctx, ls) {
    try { ctx.letterSpacing = (ls || 0) + 'px'; } catch (e) {}
  }

  /* 行首禁则：这些符号不能出现在行首 */
  var NO_LINE_START = /^[。，、；：！？）」』】…·%\)\]\},.;:!?]$/;

  function wrapText(ctx, text, maxW) {
    var paras = String(text == null ? '' : text).split('\n');
    var lines = [];
    for (var i = 0; i < paras.length; i++) {
      var para = paras[i].replace(/\s+$/, '');
      if (!para.trim()) { lines.push(''); continue; }
      var toks = tokenize(para.replace(/^\s+/, ''));
      var pl = [];
      var line = '';
      for (var t = 0; t < toks.length; t++) {
        var tok = toks[t];
        /* 无空格长串（URL、编号）整块比可用宽度还宽时按字符切行，
           否则它会作为一个不可断的 token 撑出画布 */
        if (tok !== ' ' && ctx.measureText(tok).width > maxW) {
          if (line) { pl.push(line.replace(/\s+$/, '')); line = ''; }
          var chunk = '';
          for (var ci = 0; ci < tok.length; ci++) {
            var tc = chunk + tok.charAt(ci);
            if (chunk && ctx.measureText(tc).width > maxW) {
              pl.push(chunk);
              chunk = tok.charAt(ci);
            } else {
              chunk = tc;
            }
          }
          if (chunk) pl.push(chunk);
          continue;
        }
        var test = line + tok;
        if (line && ctx.measureText(test).width > maxW) {
          pl.push(line.replace(/\s+$/, ''));
          line = tok === ' ' ? '' : tok;
        } else {
          line = test;
        }
      }
      if (line.trim()) pl.push(line.replace(/\s+$/, ''));

      // 行首禁则：把跑到下一行行首的标点收回到上一行
      for (var k = 1; k < pl.length; k++) {
        while (pl[k].length && NO_LINE_START.test(pl[k].charAt(0))) {
          pl[k - 1] += pl[k].charAt(0);
          pl[k] = pl[k].slice(1);
        }
      }
      for (var q = 0; q < pl.length; q++) if (pl[q].length) lines.push(pl[q]);
    }
    return lines.length ? lines : [];
  }

  /* 均衡断行：在不增加行数的前提下收窄行宽，避免"孤字成行" */
  function balancedWrap(ctx, text, maxW) {
    var base = wrapText(ctx, text, maxW);
    if (base.length < 2) return base;
    var lo = maxW * 0.42, hi = maxW, best = base, guard = 0;
    while (hi - lo > 1 && guard < 11) {
      var mid = (lo + hi) / 2;
      var l = wrapText(ctx, text, mid);
      if (l.length <= base.length) { best = l; hi = mid; } else { lo = mid; }
      guard++;
    }
    return best;
  }

  /* 生成文本块 */
  function makeBlock(ctx, o) {
    var mod = o.raw ? null : modOf(o.role);
    // 记录该角色第一次出现时的名义字号（换算 px 用；reflow 缩小的字号不覆盖）
    if (o.role && !o.raw && !(o.role in BASES)) BASES[o.role] = o.size;
    var size = o.size * (mod && mod.scale > 0 ? mod.scale : 1);
    var family = o.family, weight = o.weight || 400;

    if (mod && mod.font && FAMILIES[mod.font]) {
      var F = FAMILIES[mod.font];
      family = F.stack;
      if (F.minWeight) weight = Math.max(weight, F.minWeight);
    }

    setFont(ctx, size, weight, family);
    setSpacing(ctx, o.ls);
    var lines = o.balance ? balancedWrap(ctx, o.text, o.maxW) : wrapText(ctx, o.text, o.maxW);
    var lh = size * (o.lh || 1.4) * LH_SCALE;
    var width = 0;
    for (var i = 0; i < lines.length; i++) {
      var w = ctx.measureText(lines[i]).width;
      if (w > width) width = w;
    }
    return {
      lines: lines, size: size, lh: lh, width: width,
      height: lines.length * lh, family: family, weight: weight,
      ls: o.ls || 0, align: o.align || 'left', role: o.role || ''
    };
  }

  /* 自动缩放：行数超限就缩字号 */
  function reflow(o, size) {
    var c = {};
    for (var k in o) c[k] = o[k];
    c.size = size;
    return c;
  }

  /* 传入的字号已经包含分块缩放，标记 raw 避免二次缩放 */
  function reflowRaw(o, size) {
    var c = reflow(o, size);
    c.raw = true;
    return c;
  }

  function fitBlock(ctx, o, maxLines) {
    if (!o.text || !String(o.text).trim()) return null;
    var size = o.size;
    var b = makeBlock(ctx, o);
    var guard = 0;
    // 分块放大过的话，允许缩回版式原本的最小值，保证行数约束不被突破
    var mod = modOf(o.role);
    var floor = o.size * 0.42 / (mod && mod.scale > 1 ? mod.scale : 1);
    while ((b.lines.length > maxLines) && guard < 60 && size > floor) {
      size *= 0.955;
      b = makeBlock(ctx, reflow(o, size));
      guard++;
    }
    return b;
  }

  /* 按可用高度反推字号 */
  function fitByHeight(ctx, o, maxLines, maxH) {
    var b = fitBlock(ctx, o, maxLines);
    var guard = 0;
    while (b && b.height > maxH && guard < 40 && b.size > o.size * 0.4) {
      b = makeBlock(ctx, reflowRaw(o, b.size * 0.95));
      guard++;
    }
    return b;
  }

  /* 在"行数上限 + 高度上限"内找最大字号（比一味缩小更不容易把标题做小） */
  function bestFit(ctx, o, maxLines, maxH) {
    var mod = modOf(o.role);
    var lo = o.size * 0.26 / (mod && mod.scale > 1 ? mod.scale : 1);
    var hi = o.size;
    // 先登记版式名义字号：下面二分搜索第一次用的是下界 lo，
    // 若让 makeBlock 记下它，标题 px 换算会被污染成 0.26 倍。
    if (o.role && !(o.role in BASES)) BASES[o.role] = o.size;
    var best = makeBlock(ctx, reflow(o, lo));
    var guard = 0;
    while (hi - lo > 0.6 && guard < 13) {
      var mid = (lo + hi) / 2;
      var b = makeBlock(ctx, reflow(o, mid));
      if (b.lines.length <= maxLines && b.height <= maxH) { best = b; lo = mid; }
      else hi = mid;
      guard++;
    }
    return best;
  }

  function paint(ctx, b, x, y, color) {
    if (!b || !b.lines.length) return;
    // 元素清单里隐藏的文字块：不画也不登记命中框
    if (b.role && MODS[b.role] && MODS[b.role].hidden) return;

    // 分块手动颜色：blockOf(role).color 覆盖版式给的默认色
    var modC = b.role && MODS[b.role] && MODS[b.role].color;
    if (modC) color = modC;

    // 分块手动位移：不改动版式本身的排布，只把这一块挪走
    var pos = (b.role && POS[b.role]) || null;
    if (pos) {
      if (pos.dx) x += pos.dx * UNIT;
      if (pos.dy) y += pos.dy * UNIT;
    }

    setFont(ctx, b.size, b.weight, b.family);
    setSpacing(ctx, b.ls);
    ctx.fillStyle = color || '#fff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = b.align;
    for (var i = 0; i < b.lines.length; i++) {
      if (b.lines[i]) ctx.fillText(b.lines[i], x, y + i * b.lh + b.lh / 2);
    }

    if (b.role) {
      var left = b.align === 'center' ? x - b.width / 2 : b.align === 'right' ? x - b.width : x;
      BOXES.push({
        role: b.role, x: left, y: y,
        w: Math.max(b.width, 1),
        h: Math.max(b.lines.length * b.lh, 1),  // 分栏时 b.height 是整块高度，这里按实际行数算
        size: b.size, lines: b.lines.length,
        color: color   // 实际画出来的颜色，供界面色块读取
      });
    }
  }

  /* ---------------- 画面元素 ---------------- */
  function cover(ctx, img, x, y, w, h) {
    var ir = img.width / img.height, br = w / h, sw, sh, sx, sy;
    if (ir > br) { sh = img.height; sw = sh * br; sx = (img.width - sw) / 2; sy = 0; }
    else { sw = img.width; sh = sw / br; sx = 0; sy = (img.height - sh) / 2; }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  }

  /* 示例底图色调：浓郁 / 暗夜 / 浅调，用来覆盖不同明暗的排版场景 */
  var MOODS = [
    { s: 0.72, l: [0.14, 0.34, 0.08], bl: [0.26, 0.30], bs: 0.92 },
    { s: 0.40, l: [0.06, 0.17, 0.03], bl: [0.16, 0.26], bs: 0.62 },
    { s: 0.44, l: [0.60, 0.76, 0.50], bl: [0.66, 0.28], bs: 0.52 },
    { s: 0.38, l: [0.82, 0.75, 0.62], bl: [0.86, 0.14], bs: 0.22, spread: 20 }
  ];

  function procedural(ctx, x, y, w, h, seed, mood) {
    var rnd = rng(seed || 7);
    var hue = rnd() * 360;
    var md = MOODS[(mood == null ? Math.floor((seed || 7) / 5) : mood) % MOODS.length];
    var dark = md.l[1] < 0.4;

    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();

    var spread = md.spread || null;
    var g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, hslCss(hue, md.s, md.l[0]));
    g.addColorStop(0.5, hslCss(hue + (spread ? spread * 0.45 : 26), md.s, md.l[1]));
    g.addColorStop(1, hslCss(hue + (spread || 62), md.s * 0.9, md.l[2]));
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);

    for (var i = 0; i < 9; i++) {
      var r = (0.16 + rnd() * 0.52) * Math.max(w, h);
      var bx = x + rnd() * w, by = y + rnd() * h;
      var rg = ctx.createRadialGradient(bx, by, 0, bx, by, r);
      var hh = (hue + (spread ? rnd() * spread : 24 + rnd() * 150)) % 360;
      var bl = md.bl[0] + rnd() * md.bl[1];
      rg.addColorStop(0, hslCss(hh, md.bs, bl).replace('hsl', 'hsla').replace(')', ',0.6)'));
      rg.addColorStop(1, hslCss(hh, md.bs, bl).replace('hsl', 'hsla').replace(')', ',0)'));
      ctx.fillStyle = rg;
      ctx.fillRect(x, y, w, h);
    }

    // 暗角，让画面更"像照片"
    var vg = ctx.createRadialGradient(x + w / 2, y + h * 0.45, Math.min(w, h) * 0.15, x + w / 2, y + h * 0.45, Math.max(w, h) * 0.78);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, dark ? 'rgba(0,0,0,0.62)' : 'rgba(0,0,0,0.24)');
    ctx.fillStyle = vg;
    ctx.fillRect(x, y, w, h);

    ctx.restore();
  }

  /* 底图缩小/移开后露出的空隙，用同一张图柔化+压暗垫底，避免出现死黑边。
     外扩绘制一圈再靠上层 clip 裁掉，防止高斯模糊在边缘露出透明。 */
  function backdrop(ctx, img, x, y, w, h, blurPx) {
    var p = Math.max(w, h) * 0.06;
    ctx.save();
    /* filter 的 px 是设备像素，按渲染倍率折算，缩略图才不会被糊成一片 */
    ctx.filter = 'blur(' + Math.max(0.6, blurPx).toFixed(1) + 'px)';
    cover(ctx, img, x - p, y - p, w + p * 2, h + p * 2);
    ctx.filter = 'none';
    ctx.fillStyle = 'rgba(8,8,11,0.42)';
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  }

  /* bg = { scale, dx, dy }：scale 是相对「铺满」的倍率，dx/dy 以画布短边为单位平移。
     变换以照片区中心为锚点，仍按 cover 裁切，所以放大 = 看局部特写、缩小 = 露边留白。 */
  function photo(ctx, P, rect, opts) {
    opts = opts || {};
    var x = rect.x, y = rect.y, w = rect.w, h = rect.h;
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    if (P.img && P.img.width && P.img.height) {
      var im = P.img;
      var pad = opts.blur ? Math.max(w, h) * 0.06 : 0;
      // ctx.filter 的 blur 半径按设备像素解释，不受 transform 缩放；这里乘渲染倍率把设计像素折算成设备像素，保证预览与 2× 导出一致
      if (opts.blur) ctx.filter = 'blur(' + Math.max(w, h) * 0.022 * (P.scale || 1) + 'px)';
      var X = x - pad, Y = y - pad, Wd = w + pad * 2, Hd = h + pad * 2;

      var bg = P.bg || null;
      var sc = bg ? Math.max(0.2, Math.min(5, Number(bg.scale) || 1)) : 1;
      var unit = Math.min(P.w, P.h);
      var ox = bg ? (Number(bg.dx) || 0) * unit : 0;
      var oy = bg ? (Number(bg.dy) || 0) * unit : 0;

      /* 整张图按 cover 系数绘制（不裁剪），照片区只是取景框。
         默认居中时看到的画面和原来的 cover 完全一致；平移时露出的是源图里
         原本被裁掉的相邻区域，而不是把裁好的一小块图搬来搬去。 */
      var k = Math.max(Wd / im.width, Hd / im.height);
      var dw = im.width * k * sc, dh = im.height * k * sc;

      /* 图片比取景框大时，把平移限制在「刚好盖住」的范围内 —— 拖到图片边缘就停住，
         永远不会露出白边；图片比取景框小（主动缩小）时才允许自由摆放并垫柔化底图。 */
      var slackX = Math.max(0, (dw - Wd) / 2);
      var slackY = Math.max(0, (dh - Hd) / 2);
      var effX = Math.max(-slackX, Math.min(slackX, ox));
      var effY = Math.max(-slackY, Math.min(slackY, oy));

      var nx = X + Wd / 2 + effX - dw / 2;
      var ny = Y + Hd / 2 + effY - dh / 2;
      var covered = nx <= X + 0.5 && ny <= Y + 0.5 &&
                    nx + dw >= X + Wd - 0.5 && ny + dh >= Y + Hd - 0.5;
      if (!covered) backdrop(ctx, im, x, y, w, h, Math.min(w, h) * 0.016 * (P.scale || 1));
      ctx.drawImage(im, nx, ny, dw, dh);
      if (opts.blur) ctx.filter = 'none';
      P.__bgEff = { dx: effX / unit, dy: effY / unit, covered: covered };
    } else {
      procedural(ctx, x, y, w, h, P.seed);
    }
    ctx.restore();
  }

  function mask(ctx, P, rect) {
    var st = P.style, s = Number(st.maskStrength);
    if (!s || st.mask === 'none') return;
    var x = rect.x, y = rect.y, w = rect.w, h = rect.h;
    // 遮罩跟随文字明暗：亮字压暗、暗字提亮
    var dark = st.tone === 'dark';
    var base = dark ? '255,251,244' : '6,6,9';
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();

    if (st.mask === 'bottom' || st.mask === 'top') {
      var a = Math.min(0.96, s * 1.1);
      var g;
      if (st.mask === 'bottom') {
        g = ctx.createLinearGradient(0, y + h * 0.16, 0, y + h);
        g.addColorStop(0, 'rgba(' + base + ',0)');
        g.addColorStop(0.45, 'rgba(' + base + ',' + (a * 0.42).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(' + base + ',' + a.toFixed(3) + ')');
      } else {
        g = ctx.createLinearGradient(0, y, 0, y + h * 0.84);
        g.addColorStop(0, 'rgba(' + base + ',' + a.toFixed(3) + ')');
        g.addColorStop(0.5, 'rgba(' + base + ',' + (a * 0.38).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(' + base + ',0)');
      }
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
    } else if (st.mask === 'full') {
      ctx.fillStyle = 'rgba(' + base + ',' + Math.min(0.86, s).toFixed(3) + ')';
      ctx.fillRect(x, y, w, h);
    } else if (st.mask === 'duotone') {
      ctx.globalCompositeOperation = dark ? 'screen' : 'overlay';
      ctx.fillStyle = hexA(P.pal.accent, s * 0.85);
      ctx.fillRect(x, y, w, h);
      ctx.globalCompositeOperation = dark ? 'screen' : 'multiply';
      ctx.fillStyle = hexA(P.pal.accent, s * 0.3);
      ctx.fillRect(x, y, w, h);
      ctx.globalCompositeOperation = 'source-over';
      var g2 = ctx.createLinearGradient(0, y, 0, y + h);
      g2.addColorStop(0, 'rgba(' + base + ',0.04)');
      g2.addColorStop(1, 'rgba(' + base + ',' + (s * 0.42).toFixed(3) + ')');
      ctx.fillStyle = g2;
      ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
  }

  function grain(ctx, w, h) {
    var pat = ctx.createPattern(grainPattern(), 'repeat');
    if (!pat) return;
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  /* ---------------- 派生尺寸 ---------------- */
  function metrics(w, h, style) {
    // 横版画幅按"接近 4:3 的等效短边"估算，否则字会显得过小
    var unit = Math.min(w, h * 1.35);
    var base = unit * 0.105 * (style.titleScale || 1);
    return {
      m: unit * 0.072 * (style.padding || 1),
      title: base,
      sub: base * 0.4,
      body: base * 0.215,
      kicker: base * 0.185,
      footer: base * 0.155,
      gapS: base * 0.2,
      gapM: base * 0.4,
      gapL: base * 0.72
    };
  }

  function buildPalette(style, an) {
    var light = style.tone !== 'dark';
    var panel = light ? '#0b0b0d' : '#f2efe6';
    // 手动取色必须与输入框一致；只有自动取色按文字所在 panel 收敛可读性。
    var accent = style.accent || (an && an.accent) || '#ff5a3c';
    if (!style.accent) accent = readableAccent(accent, panel);
    var ink = light ? '#f8f6f1' : '#121214';
    return {
      ink: ink,
      ink2: hexA(ink, light ? 0.76 : 0.7),
      ink3: hexA(ink, light ? 0.54 : 0.5),
      accent: accent,
      panel: panel
    };
  }

  /* 正文行长上限（按字号折算字数），避免宽画幅下一行跑太远 */
  function measureLimit(size, chars) { return size * chars; }

  /* ---------------- 节日装饰 ---------------- */

  /* 双细线装饰框，返回内框 inset（供内容定位） */
  function festFrame(ctx, pal, w, h, inset, lw) {
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = Math.max(1.4, lw);
    ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
    var i2 = inset + Math.max(3, lw * 2.4);
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = Math.max(1, lw * 0.5);
    ctx.strokeRect(i2, i2, w - i2 * 2, h - i2 * 2);
    ctx.restore();
    return i2;
  }

  /* 印章：accent 底圆角方块，落款前 4 字按传统右起 2×2 排 */
  function sealStamp(ctx, P, x, y, size, text) {
    var chars = String(text || '').replace(/\s+/g, '').slice(0, 4).split('');
    if (!chars.length || size < 16) return;
    var pal = P.pal, r = Math.max(2, size * 0.09);
    ctx.save();
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + size, y, x + size, y + size, r);
    ctx.arcTo(x + size, y + size, x, y + size, r);
    ctx.arcTo(x, y + size, x, y, r);
    ctx.arcTo(x, y, x + size, y, r);
    ctx.closePath();
    ctx.fill();
    var cell = size / 2;
    ctx.fillStyle = pal.panel;   // 印面文字取与正文明暗相反的颜色，保证可读
    setFont(ctx, size * 0.33, 700, FAMILIES.kai.stack);
    setSpacing(ctx, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < chars.length; i++) {
      var cx = x + (1 - (i % 2)) * cell + cell / 2;   // 右列在前
      var cy = y + Math.floor(i / 2) * cell + cell / 2;
      ctx.fillText(chars[i], cx, cy + size * 0.02);
    }
    ctx.restore();
  }

  /* =====================================================================
   * 版式
   * ==================================================================== */
  var TEMPLATES = {

    /* ------------- 1. 居中聚焦 ------------- */
    center: {
      name: '居中聚焦',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;
        photo(ctx, P, { x: 0, y: 0, w: w, h: h }, { blur: s.mask === 'blur' });
        mask(ctx, P, { x: 0, y: 0, w: w, h: h });

        var maxW = w - m.m * 2;
        var bodyW = Math.min(maxW * 0.78, measureLimit(m.body, 32));

        function build(kk) {
          return {
            k: c.kicker ? makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * kk, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * kk * 0.26, maxW: maxW, align: 'center' }) : null,
            t: fitBlock(ctx, { role: 'title', text: c.title, size: m.title * kk, weight: f.titleWeight, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.16, maxW: maxW, align: 'center' }, 3),
            sub: c.sub ? makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub * kk, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.5, lh: 1.4, maxW: Math.min(maxW * 0.9, measureLimit(m.sub * kk, 22)), align: 'center' }) : null,
            bd: c.body ? fitBlock(ctx, { role: 'body', text: c.body, size: m.body * kk, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.85, maxW: bodyW, align: 'center' }, 6) : null,
            ft: c.footer ? makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.16, maxW: maxW, align: 'center' }) : null
          };
        }

        function total(o) {
          var t = 0;
          if (o.k) t += o.k.height + m.gapS;
          if (o.t) t += o.t.height;
          if (o.sub) t += m.gapS * 1.2 + o.sub.height;
          if (o.bd) t += m.gapM * 1.1 + o.bd.height;
          return t;
        }

        var B = build(1);
        var maxTotal = h - m.m * 2.2;
        var tot = total(B);
        if (tot > maxTotal) B = build(Math.max(0.55, maxTotal / tot));

        var k = B.k, t = B.t, sub = B.sub, bd = B.bd, ft = B.ft;
        var y = h * 0.5 - total(B) / 2;
        var cx = w / 2;

        if (k) {
          // 小装饰线
          var lw = Math.max(24, m.m * 0.28);
          if (!s.decorOff) {
            ctx.fillStyle = pal.accent;
            ctx.fillRect(cx - lw / 2, y - m.gapS * 0.9, lw, Math.max(2, w * 0.0035));
          }
          paint(ctx, k, cx, y, pal.accent);
          y += k.height + m.gapS;
        }
        if (t) { paint(ctx, t, cx, y, pal.ink); y += t.height; }
        if (sub) { y += m.gapS * 1.2; paint(ctx, sub, cx, y, pal.ink2); y += sub.height; }
        if (bd) { y += m.gapM * 1.1; paint(ctx, bd, cx, y, pal.ink3); }
        if (ft) paint(ctx, ft, cx, h - m.m * 0.62, pal.ink3);
      }
    },

    /* ------------- 2. 底部色带 ------------- */
    band: {
      name: '底部色带',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;
        photo(ctx, P, { x: 0, y: 0, w: w, h: h }, { blur: s.mask === 'blur' });
        if (s.mask !== 'none') mask(ctx, P, { x: 0, y: 0, w: w, h: h });

        var padX = m.m * 0.92;
        var padY = m.m * 0.82;
        var maxW = w - padX * 2;
        var bodyW = Math.min(maxW * 0.92, measureLimit(m.body, 40));

        function build(kk) {
          return {
            k: c.kicker ? makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * kk, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * kk * 0.22, maxW: maxW, align: 'left' }) : null,
            t: fitBlock(ctx, { role: 'title', text: c.title, size: m.title * 0.95 * kk, weight: f.titleWeight, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.14, maxW: maxW, align: 'left' }, 3),
            bd: c.body ? fitBlock(ctx, { role: 'body', text: c.body, size: m.body * kk, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.75, maxW: bodyW, align: 'left' }, 4) : null,
            ft: c.footer ? makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.14, maxW: maxW, align: 'left' }) : null
          };
        }

        function inner(o) {
          var v = 0;
          if (o.k) v += o.k.height + m.gapS * 0.9;
          if (o.t) v += o.t.height;
          if (o.bd) v += m.gapM * 0.9 + o.bd.height;
          if (o.ft) v += m.gapM + o.ft.height;
          return v;
        }

        var B = build(1);
        var cap = h * 0.74 - padY * 2;
        if (inner(B) > cap) B = build(Math.max(0.5, cap / inner(B)));

        var k = B.k, t = B.t, bd = B.bd, ft = B.ft;
        var bandH = inner(B) + padY * 2;
        var bandY = h - bandH;

        ctx.fillStyle = pal.panel;
        ctx.fillRect(0, bandY, w, bandH);
        if (!s.decorOff) {
          ctx.fillStyle = pal.accent;
          ctx.fillRect(0, bandY, w, Math.max(3, w * 0.005));
        }

        var y = bandY + padY;
        if (k) { paint(ctx, k, padX, y, pal.accent); y += k.height + m.gapS * 0.9; }
        if (t) { paint(ctx, t, padX, y, pal.ink); y += t.height; }
        if (bd) { y += m.gapM * 0.9; paint(ctx, bd, padX, y, pal.ink2); y += bd.height; }
        if (ft) { y += m.gapM; paint(ctx, ft, padX, y, pal.ink3); }
      }
    },

    /* ------------- 3. 左侧竖栏 ------------- */
    panel: {
      name: '左侧竖栏',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;
        photo(ctx, P, { x: 0, y: 0, w: w, h: h }, { blur: s.mask === 'blur' });

        var pw = w * 0.47;
        ctx.fillStyle = pal.panel;
        ctx.fillRect(0, 0, pw, h);

        var padX = m.m * 0.72;
        var maxW = pw - padX * 2;

        var k = c.kicker ? makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * 0.95, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * 0.2, maxW: maxW, align: 'left' }) : null;
        var t = fitBlock(ctx, { role: 'title', text: c.title, size: m.title * 0.78, weight: f.titleWeight, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.2, maxW: maxW, align: 'left' }, 4);
        var sub = c.sub ? makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub * 0.86, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.4, lh: 1.5, maxW: maxW, align: 'left' }) : null;
        var bd = c.body ? fitBlock(ctx, { role: 'body', text: c.body, size: m.body * 0.94, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.8, maxW: maxW, align: 'left' }, 7) : null;
        var ft = c.footer ? makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer * 0.92, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.12, maxW: maxW, align: 'left' }) : null;

        var total = 0;
        if (k) total += k.height + m.gapM * 0.8;
        if (t) total += t.height;
        if (sub) total += m.gapS * 1.4 + sub.height;
        if (bd) total += m.gapM * 1.1 + bd.height;

        // 内容过高时整体缩排，避免压到落款或出血
        var maxTotal = h - m.m * 2.3;
        if (total > maxTotal) {
          var kk = Math.max(0.55, maxTotal / total);
          if (k) k = makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * 0.95 * kk, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * 0.2 * kk, maxW: maxW, align: 'left' });
          if (t) t = fitBlock(ctx, { role: 'title', text: c.title, size: m.title * 0.78 * kk, weight: f.titleWeight, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.2, maxW: maxW, align: 'left' }, 5);
          if (sub) sub = makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub * 0.86 * kk, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.4, lh: 1.5, maxW: maxW, align: 'left' });
          if (bd) bd = fitBlock(ctx, { role: 'body', text: c.body, size: m.body * 0.94 * kk, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.8, maxW: maxW, align: 'left' }, 8);
          total = 0;
          if (k) total += k.height + m.gapM * 0.8;
          if (t) total += t.height;
          if (sub) total += m.gapS * 1.4 + sub.height;
          if (bd) total += m.gapM * 1.1 + bd.height;
        }

        var y = (h - total) / 2;
        // 强调方块
        var sq = Math.max(14, m.m * 0.16);
        if (!s.decorOff) {
          ctx.fillStyle = pal.accent;
          ctx.fillRect(padX, y - sq - m.gapM * 0.7, sq, sq);
        }

        if (k) { paint(ctx, k, padX, y, pal.accent); y += k.height + m.gapM * 0.8; }
        if (t) { paint(ctx, t, padX, y, pal.ink); y += t.height; }
        if (sub) { y += m.gapS * 1.4; paint(ctx, sub, padX, y, pal.ink2); y += sub.height; }
        if (bd) { y += m.gapM * 1.1; paint(ctx, bd, padX, y, pal.ink3); }

        if (ft) {
          if (!s.decorOff) {
            ctx.fillStyle = pal.accent;
            ctx.fillRect(padX, h - m.m * 0.95, maxW * 0.24, Math.max(2, w * 0.0028));
          }
          paint(ctx, ft, padX, h - m.m * 0.62, pal.ink3);
        }
      }
    },

    /* ------------- 4. 杂志上下 ------------- */
    magazine: {
      name: '杂志上下',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;

        ctx.fillStyle = pal.panel;
        ctx.fillRect(0, 0, w, h);

        var padX = m.m;
        var maxW = w - padX * 2;

        // 先量文字，再决定上区高度，避免高瘦画幅里上区空一大块
        var k = c.kicker ? makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * 0.92, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * 0.2, maxW: maxW, align: 'left' }) : null;
        var tOpts = { role: 'title', text: c.title, size: m.title * 0.82, weight: f.titleWeight, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.1, maxW: maxW, align: 'left' };
        var headGap = k ? k.height + m.gapS * 0.8 : 0;
        var t = c.title ? bestFit(ctx, tOpts, 2, h * 0.28 - m.m - headGap) : null;

        var topH = clamp(m.m * 0.62 + headGap + (t ? t.height : 0) + m.m * 0.6, h * 0.15, h * 0.33);
        var availT = topH - m.m * 1.05 - headGap;
        if (t) t = bestFit(ctx, tOpts, 2, Math.max(availT, m.title * 0.4));

        // ---- 先量下方文字块，图片吃掉剩余高度 ----
        var colGap = m.m * 0.55;
        var colW = Math.min((maxW - colGap) / 2, measureLimit(m.body, 22));
        var bodyOpts = { role: 'body', text: c.body, size: m.body * 0.92, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.8, maxW: colW, align: 'left' };
        var blk = c.body ? makeBlock(ctx, bodyOpts) : null;
        var sub = c.sub ? makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub * 0.8, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.4, lh: 1.45, maxW: maxW, align: 'left' }) : null;

        function blockH() {
          var hh = sub ? sub.height + m.gapM : 0;
          if (blk) hh += blk.lines.length < 3 ? blk.height : Math.ceil(blk.lines.length / 2) * blk.lh;
          if (c.footer) hh += m.footer * 1.5 + m.gapM * 0.7; // 给落款留位，避免压字
          return hh;
        }

        var imgH = clamp(h - topH - blockH() - m.m * 1.0, h * 0.30, h * 0.60);
        var avail = h - topH - imgH;
        var g2 = 0;
        while (blk && blockH() > avail - m.m * 0.9 && g2 < 26 && blk.size > m.body * 0.55) {
          blk = makeBlock(ctx, reflowRaw(bodyOpts, blk.size * 0.95));
          g2++;
        }
        imgH = clamp(h - topH - blockH() - m.m * 1.0, h * 0.30, h * 0.60);
        avail = h - topH - imgH;

        var imgY = topH;
        photo(ctx, P, { x: 0, y: imgY, w: w, h: imgH });
        mask(ctx, P, { x: 0, y: imgY, w: w, h: imgH });

        var y = m.m * 0.62;
        if (k) { paint(ctx, k, padX, y, pal.accent); y += k.height + m.gapS * 0.8; }
        if (t) paint(ctx, t, padX, y, pal.ink);

        var yb = imgY + imgH + Math.max(m.m * 0.85, (avail - blockH()) / 2);
        if (sub) { paint(ctx, sub, padX, yb, pal.ink); yb += sub.height + m.gapM; }

        if (blk) {
          if (blk.lines.length < 3) {
            // 行数太少就不分栏，直接用整幅宽度
            paint(ctx, makeBlock(ctx, { role: 'body', raw: true, text: c.body, size: blk.size, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.8, maxW: Math.min(maxW, measureLimit(blk.size, 40)), align: 'left' }), padX, yb, pal.ink2);
          } else {
            var half = Math.ceil(blk.lines.length / 2);
            var left = Object.assign({}, blk, { lines: blk.lines.slice(0, half), align: 'left' });
            var right = Object.assign({}, blk, { lines: blk.lines.slice(half), align: 'left' });
            paint(ctx, left, padX, yb, pal.ink2);
            if (right.lines.length) paint(ctx, right, padX + colW + colGap, yb, pal.ink2);
          }
        }

        if (c.footer) {
          var ft = makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer * 0.9, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.12, maxW: maxW, align: 'right' });
          paint(ctx, ft, w - padX, h - m.m * 0.5, pal.ink3);
        }
      }
    },

    /* ------------- 5. 大字压图 ------------- */
    bigtype: {
      name: '大字压图',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;
        photo(ctx, P, { x: 0, y: 0, w: w, h: h }, { blur: s.mask === 'blur' });
        if (s.mask === 'none') {
          // 大字版式即使选"无遮罩"也给一点底部压暗，保证可读
          var g0 = ctx.createLinearGradient(0, h * 0.35, 0, h);
          g0.addColorStop(0, 'rgba(6,6,9,0)');
          g0.addColorStop(1, 'rgba(6,6,9,0.62)');
          ctx.fillStyle = g0;
          ctx.fillRect(0, 0, w, h);
        } else {
          mask(ctx, P, { x: 0, y: 0, w: w, h: h });
        }

        var padX = m.m;
        var maxW = w - padX * 2;

        var k = c.kicker ? makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * 0.24, maxW: maxW * 0.7, align: 'left' }) : null;
        var t = fitBlock(ctx, { role: 'title', text: c.title, size: m.title * 1.42, weight: 900, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.04, maxW: maxW, align: 'left' }, 3);
        var sub = c.sub ? makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.5, lh: 1.4, maxW: maxW * 0.8, align: 'left' }) : null;
        var bd = c.body ? fitBlock(ctx, { role: 'body', text: c.body, size: m.body * 0.94, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.75, maxW: Math.min(maxW * 0.62, measureLimit(m.body, 30)), align: 'left' }, 4) : null;

        // 自下而上排布
        var bottom = h - m.m * 0.9;
        var yBody = bottom;

        if (c.footer) {
          var ft = makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.14, maxW: maxW, align: 'left' });
          paint(ctx, ft, padX, bottom, pal.ink3);
          yBody = bottom - ft.height - m.gapS;
        }

        if (bd) {
          paint(ctx, bd, padX, yBody - bd.height, pal.ink2);
          // 强调线
          if (!s.decorOff) {
            ctx.fillStyle = pal.accent;
            ctx.fillRect(padX, yBody - bd.height - m.gapS * 1.2 - Math.max(3, w * 0.005), Math.max(40, m.m * 0.5), Math.max(3, w * 0.005));
          }
          yBody = yBody - bd.height - m.gapS * 1.2 - Math.max(3, w * 0.005);
        }

        var titleBottom = yBody - (sub ? sub.height + m.gapS * 1.2 : m.gapM * 0.6);
        var titleTop = titleBottom - (t ? t.height : 0);

        if (sub) paint(ctx, sub, padX, titleBottom + m.gapS * 0.2, pal.accent);
        if (t) paint(ctx, t, padX, titleTop, pal.ink);
        if (k) {
          var kY = titleTop - m.gapM - k.height;
          if (!s.decorOff) {
            ctx.fillStyle = pal.accent;
            ctx.fillRect(padX, kY - m.gapS * 1.1, Math.max(20, m.m * 0.22), Math.max(2, w * 0.003));
          }
          paint(ctx, k, padX, kY, pal.ink2);
        }

        // 右侧竖排落款-style 标记
        var vtext = c.footer ? '' : (P.seed % 2 ? 'POSTER' : '');
        if (vtext) {
          ctx.save();
          ctx.translate(w - m.m * 0.5, h - m.m * 0.9);
          ctx.rotate(-Math.PI / 2);
          setFont(ctx, m.footer * 0.9, 600, MONO);
          setSpacing(ctx, m.footer * 0.2);
          ctx.fillStyle = pal.ink3;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(vtext, 0, 0);
          ctx.restore();
        }
      }
    },

    /* ------------- 6. 留白边框 ------------- */
    minimal: {
      name: '留白边框',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;

        ctx.fillStyle = pal.panel;
        ctx.fillRect(0, 0, w, h);

        var padX = m.m;
        var maxW = w - padX * 2;
        var imgY = m.m * 1.55;
        var imgH = h * 0.43;

        photo(ctx, P, { x: padX, y: imgY, w: maxW, h: imgH });
        if (s.mask !== 'none') mask(ctx, P, { x: padX, y: imgY, w: maxW, h: imgH });

        // 顶部眉标
        if (c.kicker) {
          var k = makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * 0.9, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * 0.22, maxW: maxW * 0.6, align: 'left' });
          paint(ctx, k, padX, m.m * 0.45, pal.ink2);
          if (c.footer) {
            var ft = makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer * 0.88, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.12, maxW: maxW * 0.36, align: 'right' });
            paint(ctx, ft, w - padX, m.m * 0.45, pal.accent);
          }
        } else if (c.footer) {
          var ft2 = makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer * 0.88, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.12, maxW: maxW, align: 'right' });
          paint(ctx, ft2, w - padX, m.m * 0.45, pal.accent);
        }

        var textTop = imgY + imgH + m.gapM * 1.1;
        var bottomY = h - m.m * 1.25;
        var maxTextH = bottomY - textTop;
        var AX = padX;

        var bdOpts = { role: 'body', text: c.body, size: m.body * 0.92, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.8, maxW: Math.min(maxW, measureLimit(m.body, 36)), align: 'left' };
        var bd = c.body ? fitBlock(ctx, bdOpts, 4) : null;
        var gb = 0;
        while (bd && bd.height > maxTextH * 0.44 && gb < 26 && bd.size > m.body * 0.5) {
          bd = makeBlock(ctx, reflowRaw(bdOpts, bd.size * 0.95));
          gb++;
        }

        var sub = c.sub ? makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub * 0.82, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.4, lh: 1.45, maxW: maxW, align: s.align || 'left' }) : null;
        var tOpts2 = { role: 'title', text: c.title, size: m.title * 0.92, weight: f.titleWeight, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.15, maxW: maxW, align: s.align || 'left' };
        var t = c.title ? bestFit(ctx, tOpts2, 3, Math.max(maxTextH * 0.66, m.title * 0.4)) : null;

        // 文字部分整体在"图片下方 / 内框上方"之间居中，避免留出突兀的空洞
        var gapTS = m.gapS * 1.1, gapBS = m.gapM * 0.9;
        var hasHead = !!(t || sub);
        var stackH = (t ? t.height : 0) + (t && sub ? gapTS : 0) + (sub ? sub.height : 0) + (hasHead && bd ? gapBS : 0) + (bd ? bd.height : 0);
        var y = textTop + Math.max(0, (maxTextH - stackH) / 2);

        if (t) { paint(ctx, t, AX, y, pal.ink); y += t.height; }
        if (sub) { if (t) y += gapTS; paint(ctx, sub, AX, y, pal.ink2); y += sub.height; }
        if (bd) { if (hasHead) y += gapBS; paint(ctx, bd, AX, y, pal.ink3); }

        // 内边框
        if (!s.decorOff) {
          ctx.strokeStyle = pal.ink3;
          ctx.lineWidth = Math.max(1, w * 0.0012);
          ctx.strokeRect(m.m * 0.34, m.m * 0.34, w - m.m * 0.68, h - m.m * 0.68);
        }
      }
    },

    /* ------------- 7. 节日竖排 ------------- */
    festv: {
      name: '节日竖排',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;
        photo(ctx, P, { x: 0, y: 0, w: w, h: h }, { blur: s.mask === 'blur' });
        if (s.mask !== 'none') {
          mask(ctx, P, { x: 0, y: 0, w: w, h: h });
        } else {
          // 无遮罩也补一层轻压暗，竖排字要压在照片上
          var g0 = ctx.createLinearGradient(0, 0, 0, h);
          g0.addColorStop(0, 'rgba(6,6,9,0.26)');
          g0.addColorStop(0.5, 'rgba(6,6,9,0)');
          g0.addColorStop(1, 'rgba(6,6,9,0.32)');
          ctx.fillStyle = g0;
          ctx.fillRect(0, 0, w, h);
        }

        var fi = s.decorOff ? m.m * 0.38 + Math.max(3, Math.max(1.4, w * 0.002) * 2.4)
                            : festFrame(ctx, pal, w, h, m.m * 0.38, Math.max(1.4, w * 0.002));
        var maxW = w - fi * 2 - m.m;

        // 顶部眉标（居中，两侧饰线）
        var k = c.kicker ? makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * 0.9, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * 0.3, maxW: maxW * 0.7, align: 'center' }) : null;
        var titleTop = fi + m.m * 0.5;
        if (k) {
          paint(ctx, k, w / 2, titleTop, pal.accent);
          var ky = titleTop + k.height / 2;
          var halfW = Math.min(maxW * 0.36, k.width / 2 + m.m * 0.35);
          var lw2 = Math.max(16, (maxW * 0.5 - halfW) * 0.42);
          if (!s.decorOff) {
            ctx.strokeStyle = hexA(pal.accent, 0.8);
            ctx.lineWidth = Math.max(1, w * 0.0012);
            ctx.beginPath();
            ctx.moveTo(w / 2 - halfW - lw2, ky); ctx.lineTo(w / 2 - halfW, ky);
            ctx.moveTo(w / 2 + halfW, ky); ctx.lineTo(w / 2 + halfW + lw2, ky);
            ctx.stroke();
          }
          titleTop += k.height + m.gapM;
        }

        // 底部横排区先量好，竖排标题吃中间剩余空间
        var yB = h - fi - m.m * 0.5;
        var ft = c.footer ? makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer * 0.95, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.18, maxW: maxW, align: 'center' }) : null;
        if (ft) yB -= ft.height + m.gapS;
        var bd = c.body ? fitBlock(ctx, { role: 'body', text: c.body, size: m.body * 0.9, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.8, maxW: Math.min(maxW * 0.82, measureLimit(m.body * 0.9, 26)), align: 'center' }, 3) : null;
        if (bd) yB -= bd.height + m.gapM * 0.6;
        var sub = c.sub ? makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub * 0.85, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.4, lh: 1.5, maxW: maxW * 0.85, align: 'center' }) : null;
        if (sub) yB -= sub.height;

        // 竖排标题：按字竖排，8 字一列、右起，列间留半字空
        var chars = (c.title || '').replace(/\s+/g, '').split('');
        if (chars.length) {
          var cols = chars.length > 16 ? 3 : chars.length > 8 ? 2 : 1;
          var per = Math.ceil(chars.length / cols);
          var sealRoom = ft ? Math.min(m.title * 0.8, m.m * 1.6) + m.gapS * 0.8 : 0;
          var availH = Math.max(m.title * 0.6, yB - titleTop - sealRoom);
          var vt = Math.max(m.title * 0.34, Math.min(m.title * 1.02, availH / (per * 1.12)));
          var colGap = vt * 0.26;
          var totalW = cols * vt + (cols - 1) * colGap;
          // paint 的 center 对齐以 x 为列中心：最右列中心 = 画布中轴 + (总宽 - 列宽) / 2
          var rightC = w / 2 + (totalW - vt) / 2;
          var titleH = per * vt * 1.1 * LH_SCALE;
          for (var ci = 0; ci < cols; ci++) {
            var seg = chars.slice(ci * per, (ci + 1) * per).join('\n');
            var tb = makeBlock(ctx, { role: 'title', text: seg, size: vt, weight: f.titleWeight, family: f.title, ls: 0, lh: 1.1, maxW: vt * 6, align: 'center' });
            paint(ctx, tb, rightC - ci * (vt + colGap), titleTop, pal.ink);
          }
          // 印章挂在最后一列（最左列）下方，与列居中
          if (ft) {
            var sd = Math.min(vt * 1.12, m.title * 0.8);
            var lastC = rightC - (cols - 1) * (vt + colGap);
            if (!s.decorOff && !s.sealOff) sealStamp(ctx, P, lastC - sd / 2, titleTop + titleH + m.gapS * 0.7, sd, c.footer);
          }
        }

        // 底部横排自下而上：落款 → 正文 → 副标
        var yC = h - fi - m.m * 0.5;
        if (ft) { paint(ctx, ft, w / 2, yC - ft.height, pal.ink3); yC -= ft.height + m.gapS; }
        if (bd) { paint(ctx, bd, w / 2, yC - bd.height, pal.ink3); yC -= bd.height + m.gapM * 0.6; }
        if (sub) paint(ctx, sub, w / 2, yC - sub.height, pal.ink2);
      }
    },

    /* ------------- 8. 节日贺卡 ------------- */
    festg: {
      name: '节日贺卡',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, pal = P.pal, f = P.fonts;
        ctx.fillStyle = pal.panel;
        ctx.fillRect(0, 0, w, h);
        var fi = s.decorOff ? m.m * 0.34 + Math.max(3, Math.max(1.2, w * 0.0016) * 2.4)
                            : festFrame(ctx, pal, w, h, m.m * 0.34, Math.max(1.2, w * 0.0016));
        var padX = m.m * 0.9;
        var maxW = w - padX * 2;

        // 顶部横批：居中带边框的小匾额
        var topY = fi + m.m * 0.45;
        if (c.kicker) {
          var kb = makeBlock(ctx, { role: 'kicker', text: c.kicker, size: m.kicker * 0.92, weight: f.kickerWeight, family: f.kicker, ls: m.kicker * 0.34, maxW: w * 0.55, align: 'center' });
          var bw = kb.width + kb.size * 2.1, bh = kb.height + kb.size * 0.6;
          if (!s.decorOff) {
            ctx.strokeStyle = pal.accent;
            ctx.lineWidth = Math.max(1, w * 0.0014);
            ctx.strokeRect((w - bw) / 2, topY, bw, bh);
          }
          paint(ctx, kb, w / 2, topY + (bh - kb.height) / 2, pal.accent);
          topY += bh + m.m * 0.45;
        }

        // 照片先按 40% 高度放，文字若放不下则压缩照片、再不够就整体缩字
        var imgH = h * 0.40;

        function buildAll(kk) {
          var t = c.title ? bestFit(ctx, { role: 'title', text: c.title, size: m.title * 0.88 * kk, weight: f.titleWeight, family: f.title, ls: s.letterSpacing, balance: true, lh: 1.14, maxW: maxW * 0.8, align: 'center' }, 2, Math.max(m.title * 0.5, (bottomY() - textTopOf(imgH, kk)) * 0.5)) : null;
          var sub = c.sub ? makeBlock(ctx, { role: 'sub', text: c.sub, balance: true, size: m.sub * 0.85 * kk, weight: f.bodyWeight, family: f.body, ls: s.letterSpacing * 0.5, lh: 1.45, maxW: maxW * 0.85, align: 'center' }) : null;
          var bd = c.body ? fitBlock(ctx, { role: 'body', text: c.body, size: m.body * 0.9 * kk, weight: f.bodyWeight, family: f.body, ls: 0, lh: 1.8, maxW: Math.min(maxW * 0.8, measureLimit(m.body * 0.9 * kk, 26)), align: 'center' }, 3) : null;
          var ft = c.footer ? makeBlock(ctx, { role: 'footer', text: c.footer, size: m.footer * 0.92 * kk, weight: f.kickerWeight, family: f.kicker, ls: m.footer * 0.16, maxW: maxW * 0.7, align: 'center' }) : null;
          var dh = (t && (sub || bd)) ? m.gapM * 0.85 * kk : 0;
          var sh = (t ? t.height : 0) + dh + (sub ? m.gapS * kk + sub.height : 0) + (bd ? m.gapM * 0.8 * kk + bd.height : 0) + (ft ? m.gapM * 0.8 * kk + ft.height : 0);
          return { t: t, sub: sub, bd: bd, ft: ft, divH: dh, stackH: sh };
        }

        function textTopOf(ih, kk) { return topY + ih + m.gapM * 1.15 * Math.max(0.7, kk); }
        function bottomY() { return h - fi - m.m * 0.55; }

        var B = buildAll(1);
        var avail = bottomY() - textTopOf(imgH, 1);
        if (B.stackH > avail) {
          // 第一步：压缩照片高度（最多压到 0.2h）
          imgH = Math.max(h * 0.2, imgH - (B.stackH - avail) * 0.6);
          avail = bottomY() - textTopOf(imgH, 1);
          // 第二步：整体缩字
          if (B.stackH > avail) B = buildAll(Math.max(0.5, avail / B.stackH));
        }
        var t = B.t, sub = B.sub, bd = B.bd, ft = B.ft, divH = B.divH;

        photo(ctx, P, { x: padX, y: topY, w: maxW, h: imgH });
        if (s.mask !== 'none') mask(ctx, P, { x: padX, y: topY, w: maxW, h: imgH });

        var textTop = textTopOf(imgH, 1);
        var stackH = B.stackH;
        var y = textTop + Math.max(0, (bottomY() - textTop - stackH) / 2);

        if (t) {
          paint(ctx, t, w / 2, y, pal.ink);
          // 印章贴在标题右下侧
          if (ft) {
            var sd = Math.min(t.height * 0.55, m.title * 0.5);
            var sx = w / 2 + t.width / 2 + m.gapS * 1.2;
            if (!s.decorOff && !s.sealOff && sx + sd < w - fi - m.m * 0.2) sealStamp(ctx, P, sx, y + t.height - sd, sd, c.footer);
          }
          y += t.height;
        }
        if (divH) {
          // 饰线 ─◆─
          var dy = y + divH / 2;
          var dw = Math.max(30, m.m * 0.5);
          var r0 = Math.max(3, m.sub * 0.24);
          if (!s.decorOff) {
            ctx.strokeStyle = hexA(pal.accent, 0.85);
            ctx.lineWidth = Math.max(1, w * 0.0012);
            ctx.beginPath();
            ctx.moveTo(w / 2 - dw, dy); ctx.lineTo(w / 2 - r0 * 2.2, dy);
            ctx.moveTo(w / 2 + r0 * 2.2, dy); ctx.lineTo(w / 2 + dw, dy);
            ctx.stroke();
            ctx.save();
            ctx.translate(w / 2, dy);
            ctx.rotate(Math.PI / 4);
            ctx.fillStyle = pal.accent;
            ctx.fillRect(-r0, -r0, r0 * 2, r0 * 2);
            ctx.restore();
          }
          y += divH;
        }
        if (sub) { y += m.gapS; paint(ctx, sub, w / 2, y, pal.ink2); y += sub.height; }
        if (bd) { y += m.gapM * 0.8; paint(ctx, bd, w / 2, y, pal.ink3); y += bd.height; }
        if (ft) { y += m.gapM * 0.8; paint(ctx, ft, w / 2, y, pal.ink3); }
      }
    },

    /* ------------- 9. 素纸竖题 -------------
       左上竖排标题（主列 + 错落下移次列），落款与细线压底，主图右侧出血；
       留白是主体，全画面只有一枚朱砂方印与一条细线用强调色。 */
    paper: {
      name: '素纸竖题',
      draw: function (ctx, P) {
        var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, f = P.fonts;
        /* 素纸竖题的纸底恒定暖纸、文字恒定墨色：换深色底图时不再翻成纯黑主题，
           否则会背离「克制而有温度」的审美，且手动赭石强调色在黑底上对比度不足。
           自动强调色按暖纸底重新收敛到 WCAG AA 4.5:1，手动色仍原样尊重。 */
        var PAPER = '#f2efe6', INK = '#121214';
        var pal = {
          panel: PAPER,
          ink: INK,
          ink2: hexA(INK, 0.7),
          ink3: hexA(INK, 0.64),
          accent: s.accent || readableAccent(
            (P.analysis && P.analysis.accent) || '#ff5a3c', PAPER)
        };
        P.pal = pal;
        // 遮罩也按暖纸逻辑（提亮而非压暗），保证照片与纸底气质一致
        P.style = Object.assign({}, s, { tone: 'dark' });
        var padX = m.m;

        ctx.fillStyle = pal.panel;
        ctx.fillRect(0, 0, w, h);

        // ---- 标题参数：先算名义字号，避免缩排污染 BASES 的 px 换算 ----
        var rawLines = String(c.title == null ? '' : c.title).split('\n')
          .map(function (ln) { return ln.trim(); }).filter(Boolean);
        var hasCJK = CJK.test(rawLines.join(''));
        var titleLimitY = h * 0.62;
        var sealSide = w * 0.033;
        var ts = m.title * 1.12;
        if (rawLines.length && !('title' in BASES)) BASES.title = ts;

        // ---- 右上信息区：均衡断行（balance）杜绝末行孤字，字号退到小字档 ----
        var rx = w - padX;
        var infoMaxW = w * 0.60;
        var infoY = padX * 0.95;
        var kBlk = c.kicker ? makeBlock(ctx, {
          role: 'kicker', text: c.kicker, size: m.kicker * 0.86, weight: f.kickerWeight,
          family: f.kicker, ls: m.kicker * 0.22, maxW: infoMaxW, align: 'right', balance: true
        }) : null;
        if (kBlk) infoY += kBlk.height + m.gapS * 0.55;
        var subBlk = c.sub ? makeBlock(ctx, {
          role: 'sub', text: c.sub, size: m.sub * 0.66, weight: f.bodyWeight,
          family: f.body, ls: m.sub * 0.08, maxW: infoMaxW, align: 'right', balance: true
        }) : null;
        var topInfoBottom = infoY + (subBlk ? subBlk.height : 0);

        // ---- 主图：右侧出血到右、下两边；起点随画幅自适应，让开右上信息与英文大字 ----
        var U = Math.min(w, h * 1.35);   // 与 metrics() 同口径的短边
        var imgX = h >= w ? w * 0.44 : Math.max(w * 0.42, U * 0.44);
        var imgY = h >= w
          ? Math.min(h * 0.42, Math.max(h * 0.34, h - U * 0.88))
          : h * 0.20;
        var titleLimitX = imgX - padX * 0.55;
        var enLayout = null;
        if (!hasCJK && rawLines.length) {
          // 纯西文大字横排：放在顶栏下方、图块上方，占满纸宽，避免被左侧窄栏压小字号
          var hs = ts * 1.15, hb = null, hGuard = 0;
          var hMaxW = w - padX * 2;
          var enStartY = topInfoBottom + m.gapM * 0.55;
          var hMaxH = titleLimitY - enStartY - w * 0.018 - sealSide;
          function horizBlock(size) {
            return makeBlock(ctx, {
              role: 'title', text: rawLines.join('\n'), size: size, weight: f.titleWeight,
              family: f.title, ls: size * 0.02, lh: 1.12, maxW: hMaxW, align: 'left'
            });
          }
          while (hGuard < 40 && hs > m.title * 0.42) {
            hb = horizBlock(hs);
            // 行数没涨说明西文整词没被 wrapText 拆开
            if (hb.lines.length <= rawLines.length && hb.width <= hMaxW && hb.height <= hMaxH) break;
            hs *= 0.94;
            hGuard++;
          }
          if (!hb) hb = horizBlock(hs);
          enLayout = { b: hb, y: enStartY, bottom: enStartY + hb.height };
          imgY = Math.max(imgY, enLayout.bottom + w * 0.03);
        }
        imgY = Math.max(imgY, topInfoBottom + padX * 0.35);
        photo(ctx, P, { x: imgX, y: imgY, w: w - imgX, h: h - imgY }, { blur: s.mask === 'blur' });
        if (s.mask !== 'none') mask(ctx, P, { x: imgX, y: imgY, w: w - imgX, h: h - imgY });

        if (hasCJK) {
          /* 竖排：先按 tokenize 分词（中文单字、西文/数字整串），再分成最多两列。
             多行时第 1 行独立、其余并入第 2 列；单行过长时按 token 数均分两列。 */
          var groups = [];
          if (rawLines.length === 1) {
            var toks = tokenize(rawLines[0]).filter(function (t) { return t !== ' '; });
            if (toks.length <= 6) groups = [toks];
            else {
              /* 超长单行封顶两列：优先在标点后断列，避免在词组中间劈开语义。
                 标点须落在均分点附近，且两列各至少 3 个 token；无标点则退回均分。 */
              var cut = Math.ceil(toks.length / 2);
              var punct = /^[，。：；、！？）》】」』,:;!?)]+$/;
              var tol = Math.max(3, Math.floor(toks.length * 0.25));
              var bestCut = -1, bestDist = Infinity;
              for (var pi = 0; pi < toks.length - 1; pi++) {
                if (!punct.test(toks[pi])) continue;
                var cand = pi + 1;
                if (cand < 3 || toks.length - cand < 3) continue;
                var dist = Math.abs(cand - cut);
                if (dist <= tol && dist < bestDist) { bestDist = dist; bestCut = cand; }
              }
              if (bestCut > 0) cut = bestCut;
              groups = [toks.slice(0, cut), toks.slice(cut)];
            }
          } else {
            // 短标题（合计 <= 5 个 token）即使手动换行也排成单竖行，不拆成错落两列
            var allToks = [];
            rawLines.forEach(function (ln) {
              allToks = allToks.concat(tokenize(ln).filter(function (t) { return t !== ' '; }));
            });
            if (allToks.length <= 5) groups = [allToks];
            else groups = [rawLines[0], rawLines.slice(1).join('')];
          }
          groups = groups.map(function (g) {
            return typeof g === 'string'
              ? tokenize(g).filter(function (t) { return t !== ' '; })
              : g;
          }).filter(function (g) { return g.length; }).slice(0, 2);

          function layoutCols(sizeMain) {
            var out = [], x = padX, maxY = 0, maxX = 0;
            for (var i = 0; i < groups.length; i++) {
              var size = i === 0 ? sizeMain : sizeMain * 0.78;
              var lh = size * 1.04 * LH_SCALE;
              var y0 = i === 0 ? padX * 0.95 : padX * 0.95 + sizeMain * 1.24;
              // 列宽取「单字宽」与「最长西文串宽」的较大者，保证 2026 / LIGHT 不被拆开
              setFont(ctx, size, f.titleWeight, f.title);
              setSpacing(ctx, 0);
              var tokenW = 0;
              for (var t = 0; t < groups[i].length; t++) {
                var tw = ctx.measureText(groups[i][t]).width;
                if (tw > tokenW) tokenW = tw;
              }
              var colW = Math.max(size * 1.02, tokenW * 1.04);
              var b = makeBlock(ctx, {
                role: 'title', text: groups[i].join('\n'), size: size, weight: f.titleWeight,
                family: f.title, ls: 0, lh: 1.04, maxW: colW, align: 'center'
              });
              var cx = x + colW / 2;
              var colH = b.lines.length * lh;
              out.push({ b: b, cx: cx, y0: y0, lh: lh, h: colH, lines: b.lines.length });
              x = cx + colW / 2 * 1.18;
              if (x > maxX) maxX = x;
              if (y0 + colH > maxY) maxY = y0 + colH;
            }
            return { out: out, maxY: maxY, maxX: maxX };
          }

          var lay = layoutCols(ts);
          var guard = 0;
          while (lay.out.length && guard < 40 && ts > m.title * 0.42 &&
                 (lay.maxY + w * 0.018 + sealSide > titleLimitY || lay.maxX > titleLimitX)) {
            ts *= 0.94;
            lay = layoutCols(ts);
            guard++;
          }
          var last = null;
          for (var ci = 0; ci < lay.out.length; ci++) {
            var col = lay.out[ci];
            paint(ctx, col.b, col.cx, col.y0, pal.ink);
            if (BOXES.length) BOXES[BOXES.length - 1].text = col.b.lines.join('');
            last = col;
          }
          if (last && !s.sealOff) {
            ctx.fillStyle = pal.accent;
            ctx.fillRect(last.cx - sealSide / 2,
              last.y0 + last.lines * last.lh + w * 0.018, sealSide, sealSide);
          }
        } else if (enLayout) {
          paint(ctx, enLayout.b, padX, enLayout.y, pal.ink);
          if (!s.sealOff) {
            ctx.fillStyle = pal.accent;
            ctx.fillRect(padX, enLayout.bottom + w * 0.018, sealSide, sealSide);
          }
        }

        // ---- 右上：眉标在上（极小宽字距），副标题在下，均衡断行不留孤字 ----
        if (kBlk) paint(ctx, kBlk, rx, padX * 0.95, pal.ink3);
        if (subBlk) paint(ctx, subBlk, rx, infoY, pal.ink);

        // ---- 左下纸底：落款、细线、正文，全部压在暖纸上，不压右侧照片 ----
        var bottomY = h - padX;
        var bodyMaxW = Math.max(w * 0.18, imgX - padX * 1.45);
        var lineY = bottomY;
        if (c.footer) {
          var ft = fitBlock(ctx, {
            role: 'footer', text: c.footer, size: m.footer * 0.96, weight: f.kickerWeight,
            family: f.kicker, ls: m.footer * 0.14, maxW: bodyMaxW, align: 'left'
          }, 2);
          lineY = bottomY - ft.height;
          paint(ctx, ft, padX, lineY, pal.ink2);
        }
        var ruleTop = lineY - m.gapS * 0.85;
        if (!s.decorOff) {
          ctx.fillStyle = pal.accent;
          ctx.fillRect(padX, ruleTop, Math.min(w * 0.095, bodyMaxW), Math.max(2, w * 0.0022));
        }
        var bd = c.body ? fitBlock(ctx, {
          role: 'body', text: c.body, size: m.body * 0.96, weight: f.bodyWeight,
          family: f.body, ls: 0, lh: 1.7, maxW: Math.min(bodyMaxW, measureLimit(m.body, 24)), align: 'left'
        }, 3) : null;
        if (bd) paint(ctx, bd, padX, ruleTop - bd.height, pal.ink2);
      }
    },

  /* 暖色叠字（R2）：满版暖调 + 圆形图窗 + 巨字错位压图。
     与素纸竖题共用暖纸反白、朱砂单点、宋黑字体，是同一审美主张在「热闹」场景的说法。
     满版底色由 accent 派生，换风格预设时联动；不出现第二块彩色，也不堆砌装饰框。 */
  warmtype: {
    name: '暖色叠字',
    draw: function (ctx, P) {
      var w = P.w, h = P.h, c = P.content, s = P.style, m = P.m, f = P.fonts;
      var U = Math.min(w, h * 1.35);
      var pad = m.m;
      var PAPER = '#f2efe6', INK = '#121214';

      /* 满版底色：由 accent 派生同色系浅一档的暖调，明度夹在 0.50，
         使墨色正文与暖纸反白巨字同时可读；默认赭石落到暖陶橙。 */
      var AH = rgbToHsl.apply(null, hexToRgb(s.accent || (P.analysis && P.analysis.accent) || '#9a5b3e'));
      var field = hslCss(AH[0] + 8, clamp(Math.max(AH[1], 0.42), 0.42, 0.68), 0.53);
      var pal = {
        panel: field,
        ink: INK,
        ink2: hexA(INK, 0.86),
        ink3: hexA(INK, 0.78),
        accent: s.accent || readableAccent((P.analysis && P.analysis.accent) || '#ff5a3c', field)
      };
      P.pal = pal;
      // 遮罩按压暗处理，提升圆内反白巨字的对比度
      P.style = Object.assign({}, s, { tone: 'light' });

      ctx.fillStyle = field;
      ctx.fillRect(0, 0, w, h);

      // 圆形图窗：图字咬合的主体，偏右留出左侧墨色大字区，按短边缩放不变形
      var cr = U * 0.29, cx = w * 0.68, cy = h * 0.56;
      var rect = { x: cx - cr, y: cy - cr, w: cr * 2, h: cr * 2 };
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, cr, 0, Math.PI * 2); ctx.clip();
      photo(ctx, P, rect, { blur: s.mask === 'blur' });
      if (s.mask !== 'none') mask(ctx, P, rect);
      // 暗层 + 暖调统一圆内光影：真图再亮，暖纸反白字压过照片仍清晰
      ctx.fillStyle = hexA(INK, 0.44);
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.fillStyle = hexA(field, 0.16);
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.restore();

      // ---- 巨字标题：短标题走双色错位压圆；长标题（>8 token）走圆外墨色横排 ----
      var rawLines = String(c.title == null ? '' : c.title).split('\n')
        .map(function (ln) { return ln.trim(); }).filter(Boolean).slice(0, 2);
      var toks = tokenize(rawLines.join('')).filter(function (t) { return t !== ' '; });
      var ts0 = m.title * 1.18;
      if (rawLines.length && !('title' in BASES)) BASES.title = ts0;
      var firstMaxW = Math.max(w * 0.16, cx - cr - pad * 0.8);
      var secondMaxW = cr * 1.52;
      if (toks.length > 8) {
        var lg = fitBlock(ctx, {
          role: 'title', text: rawLines.join(''), size: ts0, weight: f.titleWeight,
          family: f.title, ls: ts0 * 0.01, lh: 1.14, maxW: firstMaxW, align: 'left'
        }, 4);
        if (lg) paint(ctx, lg, pad * 0.8, h * 0.50, pal.ink);
        if (!s.decorOff) {
          ctx.fillStyle = pal.accent;
          ctx.fillRect(pad * 0.8, h * 0.50 + (lg ? lg.height : 0) + m.gapS * 0.45,
            Math.min(w * 0.2, firstMaxW), Math.max(2, w * 0.0025));
        }
      } else {
        var bigSize = ts0, bGuard = 0, big1 = null, big2 = null;
        function bigLine(text, idx, size) {
          return makeBlock(ctx, {
            role: 'title', text: text, size: size, weight: f.titleWeight,
            family: f.title, ls: size * 0.01, lh: 1.06,
            maxW: idx === 0 ? firstMaxW : secondMaxW, align: 'left'
          });
        }
        while (bGuard < 40 && bigSize > m.title * 0.42) {
          big1 = bigLine(rawLines[0], 0, bigSize);
          big2 = rawLines.length > 1 ? bigLine(rawLines[1], 1, bigSize) : null;
          // 每行都保持单行，西文整词就不会被 wrapText 拆开
          if (big1.lines.length === 1 && (!big2 || big2.lines.length === 1)) break;
          bigSize *= 0.94;
          bGuard++;
        }
        var y1 = h * 0.52;
        if (big2) {
          paint(ctx, big1, pad * 0.8, y1, pal.ink);
          paint(ctx, big2, cx - cr * 0.72, y1 + big1.lh * 1.06, PAPER);
          if (!s.decorOff) {
            ctx.fillStyle = pal.accent;
            ctx.fillRect(pad * 0.8, y1 + big1.size * 0.14,
              Math.min(w * 0.2, big1.width), Math.max(2, w * 0.0025));
          }
        } else {
          paint(ctx, big1, cx - cr * 0.72, cy - big1.height / 2, PAPER);
        }
      }

      // ---- 左上：眉标极小宽字距 ----
      var kBlk = c.kicker ? fitBlock(ctx, {
        role: 'kicker', text: c.kicker, size: m.kicker * 0.92, weight: f.kickerWeight,
        family: f.kicker, ls: m.kicker * 0.22, maxW: w * 0.36, align: 'left', balance: true
      }, 2) : null;
      if (kBlk) paint(ctx, kBlk, pad, pad * 0.95, pal.ink3);

      // ---- 右侧：中文副标题竖排小字；纯西文改左上横排，不逐字母拆 ----
      if (c.sub) {
        var subStr = String(c.sub);
        if (CJK.test(subStr)) {
          var vSize = m.sub * 0.72, vBlk = null, vGuard = 0;
          while (vGuard < 30 && vSize > m.sub * 0.40) {
            setFont(ctx, vSize, f.bodyWeight, f.body);
            setSpacing(ctx, 0);
            vBlk = makeBlock(ctx, {
              role: 'sub', text: subStr, size: vSize, weight: f.bodyWeight,
              family: f.body, ls: 0, lh: 1.46, maxW: vSize * 1.02, align: 'center'
            });
            if (vBlk.height <= h * 0.30) break;
            vSize *= 0.94;
            vGuard++;
          }
          // 竖排小字：右缘对齐到安全边，避免居中基准把字块推出版心
          if (vBlk) paint(ctx, vBlk, w - pad * 0.30 - vBlk.width / 2, h * 0.12, pal.ink2);
        } else {
          var enSub = fitBlock(ctx, {
            role: 'sub', text: subStr, size: m.sub * 0.66, weight: f.bodyWeight,
            family: f.body, ls: m.sub * 0.08, maxW: w * 0.36, align: 'left', balance: true
          }, 2);
          if (enSub) paint(ctx, enSub, pad, pad * 0.95 + (kBlk ? kBlk.height + m.gapS * 0.45 : 0), pal.ink2);
        }
      }

      // ---- 底部：左正文、右落款，方印跟落款走（朱砂单点）----
      var bottomY = h - pad;
      var footBlk = c.footer ? fitBlock(ctx, {
        role: 'footer', text: c.footer, size: m.footer * 1.02, weight: f.kickerWeight,
        family: f.kicker, ls: m.footer * 0.16, maxW: w * 0.40, align: 'right', balance: true
      }, 2) : null;
      if (footBlk) paint(ctx, footBlk, w - pad, bottomY - footBlk.height, pal.ink);
      var bodyBlk = c.body ? fitBlock(ctx, {
        role: 'body', text: c.body, size: m.body * 0.96, weight: f.bodyWeight,
        family: f.body, ls: 0, lh: 1.65, maxW: w * 0.42, align: 'left', balance: true
      }, 3) : null;
      if (bodyBlk) paint(ctx, bodyBlk, pad, bottomY - bodyBlk.height, pal.ink2);
      if (!s.sealOff) {
        var sealSide = w * 0.032;
        var sealY = footBlk ? bottomY - footBlk.height - sealSide - m.gapS * 0.7 : bottomY - sealSide;
        ctx.fillStyle = pal.accent;
        ctx.fillRect(w - pad - sealSide, sealY, sealSide, sealSide);
      }
    }
  }
};

  var ORDER = ['center', 'band', 'panel', 'magazine', 'bigtype', 'minimal', 'festv', 'festg', 'paper', 'warmtype'];

  /* =====================================================================
   * 主渲染
   * ==================================================================== */
  var RENDER_MIN_SIDE = 1, RENDER_MAX_SIDE = 6000, RENDER_MAX_CANVAS_SIDE = 8192;
  var RENDER_STYLE_NUM = {
    titleScale: [0.4, 1.6, 1],
    lineHeight: [0.95, 2, 1.4],
    letterSpacing: [0, 14, 0],
    maskStrength: [0, 1, 0.62],
    padding: [0.5, 3, 1]
  };

  function renderNum(v, lo, hi, dflt) {
    if (typeof v !== 'number' && typeof v !== 'string') return dflt;
    if (typeof v === 'string' && !v.trim()) return dflt;
    v = Number(v);
    return isFinite(v) ? clamp(v, lo, hi) : dflt;
  }

  function render(canvas, o) {
    o = o || {};
    var w = renderNum(o.w, RENDER_MIN_SIDE, RENDER_MAX_SIDE, 1080);
    var h = renderNum(o.h, RENDER_MIN_SIDE, RENDER_MAX_SIDE, 1440);
    var scale = renderNum(o.scale, 0, Infinity, 1);
    if (scale <= 0) scale = 1;
    scale = Math.min(scale, RENDER_MAX_CANVAS_SIDE / w, RENDER_MAX_CANVAS_SIDE / h);
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));

    var ctx = canvas.getContext('2d');
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#08080a';
    ctx.fillRect(0, 0, w, h);

    var style = Object.assign({}, o.style || {});
    Object.keys(RENDER_STYLE_NUM).forEach(function (k) {
      var rule = RENDER_STYLE_NUM[k];
      style[k] = renderNum(style[k], rule[0], rule[1], rule[2]);
    });
    LH_SCALE = style.lineHeight / 1.4;

    /* 分块样式跟着文案走，分块位移跟着版式走 */
    MODS = (style.blocks && typeof style.blocks === 'object') ? style.blocks : {};
    POS = (style.pos && style.pos[o.layout]) || {};
    UNIT = Math.min(w, h);
    BOXES = [];
    BASES = {};

    var P = {
      w: w, h: h,
      content: o.content || {},
      style: style,
      fonts: FONT_PAIRS[style.font] || FONT_PAIRS.editorial,
      pal: buildPalette(style, o.analysis),
      analysis: o.analysis || null,
      m: metrics(w, h, style),
      img: o.img || null,
      bg: o.bg || null,
      scale: scale,
      seed: o.seed || 7
    };

    var tpl = TEMPLATES[o.layout] || TEMPLATES.center;
    tpl.draw(ctx, P);

    /* 装饰贴图层（艺术字 / 印章等），叠在文字之上、颗粒之下 */
    if (o.overlays && o.overlays.length) {
      for (var oi = 0; oi < o.overlays.length; oi++) {
        var ov = o.overlays[oi];
        if (!ov || !ov.img || !ov.img.width) continue;
        var ow = (ov.size || 0.3) * w;
        var oh = ow * ov.img.height / ov.img.width;
        ctx.save();
        ctx.translate((ov.cx || 0.5) * w, (ov.cy || 0.5) * h);
        ctx.rotate((ov.rot || 0) * Math.PI / 180);
        ctx.drawImage(ov.img, -ow / 2, -oh / 2, ow, oh);
        ctx.restore();
      }
    }

    if (style.grain) grain(ctx, w, h);

    ctx.restore();
    canvas.__blocks = BOXES;
    canvas.__bases = BASES;
    canvas.__palette = P.pal;
    /* 拖动到图片边缘会被收敛，把「实际生效的位移」回传给界面的居中提示线 */
    canvas.__bgEff = P.__bgEff || { dx: 0, dy: 0, covered: true };
    /* 本版式标题的名义倍率（layout factor）：BASES.title / (基准标题字号 × titleScale)
       界面用它把「px」换算回 titleScale；标题为空时无从得知，给 0 让界面沿用上一次的值 */
    canvas.__titleF = BASES.title
      ? BASES.title / (Math.min(w, h * 1.35) * 0.105 * (Number(style.titleScale) || 1))
      : 0;
    return canvas;
  }

  /* 示例底图：程序生成的抽象渐变图，方便没图时先看效果 */
  function makeSample(seed, w, h, mood) {
    w = w || 900; h = h || 1100;
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var ctx = c.getContext('2d');
    procedural(ctx, 0, 0, w, h, seed || 7, mood);
    // 光斑
    var rnd = rng((seed || 7) * 3 + 11);
    for (var i = 0; i < 5; i++) {
      var x = rnd() * w, y = rnd() * h * 0.9, r = (0.1 + rnd() * 0.3) * w;
      var g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(255,255,255,' + (0.04 + rnd() * 0.09).toFixed(2) + ')');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    grain(ctx, w, h);
    return c.toDataURL('image/jpeg', 0.9);
  }

  global.PosterLab = {
    RATIOS: RATIOS,
    FONT_PAIRS: FONT_PAIRS,
    FAMILIES: FAMILIES,
    ROLES: ROLES,
    TEMPLATES: TEMPLATES,
    ORDER: ORDER,
    render: render,
    buildPalette: buildPalette,
    analyze: analyze,
    makeSample: makeSample
  };

})(window);
