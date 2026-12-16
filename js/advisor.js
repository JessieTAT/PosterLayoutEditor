/* 排版建议（形态 A：本地规则，零依赖，纯函数）
   输入图像特征与文案特征，输出三套可应用的样式建议。
   不碰 DOM，不读写 S，取值只用 ORDER / FONT_PAIRS / mask 的现有枚举。 */
(function (global) {
  var PL = global.PosterLab;
  if (!PL) return;

  var LAYOUTS = PL.ORDER.slice();
  var FONTS = ['editorial', 'modern', 'classic', 'impact'];
  var FEST_WORD = /春节|新春|新年|中秋|圣诞|元宵|端午|国庆|元旦|贺岁|团圆|佳节|节日|快乐|福/;

  /* 文案特征。字数去掉空白；节日词在四个文案字段里搜。 */
  function extractCopy(content) {
    content = content || {};
    var title = (content.title || '').replace(/\s/g, '');
    var body = (content.body || '').replace(/\s/g, '');
    var sub = (content.sub || '').replace(/\s/g, '');
    var kicker = (content.kicker || '').replace(/\s/g, '');
    var all = (content.title || '') + (content.sub || '') + (content.kicker || '') + (content.body || '');
    return {
      titleLen: title.length,
      bodyLen: body.length,
      hasSub: sub.length > 0,
      hasKicker: kicker.length > 0,
      hasFestival: FEST_WORD.test(all),
      hasLatin: /[A-Za-z]/.test(title),
      fields: { kicker: kicker.length, title: title.length, sub: sub.length, body: body.length, footer: (content.footer || '').length }
    };
  }

  /* 版式打分。每个版式只在它擅长的条件下加分，条件冲突时扣分。
     f 是从图像和文案算出的布尔画像，集中在一处传给所有规则。 */
  function scoreLayout(id, f) {
    var s = 0;
    switch (id) {
      case 'center':
        s += 2;
        if (f.shortTitle) s += 1;
        if (f.clean) s += 2;
        if (f.busy) s -= 1;
        break;
      case 'band':
        s += 1;
        if (f.darkBottom) s += 3;
        if (f.hasKicker) s += 1;
        if (f.lightBottom) s -= 2;
        break;
      case 'panel':
        s += 1;
        if (f.longBody) s += 3;
        if (f.busy) s += 1;
        break;
      case 'magazine':
        s += 1;
        if (f.longBody) s += 3;
        if (f.hasSub) s += 1;
        break;
      case 'bigtype':
        if (f.shortTitle) s += 3;
        if (f.noBody) s += 2;
        if (f.clean) s += 1;
        if (f.longBody) s -= 4;
        break;
      case 'minimal':
        if (f.clean) s += 3;
        if (f.shortTitle) s += 1;
        if (f.noBody) s += 1;
        if (f.busy) s -= 2;
        break;
      case 'festv':
        if (f.festival) s += 6;
        if (f.portrait) s += 2;
        if (!f.portrait) s -= 4;
        break;
      case 'festg':
        if (f.festival) s += 6;
        if (f.landscape) s += 2;
        if (!f.landscape) s -= 4;
        break;
    }
    return s;
  }

  function fontPref(copy, id) {
    if (id === 'festv' || id === 'festg') return ['impact', 'modern', 'classic'];
    if (copy.bodyLen > 40) return ['editorial', 'classic', 'modern'];
    if (copy.titleLen <= 6) return ['modern', 'impact', 'editorial'];
    return ['editorial', 'modern', 'classic'];
  }

  function maskPref(img, tone, id) {
    if (img.detail > 0.06) return ['full', 'duotone', 'bottom'];
    if (id === 'minimal' || id === 'bigtype') return ['none', 'bottom', 'full'];
    if (tone === 'dark') return ['bottom', 'full', 'duotone'];
    return ['bottom', 'full', 'duotone'];
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* 明暗中线：亮底用深字，暗底用亮字。换图自动配色与智能建议共用这一条规则，
     避免同一张图在两条路径下得出相反的 tone。 */
  function toneForLum(lum) {
    return (typeof lum === 'number' ? lum : 0.5) >= 0.5 ? 'dark' : 'light';
  }

  function buildSuggestion(id, ctx, variant, idx) {
    var tone = ctx.tone;
    var f = ctx.f, copy = ctx.copy, img = ctx.img;
    var reasons = [];
    var fonts = fontPref(copy, id);
    var masks = maskPref(img, tone, id);
    var font = fonts[(variant + idx) % fonts.length];
    var mask = masks[(variant + idx) % masks.length];

    var titleScale = 1;
    if (copy.titleLen <= 6) titleScale = 1.3;
    else if (copy.titleLen > 14) titleScale = 0.92;
    titleScale = clamp(titleScale + ((variant + idx) % 2) * 0.06, 0.8, 1.45);

    var padding = 1;
    if (copy.bodyLen > 60) padding = 0.86;
    else if (copy.bodyLen === 0) padding = 1.16;

    var ls = copy.hasLatin ? 2 : 0;
    /* 决策性理由优先，通用理由兜底，这样卡片前两条最能解释"为什么是这套"；
       没有底图时不编造底图明暗 / 纹理相关理由。 */
    if (copy.hasFestival && (id === 'festv' || id === 'festg')) reasons.push({ field: 'layout', text: '文案有节日气氛，用节日版式' });
    if (ctx.hasImage && img.detail > 0.06) reasons.push({ field: 'mask', text: '底图纹理多，加强遮罩保证可读' });
    if (ctx.hasImage) {
      if (tone === 'dark') reasons.push({ field: 'tone', text: '底图偏亮，已用深色文字' });
      else reasons.push({ field: 'tone', text: '底图偏暗，已用亮色文字' });
    }
    if (copy.bodyLen > 60) reasons.push({ field: 'padding', text: '正文较多，收紧留白多放字' });
    if (copy.titleLen > 0 && copy.titleLen <= 6) reasons.push({ field: 'titleScale', text: '标题短，放大更醒目' });

    return {
      id: 'adv-' + variant + '-' + idx,
      layout: id,
      score: 0,
      reasons: reasons.slice(0, 2),
      patch: {
        layout: id,
        font: font,
        mask: mask,
        maskStrength: img.detail > 0.06 ? 0.78 : (tone === 'dark' ? 0.66 : 0.62),
        tone: tone,
        titleScale: +titleScale.toFixed(2),
        padding: padding,
        letterSpacing: ls,
        accent: img.accent || ''
      }
    };
  }

  /* 主入口。variant 用于「换一批」：保持第一名不变，替换后两名并轮换字体与遮罩。 */
  function advise(image, copyInput, size, variant) {
    var img = image || {};
    img.lum = typeof img.lum === 'number' ? img.lum : 0.5;
    img.detail = typeof img.detail === 'number' ? img.detail : 0;
    var copy = extractCopy(typeof copyInput === 'object' ? copyInput : undefined);
    size = size || { w: 1080, h: 1440 };
    variant = Math.max(0, variant | 0);

    var portrait = size.h > size.w * 1.15;
    var landscape = size.w > size.h * 1.15;
    var grid = img.grid || [[0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]];
    var top = (grid[0][0] + grid[0][1] + grid[0][2]) / 3;
    var bottom = (grid[2][0] + grid[2][1] + grid[2][2]) / 3;

    var f = {
      portrait: portrait,
      landscape: landscape,
      shortTitle: copy.titleLen > 0 && copy.titleLen <= 6,
      longBody: copy.bodyLen > 40,
      noBody: copy.bodyLen === 0,
      hasSub: copy.hasSub,
      hasKicker: copy.hasKicker,
      festival: copy.hasFestival,
      clean: img.detail <= 0.06,
      busy: img.detail > 0.06,
      darkBottom: bottom < top - 0.08,
      lightBottom: bottom > top + 0.08
    };

    var ranked = LAYOUTS.map(function (id) { return { id: id, score: scoreLayout(id, f) }; })
      .sort(function (a, b) { return b.score - a.score || LAYOUTS.indexOf(a.id) - LAYOUTS.indexOf(b.id); });
    var pool = ranked.slice(0, 6).map(function (r) { return r.id; });

    var order = variant % 3 === 0 ? [0, 1, 2]
      : variant % 3 === 1 ? [0, 1, 3]
        : [0, 2, 4];
    var picks = order.map(function (i) { return pool[i]; });

    var tone = toneForLum(img.lum);
    var ctx = { f: f, copy: copy, img: img, tone: tone, hasImage: !!(image && !image.noImage) };
    var out = picks.map(function (id, idx) { return buildSuggestion(id, ctx, variant, idx); });
    out.forEach(function (s) { s.score = (ranked.filter(function (r) { return r.id === s.layout; })[0] || {}).score || 0; });
    return out;
  }

  PL.extractCopy = extractCopy;
  PL.advise = advise;
  PL.toneForLum = toneForLum;
})(window);
