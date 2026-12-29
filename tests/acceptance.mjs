#!/usr/bin/env node
/* =====================================================================
 * PosterLab · 整体验收驱动（桌面 1440×900，DPR=1，必要时 DPR=2 抽查）
 *
 * 与 tests/run-tests.mjs 的区别：这里不做单元级断言集，而是用真实
 * index.html 走完整交互链路，全部按钮用 CDP Input 真实点击 / 键盘，
 * 并落盘截图与导出物做校验。产品代码只读，不改 js/、css/、index.html。
 *
 * 用法：node tests/acceptance.mjs
 * 产出：acceptance/*.png、acceptance/results.json
 * ===================================================================== */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const OUT = path.join(ROOT, 'acceptance');
const SHOT_DIR = OUT;
const DL = fs.mkdtempSync(path.join(os.tmpdir(), 'posterlab-accept-dl-'));
const VIEW = { width: 1440, height: 900 };
const KEY = 'posterlab.state.v1';
const UI_KEY = 'posterlab.ui.v1';
const ORDER = ['center', 'band', 'panel', 'magazine', 'bigtype', 'minimal', 'festv', 'festg', 'paper', 'warmtype'];

fs.mkdirSync(OUT, { recursive: true });

/* ---------------- Chrome 定位（与回归一致） ---------------- */
function findChrome() {
  const cands = [process.env.CHROME_BIN];
  if (process.platform === 'win32') {
    cands.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    );
  } else if (process.platform === 'darwin') {
    cands.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  } else {
    cands.push(
      '/opt/google/chrome/chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser'
    );
  }
  for (const c of cands.filter(Boolean)) {
    try { if (path.isAbsolute(c) ? fs.existsSync(c) : true) return c; } catch (e) {}
  }
  return null;
}

/* ---------------- 极简 CDP ---------------- */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message + ' (' + msg.error.code + ')'));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  on(fn) { this.listeners.push(fn); }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function waitFile(file, timeoutMs, getErr) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try { if (fs.existsSync(file)) return resolve(fs.readFileSync(file, 'utf8')); } catch (e) {}
      if (Date.now() - t0 > timeoutMs) {
        return reject(new Error('等待 DevTools 端口超时\n' + (getErr ? getErr() : '')));
      }
      setTimeout(tick, 60);
    };
    tick();
  });
}

async function launch(bin) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'posterlab-accept-'));
  const child = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-dev-shm-usage', '--disable-extensions', '--mute-audio', '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--window-size=' + VIEW.width + ',' + VIEW.height,
    '--user-data-dir=' + profile,
    '--remote-debugging-port=0',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { err += d.toString(); });
  const txt = await waitFile(path.join(profile, 'DevToolsActivePort'), 20000, () => err);
  const [port, wsPath] = txt.trim().split('\n');
  return { child, profile, port, wsPath };
}

/* ---------------- PNG 生成（装饰上传用的真实文件） ---------------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function makePng(w, h, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const off = y * (w * 3 + 1);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      const p = off + 1 + x * 3;
      raw[p] = rgb[0]; raw[p + 1] = rgb[1]; raw[p + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

/* ---------------- 结果与截图 ---------------- */
const checks = [];
const shots = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + detail : ''));
}

/* ---------------- 基础状态模板（与页面 DEFAULTS 对齐） ---------------- */
function baseState(over, styleOver) {
  const s = Object.assign({
    ratio: '3:4',
    size: { w: 1080, h: 1440 },
    lockRatio: true,
    layout: 'center',
    content: {
      kicker: '独立设计展 · 中国上海',
      title: '留白\n即是语言',
      sub: '2026 当代器物与空间展',
      body: 'Light, material and silence. 以克制的比例与材质对话，邀请观者重新审视日常之物。',
      footer: 'EXHIBITION / 2026.04 — 06'
    },
    style: Object.assign({
      font: 'editorial', titleScale: 1, lineHeight: 1.4, letterSpacing: 0,
      mask: 'none', maskStrength: 0.62, grain: true, tone: 'dark', accent: '',
      padding: 1, decorOff: false, sealOff: false, blocks: {}, pos: {}, customPresets: []
    }, styleOver || {}),
    imgData: '',
    overlays: [],
    bg: { scale: 1, dx: 0, dy: 0 }
  }, over || {});
  return s;
}

/* ===================================================================== */
async function main() {
  const bin = findChrome();
  if (!bin) { console.error('未找到 Chrome'); process.exit(2); }
  if (typeof WebSocket !== 'function') { console.error('需要 Node ≥ 22'); process.exit(2); }

  const t0 = Date.now();
  const chrome = await launch(bin);
  const ws = new WebSocket(`ws://127.0.0.1:${chrome.port}${chrome.wsPath}`);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP 连接失败')), { once: true });
  });
  const cdp = new Cdp(ws);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  let dialogMode = 'accept';
  cdp.on((msg) => {
    if (msg.sessionId && msg.sessionId !== sessionId) return;
    if (msg.method === 'Page.javascriptDialogOpening') {
      cdp.send('Page.handleJavaScriptDialog',
        { accept: dialogMode !== 'dismiss' }, sessionId).catch(() => {});
    }
  });

  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('DOM.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  await cdp.send('Browser.setDownloadBehavior',
    { behavior: 'allow', downloadPath: DL, eventsEnabled: true }).catch(() => {});

  const ev = async (expression, timeout = 30000) => {
    const r = await cdp.send('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) {
      throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
        r.exceptionDetails.text);
    }
    return r.result.value;
  };

  const poll = async (fn, timeout = 15000, step = 100) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { if (await fn()) return true; } catch (e) {}
      await sleep(step);
    }
    return false;
  };

  const setSeed = async (state) => {
    await sleep(520);   // 让上一步的延迟保存落完，避免 pagehide 写回覆盖种子
    await ev(`(function(){var k=${JSON.stringify(KEY)};
      ${state === null ? 'localStorage.removeItem(k);' : `localStorage.setItem(k, ${JSON.stringify(JSON.stringify(state))});`}
      localStorage.removeItem(${JSON.stringify(UI_KEY)}); return 'ok';})()`);
  };

  const waitReady = () => poll(async () => await ev(
    `document.readyState==='complete' &&
     document.querySelectorAll('#tplGrid .tpl').length===10 &&
     document.querySelector('#poster').width>0`), 20000);

  const reload = async () => {
    await cdp.send('Page.reload', { ignoreCache: false }, sessionId);
    const ok = await waitReady();
    if (!ok) throw new Error('页面重载后未就绪');
    await sleep(150);
  };

  const rectOf = (sel) => ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)});
    if(!e) return null; var r=e.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height,
            l:r.left,t:r.top,vis:r.width>0&&r.height>0};})()`);

  const mouse = async (type, x, y, opts = {}) => {
    const base = { type, x, y, button: 'left', clickCount: type === 'mousePressed' ? 1 : 0 };
    if (type !== 'mouseReleased') base.buttons = 1;
    await cdp.send('Input.dispatchMouseEvent', Object.assign(base, opts), sessionId);
  };

  const click = async (sel, modifiers = 0, wait = 90) => {
    await ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)});
      if(e) e.scrollIntoView({block:'center',inline:'center'}); return 'ok';})()`);
    await sleep(60);
    const r = await rectOf(sel);
    if (!r) throw new Error('找不到可点击元素：' + sel);
    if (!r.vis) throw new Error('元素不可见：' + sel);
    await mouse('mousePressed', r.x, r.y, { modifiers });
    await mouse('mouseReleased', r.x, r.y, { modifiers });
    await sleep(wait);
    return r;
  };

  const clickAt = async (x, y, modifiers = 0) => {
    await mouse('mousePressed', x, y, { modifiers });
    await mouse('mouseReleased', x, y, { modifiers });
    await sleep(100);
  };

  const key = async (keyName, code, vk, modifiers = 0) => {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk, modifiers
    }, sessionId);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, modifiers
    }, sessionId);
    await sleep(80);
  };
  const keyDown = (keyName, code, vk) => cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk
  }, sessionId);
  const keyUp = (keyName, code, vk) => cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk
  }, sessionId);
  const ctrlZ = () => key('z', 'KeyZ', 90, 2);
  const ctrlY = () => key('y', 'KeyY', 89, 2);

  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const buf = Buffer.from(r.data, 'base64');
    fs.writeFileSync(path.join(SHOT_DIR, name), buf);
    const size = pngSize(buf);
    shots.push({ file: name, bytes: buf.length, w: size ? size.w : null, h: size ? size.h : null });
    console.log('  📷 ' + name + ' (' + (size ? size.w + '×' + size.h : '?') + ')');
  };

  const state = () => ev(`(function(){try{return JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}));}catch(e){return null;}})()`);
  const clearDl = () => {
    try {
      for (const f of fs.readdirSync(DL)) { try { fs.unlinkSync(path.join(DL, f)); } catch (e) {} }
    } catch (e) {}
  };
  const waitDl = async (ext, timeout = 20000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      let list = [];
      try { list = fs.readdirSync(DL); } catch (e) {}
      const hit = list.find((f) => f.toLowerCase().endsWith(ext) && !f.endsWith('.crdownload'));
      if (hit) return path.join(DL, hit);
      await sleep(150);
    }
    return null;
  };
  const setFile = async (sel, file) => {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 }, sessionId);
    const { nodeId } = await cdp.send('DOM.querySelector',
      { nodeId: root.nodeId, selector: sel }, sessionId);
    if (!nodeId) throw new Error('找不到 ' + sel);
    await cdp.send('DOM.setFileInputFiles', { files: [file], nodeId }, sessionId);
  };

  const canvasPt = (x, y) => ev(`(function(){
    var c=document.querySelector('#poster'); var r=c.getBoundingClientRect();
    var st=null; try{st=JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}));}catch(e){}
    var W=(st&&st.size)?st.size.w:c.width;
    var k=r.width/W;
    return {x:r.left+${x}*k, y:r.top+${y}*k};})()`);

  const drag = async (x1, y1, x2, y2, steps = 6) => {
    await mouse('mousePressed', x1, y1);
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
      await sleep(16);
    }
    await mouse('mouseReleased', x2, y2);
    await sleep(150);
  };

  /* ================= 1. 首次进入 ================= */
  console.log('\n[1] 首次进入');
  await cdp.send('Page.navigate', { url: PAGE_URL }, sessionId);
  if (!(await waitReady())) throw new Error('首屏未就绪');
  const sampleOk = await poll(async () => await ev(
    `!document.querySelector('#dropFilled').hidden &&
     document.querySelector('#thumb').complete`), 15000);
  const titleOk = await ev(
    `document.querySelector('#f-title').value === '留白\\n即是语言'`);
  check('首次进入加载示例底图与文案', sampleOk && titleOk,
    (await ev(`document.querySelector('#imgMeta').textContent`)) +
    (titleOk ? ' / 默认文案正确' : ' / 默认文案不符'));
  check('首次进入显示示例内容提示条与标记', await ev(
    `!document.querySelector('#demoBar').hidden && !document.querySelector('#demoTag').hidden`));
  const st0 = await state();
  check('示例底图已写入本地存档', !!st0 && /^data:image\//.test(st0.imgData || ''),
    st0 ? 'imgData ' + Math.round((st0.imgData || '').length / 1024) + 'KB' : 'none');
  await shot('01-first-visit.png');

  /* ================= 2. 改文案 ================= */
  console.log('\n[2] 改文案');
  await click('#f-title');
  await key('a', 'KeyA', 65, 2);
  await cdp.send('Input.insertText', { text: '2026 冬季验收样张' }, sessionId);
  await sleep(550);
  let titleNow = (await state()).content.title;
  if (titleNow !== '2026 冬季验收样张') {
    /* 某些 headless 键盘映射下 Ctrl+A 不生效，退回选区后插入 */
    await ev(`(function(){var t=document.querySelector('#f-title'); t.focus(); t.select(); return 'ok';})()`);
    await cdp.send('Input.insertText', { text: '2026 冬季验收样张' }, sessionId);
    await sleep(550);
    titleNow = (await state()).content.title;
  }
  check('真实键盘改写标题并落盘', titleNow === '2026 冬季验收样张', titleNow);

  /* ================= 3. 换版式 ================= */
  console.log('\n[3] 换版式');
  await click('#tplGrid .tpl[data-id="band"]');
  await sleep(300);
  check('点击版式卡切换版式', (await state()).layout === 'band', (await state()).layout);
  check('换版式后可撤销', (await ev(`!document.querySelector('#btnUndo').disabled`)));

  /* ================= 4. 智能建议 ================= */
  console.log('\n[4] 智能建议');
  await click('#btnAdvice');
  await sleep(250);
  check('打开智能建议面板', !(await ev(`document.querySelector('#advPanel').hidden`)));
  await shot('02-advice.png');
  await click('#advCards .advCard');
  await sleep(150);
  const cardLayout = await ev(`(function(){
    var c=document.querySelector('#advCards .advCard.sel');
    if(!c) return {id:null,sel:false};
    var n=c.querySelector('.advName').textContent.replace(/^\\s*\\d+\\.\\s*/,'').trim();
    var T=window.PosterLab.TEMPLATES, ids=Object.keys(T), id=null;
    ids.forEach(function(k){ if(T[k].name===n) id=k; });
    return {id:id,sel:true};})()`);
  check('单击建议卡片只高亮', cardLayout.sel && (await state()).layout === 'band',
    'card=' + cardLayout.id + ' layout=' + (await state()).layout);
  await click('#advCards .advCard.sel .advApply');
  await sleep(400);
  check('点「应用这套」生效并关闭面板',
    (await state()).layout === cardLayout.id &&
    (await ev(`document.querySelector('#advPanel').hidden`)),
    (await state()).layout + ' / 期望 ' + cardLayout.id);
  await click('#btnAdvice');
  await sleep(200);
  await key('Escape', 'Escape', 27);
  await sleep(150);
  check('Esc 关闭智能建议', await ev(`document.querySelector('#advPanel').hidden`));
  await click('#btnAdvice');
  await sleep(200);
  await clickAt(1180, 140);
  await sleep(150);
  check('点面板外关闭智能建议', await ev(`document.querySelector('#advPanel').hidden`));

  /* ================= 5. 一键换版 ================= */
  console.log('\n[5] 随机换一套');
  const beforeShuffle = (await state()).layout;
  await click('#btnShuffle');
  await sleep(250);
  const afterShuffle = (await state()).layout;
  check('随机换一套改变了版式', afterShuffle !== beforeShuffle,
    beforeShuffle + ' → ' + afterShuffle);
  check('随机换一套 toast 含版式名与撤销提示',
    /已换到「.+」/.test(await ev(`document.querySelector('#toast').textContent`)) &&
    /可按 Ctrl\+Z 撤销/.test(await ev(`document.querySelector('#toast').textContent`)));

  /* ================= 6. 选中 / 多选 / 对齐 / 拖动 / 方向键 ================= */
  console.log('\n[6] 选中 / 多选 / 对齐 / 拖动 / 方向键');
  await click('#blockChips button[data-role="title"]');
  await sleep(200);
  const chip = await rectOf('#blockChips button[data-role="sub"]');
  await clickAt(chip.x, chip.y, 8);
  await sleep(200);
  check('Shift 多选显示提示与禁用字号',
    !(await ev(`document.querySelector('#multiNote').hidden`)) &&
    (await ev(`document.querySelector('#s-bsize').disabled`)));
  await click('#alignRow button[data-al="right"]');
  await sleep(300);
  const alignRes = await ev(`(function(){var st=JSON.parse(localStorage.getItem(${JSON.stringify(KEY)}));
    var pos=st.style.pos||{}, lay=pos[Object.keys(pos)[0]]||{}, vals=[];
    Object.keys(lay).forEach(function(r){vals.push(lay[r].dx||0);vals.push(lay[r].dy||0);});
    return {pos:pos, moved:vals.some(function(v){return Math.abs(v)>0.0001;})};})()`);
  check('多选后执行右对齐写入位移', alignRes.moved, JSON.stringify(alignRes.pos));
  await shot('03-multi-align.png');

  await click('#blockChips button[data-role="title"]');
  await sleep(200);
  const pos0 = await ev(`document.querySelector('#posVal').textContent`);
  await key('ArrowRight', 'ArrowRight', 39);
  await sleep(500);
  const pos1 = await ev(`document.querySelector('#posVal').textContent`);
  const xOf = (s) => { const m = /X ([+-]?\d+) px/.exec(s); return m ? parseInt(m[1], 10) : NaN; };
  check('方向键微调 1px', isFinite(xOf(pos0)) && xOf(pos1) - xOf(pos0) === 1,
    pos0 + ' → ' + pos1);

  const block = await ev(`(function(){var b=(document.querySelector('#poster').__blocks||[])
    .filter(function(x){return x.role==='title';})[0];
    return b?{x:b.x+b.w/2,y:b.y+b.h/2}:null;})()`);
  const p1 = await canvasPt(block.x, block.y);
  await drag(p1.x, p1.y, p1.x + 45, p1.y + 30);
  const pos2 = await ev(`document.querySelector('#posVal').textContent`);
  check('画布上拖动文字块', pos2 !== pos1, pos1 + ' → ' + pos2);

  /* ================= 7. 装饰上传 / 拖动 / 旋转 / 删除 ================= */
  console.log('\n[7] 装饰');
  const decoFile = path.join(OUT, 'tmp-deco.png');
  fs.writeFileSync(decoFile, makePng(240, 180, [230, 120, 60]));
  await setFile('#ovInput', decoFile);
  const ovUp = await poll(async () => (await state()).overlays.length === 1, 8000);
  check('上传装饰图片', ovUp, 'overlays=' + (await state()).overlays.length);
  await sleep(400);
  await shot('04-decor.png');

  const ov0 = (await state()).overlays[0];
  const oc = await canvasPt(ov0.cx * 1080, ov0.cy * 1440);
  await clickAt(oc.x, oc.y);
  await sleep(250);
  let ovSel = await ev(`document.querySelectorAll('#ovl .ovSel').length`);
  if (!ovSel) {
    await clickAt(oc.x, oc.y);
    await sleep(250);
    ovSel = await ev(`document.querySelectorAll('#ovl .ovSel').length`);
  }
  check('点击画布选中装饰', ovSel > 0, 'ovSel=' + ovSel);
  const rotHandle = await rectOf('.ovDot.rotate');
  if (rotHandle) {
    await drag(rotHandle.x, rotHandle.y, rotHandle.x + 90, rotHandle.y + 10);
    const rot = (await state()).overlays[0].rot;
    check('拖动旋转手柄改变装饰角度', Math.abs(rot) > 1, 'rot=' + rot.toFixed(1));
    await drag(oc.x, oc.y, oc.x + 70, oc.y + 50);
    const ov1 = (await state()).overlays[0];
    check('拖动装饰改变位置', ov1.cx !== ov0.cx || ov1.cy !== ov0.cy,
      ov0.cx.toFixed(3) + ',' + ov0.cy.toFixed(3) + ' → ' +
      ov1.cx.toFixed(3) + ',' + ov1.cy.toFixed(3));
    const nc = await canvasPt(ov1.cx * 1080, ov1.cy * 1440);
    await mouse('mousePressed', nc.x, nc.y, { clickCount: 1 });
    await mouse('mouseReleased', nc.x, nc.y, { clickCount: 1 });
    await mouse('mousePressed', nc.x, nc.y, { clickCount: 2 });
    await mouse('mouseReleased', nc.x, nc.y, { clickCount: 2 });
    await sleep(400);
    check('双击装饰旋转归零',
      (await state()).overlays[0].rot === 0 &&
      /装饰旋转已归零/.test(await ev(`document.querySelector('#toast').textContent`)));
  } else {
    check('装饰选中后出现旋转手柄', false, '未找到 .ovDot.rotate');
    check('拖动装饰改变位置', false, '跳过');
    check('双击装饰旋转归零', false, '跳过');
  }
  await click('#ovList .ovDel');
  await sleep(300);
  check('删除装饰', (await state()).overlays.length === 0,
    'overlays=' + (await state()).overlays.length);

  /* ================= 8. 底图取景 ================= */
  console.log('\n[8] 底图取景');
  await click('#btnBgMove');
  await sleep(200);
  const bg0 = (await state()).bg;
  const cc = await canvasPt(540, 720);
  await drag(cc.x, cc.y, cc.x + 60, cc.y + 45);
  const bg1 = (await state()).bg;
  check('取景模式下拖动画布平移底图',
    bg1.dx !== bg0.dx || bg1.dy !== bg0.dy,
    bg0.dx + ',' + bg0.dy + ' → ' + bg1.dx + ',' + bg1.dy);
  await key('Escape', 'Escape', 27);
  await sleep(200);
  check('Esc 退出取景', (await ev(`document.querySelector('#btnBgMove').getAttribute('aria-pressed')`)) === 'false');

  /* ================= 9. 缩放 / 平移 ================= */
  console.log('\n[9] 缩放 / 平移');
  await click('#zIn');
  await click('#zIn');
  await sleep(250);
  const zoomTxt = await ev(`document.querySelector('#zPct').textContent`);
  check('放大后缩放比例变化', zoomTxt !== '100%', zoomTxt);
  const sc = await rectOf('#stageScroll');
  await ev(`(function(){var a=document.activeElement; if(a&&a.blur) a.blur(); return 'ok';})()`);
  await keyDown(' ', 'Space', 32);
  await sleep(120);
  const panReady = await ev(`document.querySelector('#stageScroll').classList.contains('panReady')`);
  const atPt = await ev(`(function(){var e=document.elementFromPoint(${sc.x},${sc.y});
    return e?e.tagName+(e.id?'#'+e.id:'')+'.'+String(e.className):null;})()`);
  const cs0 = await ev(`(function(){var s=document.querySelector('#stageScroll');
    return {x:s.scrollLeft,y:s.scrollTop};})()`);
  await mouse('mousePressed', sc.x, sc.y, { buttons: 1 });
  await sleep(100);
  const panning = await ev(`document.querySelector('#stageScroll').classList.contains('panning')`);
  for (let i = 1; i <= 6; i++) {
    await mouse('mouseMoved', sc.x - 70 * i / 6, sc.y - 60 * i / 6, { buttons: 1 });
    await sleep(16);
  }
  await mouse('mouseReleased', sc.x - 70, sc.y - 60, { buttons: 0 });
  await keyUp(' ', 'Space', 32);
  await sleep(200);
  const cs1 = await ev(`(function(){var s=document.querySelector('#stageScroll');
    return {x:s.scrollLeft,y:s.scrollTop};})()`);
  check('空格 + 左键在画布上开始平移', panning,
    '按下点=' + atPt + '，panReady=' + panReady);
  check('空格 + 左键在画布上拖动产生平移', cs1.x > cs0.x || cs1.y > cs0.y,
    cs0.x + ',' + cs0.y + ' → ' + cs1.x + ',' + cs1.y);

  /* 舞台留白处（非画布）验证空格平移本身可用 */
  const pad = await ev(`(function(){
    var s=document.querySelector('#stageScroll'), r=s.getBoundingClientRect();
    var pts=[[r.left+10,r.top+10],[r.right-10,r.top+10],[r.left+10,r.bottom-10],[r.right-10,r.bottom-10]];
    for(var i=0;i<pts.length;i++){
      var e=document.elementFromPoint(pts[i][0],pts[i][1]);
      if(e && e.tagName!=='CANVAS') return {x:pts[i][0],y:pts[i][1],tag:e.tagName+'.'+e.className};
    }
    return null;})()`);
  if (pad) {
    await ev(`(function(){var a=document.activeElement; if(a&&a.blur) a.blur(); return 'ok';})()`);
    await keyDown(' ', 'Space', 32);
    await sleep(100);
    const p0 = await ev(`(function(){var s=document.querySelector('#stageScroll');
      return {x:s.scrollLeft,y:s.scrollTop};})()`);
    await mouse('mousePressed', pad.x, pad.y, { buttons: 1 });
    for (let i = 1; i <= 6; i++) {
      await mouse('mouseMoved', pad.x - 60 * i / 6, pad.y - 50 * i / 6, { buttons: 1 });
      await sleep(16);
    }
    await mouse('mouseReleased', pad.x - 60, pad.y - 50, { buttons: 0 });
    await keyUp(' ', 'Space', 32);
    await sleep(200);
    const p1 = await ev(`(function(){var s=document.querySelector('#stageScroll');
      return {x:s.scrollLeft,y:s.scrollTop};})()`);
    check('空格 + 拖动画布留白处可平移', p1.x > p0.x || p1.y > p0.y,
      '起点 ' + pad.tag + '：' + p0.x + ',' + p0.y + ' → ' + p1.x + ',' + p1.y);
  } else {
    check('空格 + 拖动画布留白处可平移', false, '舞台没有非画布的落点');
  }

  /* 中键平移 */
  await ev(`(function(){var s=document.querySelector('#stageScroll'); s.scrollLeft=40; s.scrollTop=40; return 'ok';})()`);
  await sleep(120);
  const m0 = await ev(`(function(){var s=document.querySelector('#stageScroll');
    return {x:s.scrollLeft,y:s.scrollTop};})()`);
  await mouse('mousePressed', sc.x, sc.y, { button: 'middle', buttons: 4 });
  await mouse('mouseMoved', sc.x + 70, sc.y + 60, { button: 'middle', buttons: 4 });
  await mouse('mouseReleased', sc.x + 70, sc.y + 60, { button: 'middle', buttons: 0 });
  await sleep(200);
  const m1 = await ev(`(function(){var s=document.querySelector('#stageScroll');
    return {x:s.scrollLeft,y:s.scrollTop};})()`);
  check('中键拖动平移画布', m1.x < m0.x || m1.y < m0.y,
    m0.x + ',' + m0.y + ' → ' + m1.x + ',' + m1.y);
  await click('#zFit');
  await sleep(250);

  /* ================= 10. 导出 PNG ================= */
  console.log('\n[10] 导出 PNG');
  clearDl();
  await click('#btnExport', 0, 30);
  const expState = await ev(`(function(){var b=document.querySelector('#btnExport');
    return {dis:b.disabled, txt:document.querySelector('#btnExportTxt').textContent};})()`);
  check('导出中按钮禁用且文案变为导出中…', expState.dis && expState.txt === '导出中…',
    JSON.stringify(expState));
  const pngPath = await waitDl('.png', 30000);
  const pngBuf = pngPath ? fs.readFileSync(pngPath) : null;
  const pngDim = pngBuf ? pngSize(pngBuf) : null;
  check('导出落盘 PNG', !!pngBuf, pngPath ? path.basename(pngPath) : '无文件');
  check('导出 PNG 尺寸为 2× 画布（2160×2880）',
    pngDim && pngDim.w === 2160 && pngDim.h === 2880, pngDim ? pngDim.w + '×' + pngDim.h : '?');
  check('导出文件名规范',
    !!pngPath && /-3x4-\d+\.png$/.test(path.basename(pngPath)),
    pngPath ? path.basename(pngPath) : '?');
  check('导出文件大小合理（> 10KB）', !!pngBuf && pngBuf.length > 10240,
    pngBuf ? Math.round(pngBuf.length / 1024) + 'KB' : '?');
  await poll(async () => /已导出/.test(await ev(`document.querySelector('#toast').textContent`)), 10000);
  check('导出成功提示含实际像素', /已导出 2160×2880 PNG/.test(
    await ev(`document.querySelector('#toast').textContent`)),
    await ev(`document.querySelector('#toast').textContent`));
  await shot('07-export.png');

  /* ================= 11. JSON 备份 / 恢复 ================= */
  console.log('\n[11] JSON 备份 / 恢复');
  await click('#btnProject');
  await sleep(200);
  check('项目菜单展开', !(await ev(`document.querySelector('#projMenu').hidden`)));
  await shot('05-json-menu.png');
  clearDl();
  await click('#btnExportJson');
  const jsonPath = await waitDl('.json', 20000);
  let proj = null;
  try { proj = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch (e) {}
  check('备份 JSON 落盘且结构正确',
    proj && proj.format === 'posterlab.project' && proj.version === 1 &&
    proj.app === 'PosterLab' && proj.state && /^data:image\//.test(proj.state.imgData || ''),
    jsonPath ? path.basename(jsonPath) : '?');
  const exportedLayout = proj ? proj.state.layout : null;

  await click('#tplGrid .tpl[data-id="minimal"]');
  await sleep(350);
  dialogMode = 'accept';
  await setFile('#jsonInput', jsonPath);
  const restored = await poll(async () => (await state()).layout === exportedLayout, 12000);
  check('恢复 JSON 还原版式与画布', restored,
    (await state()).layout + ' / 期望 ' + exportedLayout);

  await click('#tplGrid .tpl[data-id="festv"]');
  await sleep(300);
  const beforeCancel = (await state()).layout;
  dialogMode = 'dismiss';
  await setFile('#jsonInput', jsonPath);
  await sleep(1400);
  check('取消恢复不改状态', (await state()).layout === beforeCancel,
    beforeCancel + ' → ' + (await state()).layout);

  const badJson = path.join(DL, 'bad-accept.json');
  fs.writeFileSync(badJson, '{这不是合法项目文件', 'utf8');
  await setFile('#jsonInput', badJson);
  await sleep(700);
  check('非法 JSON 给出导入失败提示且不改状态',
    !(await ev(`document.querySelector('#warnBar').hidden`)) &&
    /导入失败/.test(await ev(`document.querySelector('#warnTxt').textContent`)) &&
    (await state()).layout === beforeCancel,
    await ev(`document.querySelector('#warnTxt').textContent`));

  /* ================= 12. 撤销 / 重做 ================= */
  console.log('\n[12] 撤销 / 重做');
  const ua = (await state()).layout;
  await click('#tplGrid .tpl[data-id="magazine"]');
  await sleep(400);
  const ub = (await state()).layout;
  await ctrlZ();
  await sleep(500);
  const uc = (await state()).layout;
  check('有底图：Ctrl+Z 撤销版式切换', uc === ua, ua + ' → ' + ub + ' → ' + uc);
  await ctrlY();
  await sleep(500);
  check('有底图：Ctrl+Y 重做', (await state()).layout === ub,
    uc + ' → ' + (await state()).layout);

  const withImg = await state();
  withImg.imgData = '';
  await setSeed(withImg);
  await reload();
  const noImgBefore = (await state()).layout;
  await click('#tplGrid .tpl[data-id="band"]');
  await sleep(350);
  await ctrlZ();
  await sleep(500);
  check('无底图：启动后首次操作可撤销', (await state()).layout === noImgBefore,
    noImgBefore + ' → ' + (await state()).layout);

  /* ================= 13. 空状态 ================= */
  console.log('\n[13] 空状态');
  const emptyTxt = await ev(`document.querySelector('#canvasEmpty').textContent.trim()`);
  check('无底图显示空态文案', await ev(`!document.querySelector('#canvasEmpty').hidden`) &&
    emptyTxt === '还没有底图：拖入图片，或点「用示例底图试试」', emptyTxt);
  check('无底图时取景按钮禁用并提示先选底图',
    await ev(`document.querySelector('#btnBgMove').disabled`) &&
    (await ev(`document.querySelector('#btnBgMove').title`)) === '先选择底图，才能调整位置');
  check('无底图时底图工具区隐藏', await ev(`document.querySelector('#bgTool').hidden`));
  await shot('06-empty.png');

  /* ================= 14. 异常 ================= */
  console.log('\n[14] 异常');
  const titleBeforeDrop = (await state()).content.title;
  const dropped = await ev(`(function(){
    var dt=new DataTransfer();
    dt.items.add(new File(['x'],'a.txt',{type:'text/plain'}));
    document.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
    return document.querySelector('#toast').textContent;})()`);
  await sleep(200);
  check('非图片拖入提示且不改状态',
    /只支持 JPG \/ PNG \/ WebP 图片/.test(dropped) &&
    (await state()).content.title === titleBeforeDrop, dropped);

  await ev(`(function(){
    var lk=document.querySelector('#btnLock');
    if(lk.getAttribute('aria-pressed')==='true') lk.click();
    function set(id,v){var e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true}));}
    set('n-w',4097); set('n-h',1000); return 'ok';})()`);
  await sleep(500);
  clearDl();
  await click('#btnExport');
  await sleep(500);
  check('导出超限被拦截并提示',
    /超出浏览器上限/.test(await ev(`document.querySelector('#toast').textContent`)) &&
    fs.readdirSync(DL).filter((f) => f.endsWith('.png')).length === 0,
    await ev(`document.querySelector('#toast').textContent`));
  await ev(`(function(){
    function set(id,v){var e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true}));}
    set('n-w',1080); set('n-h',1440); return 'ok';})()`);
  await sleep(400);

  await ev(`(function(){
    window.__accOrigSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k,v){
      if(k===${JSON.stringify(KEY)}) throw new DOMException('quota','QuotaExceededError');
      return window.__accOrigSet.call(this,k,v);}; return 'ok';})()`);
  await click('#tplGrid .tpl[data-id="panel"]');
  await sleep(400);
  check('存储配额不足显示警告条与未保存徽标',
    !(await ev(`document.querySelector('#warnBar').hidden`)) &&
    !(await ev(`document.querySelector('#saveBadge').hidden`)) &&
    /存储空间不足/.test(await ev(`document.querySelector('#warnTxt').textContent`)));
  await ev(`(function(){Storage.prototype.setItem=window.__accOrigSet; return 'ok';})()`);
  await click('#tplGrid .tpl[data-id="center"]');
  await sleep(500);
  check('恢复写入后警告消失',
    await ev(`document.querySelector('#warnBar').hidden`) &&
    await ev(`document.querySelector('#saveBadge').hidden`));

  await ev(`localStorage.setItem(${JSON.stringify(KEY)}, '{坏掉的验收存档')`);
  await reload();
  check('损坏存档启动显示提示且不加载示例',
    !(await ev(`document.querySelector('#warnBar').hidden`)) &&
    /存档已损坏/.test(await ev(`document.querySelector('#warnTxt').textContent`)) &&
    await ev(`document.querySelector('#dropFilled').hidden`));
  const wb = await rectOf('#warnActions button:nth-child(2)');
  await clickAt(wb.x, wb.y);
  await sleep(400);
  check('清除损坏存档后键被删除', (await ev(`localStorage.getItem(${JSON.stringify(KEY)})`)) === null);

  const badImg = baseState({ imgData: 'data:image/png;base64,AAAA' });
  await setSeed(badImg);
  await reload();
  const badCleared = await poll(async () => {
    const st = await state();
    return st && st.imgData === '';
  }, 6000);
  check('坏 imgData 启动后被清空并提示', badCleared &&
    /底图数据已损坏/.test(await ev(`document.querySelector('#toast').textContent`)),
    await ev(`document.querySelector('#toast').textContent`));

  /* ================= 15. 可访问性 ================= */
  console.log('\n[15] 可访问性');
  const headRes = await ev(`(function(){
    var h=Array.prototype.slice.call(document.querySelectorAll('.secHead'))
      .filter(function(x){var n=x.querySelector('h3');return n&&n.textContent.trim()==='字号与间距';})[0];
    h.focus(); return {exp:h.getAttribute('aria-expanded'), role:h.getAttribute('role'),
      tab:h.tabIndex, name:(h.querySelector('h3')||{}).textContent};})()`);
  await key('Enter', 'Enter', 13);
  await sleep(250);
  const headAfter = await ev(`(function(){
    var h=Array.prototype.slice.call(document.querySelectorAll('.secHead'))
      .filter(function(x){var n=x.querySelector('h3');return n&&n.textContent.trim()==='字号与间距';})[0];
    var ui=null; try{ui=JSON.parse(localStorage.getItem(${JSON.stringify(UI_KEY)}));}catch(e){}
    return {exp:h.getAttribute('aria-expanded'), focus:document.activeElement===h,
      folded:!!(ui&&ui.folded&&ui.folded.indexOf('字号与间距')>=0)};})()`);
  check('分区块键盘折叠且焦点保持、状态持久化',
    headRes.role === 'button' && headRes.tab === 0 &&
    headAfter.exp !== headRes.exp && headAfter.focus &&
    headAfter.folded === (headAfter.exp === 'false'),
    'role=' + headRes.role + ' tab=' + headRes.tab + ' exp ' + headRes.exp + '→' + headAfter.exp);
  await key(' ', 'Space', 32);
  await sleep(250);

  const namesOk = await ev(`(function(){
    function name(el){var a=(el.getAttribute('aria-label')||'').trim();
      if(a) return a;
      var lb=(el.getAttribute('aria-labelledby')||'').trim();
      if(lb) return lb.split(/\\s+/).map(function(id){var n=document.getElementById(id);return n?n.textContent.trim():'';}).join(' ').trim();
      if(el.id){var l=document.querySelector('label[for="'+el.id+'"]'); if(l) return l.textContent.replace(/\\s+/g,' ').trim();}
      var lp=el.closest('label'); if(lp) return lp.textContent.replace(/\\s+/g,' ').trim();
      return (el.title||el.textContent||el.getAttribute('placeholder')||'').replace(/\\s+/g,' ').trim();}
    var sel='a[href], button, input:not([type="hidden"]):not([type="file"]), select, textarea, [tabindex]:not([tabindex="-1"])';
    var bad=[];
    Array.prototype.forEach.call(document.querySelectorAll(sel), function(el){
      if(el.disabled) return;
      var r=el.getBoundingClientRect(); if(!r.width||!r.height) return;
      if(!name(el)) bad.push(el.id||el.tagName);
    });
    return {bad:bad, undo:document.querySelector('#btnUndo').getAttribute('aria-label'),
      redo:document.querySelector('#btnRedo').getAttribute('aria-label'),
      toastRole:document.querySelector('#toast').getAttribute('role'),
      toastLive:document.querySelector('#toast').getAttribute('aria-live'),
      toastAtomic:document.querySelector('#toast').getAttribute('aria-atomic'),
      ratioOn:document.querySelectorAll('#ratioPills button[aria-pressed="true"]').length};})()`);
  check('可见可聚焦控件都有可访问名称', namesOk.bad.length === 0, (namesOk.bad || []).join(','));
  check('撤销/重做保留 aria-label', namesOk.undo === '撤销' && namesOk.redo === '重做',
    namesOk.undo + ' / ' + namesOk.redo);
  await click('#btnShuffle');
  await sleep(200);
  check('toast live region 初始为 polite',
    await ev(`document.querySelector('#toast').getAttribute('role')`) === 'status' &&
    await ev(`document.querySelector('#toast').getAttribute('aria-live')`) === 'polite' &&
    await ev(`document.querySelector('#toast').getAttribute('aria-atomic')`) === 'true',
    [await ev(`document.querySelector('#toast').getAttribute('role')`),
     await ev(`document.querySelector('#toast').getAttribute('aria-live')`),
     await ev(`document.querySelector('#toast').getAttribute('aria-atomic')`)].join(' / '));
  await ev(`(function(){var dt=new DataTransfer();
    dt.items.add(new File(['x'],'a.txt',{type:'text/plain'}));
    document.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
    return 'ok';})()`);
  await sleep(200);
  check('非图片错误提示切换为 assertive',
    await ev(`document.querySelector('#toast').getAttribute('aria-live')`) === 'assertive',
    await ev(`document.querySelector('#toast').getAttribute('aria-live')`));
  await click('#btnShuffle');
  await sleep(200);
  check('下一条普通提示恢复 polite',
    await ev(`document.querySelector('#toast').getAttribute('aria-live')`) === 'polite');
  check('比例分段 aria-pressed 与选中态一致（唯一）', namesOk.ratioOn === 1,
    'true 数量 ' + namesOk.ratioOn);

  await click('#stageScroll');
  await key('Tab', 'Tab', 9);
  await sleep(150);
  const focusInfo = await ev(`(function(){var a=document.activeElement;
    if(!a) return null; var st=getComputedStyle(a);
    return {tag:a.tagName, id:a.id, m:a.matches(':focus-visible'),
      ow:st.outlineWidth, os:st.outlineStyle};})()`);
  check('键盘 Tab 后焦点可见（focus-visible 或 outline）',
    !!focusInfo && (focusInfo.m === true || parseFloat(focusInfo.ow) > 0),
    focusInfo ? focusInfo.tag + '#' + focusInfo.id + ' m=' + focusInfo.m +
      ' outline=' + focusInfo.ow + ' ' + focusInfo.os : 'none');

  /* ================= 16. DPR=2 抽查 ================= */
  console.log('\n[16] DPR=2 抽查');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEW.width, height: VIEW.height, deviceScaleFactor: 2, mobile: false
  }, sessionId);
  await setSeed(baseState({ imgData: '' }));
  await reload();
  await sleep(400);
  await shot('08-dpr2.png');
  const dprShot = shots[shots.length - 1];
  check('DPR=2 截图按 2× 像素输出', dprShot.w === 2880 && dprShot.h === 1800,
    dprShot.w + '×' + dprShot.h);
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, sessionId);

  /* ================= 汇总 ================= */
  const dur = ((Date.now() - t0) / 1000).toFixed(1);
  const pass = checks.filter((c) => c.ok).length;
  console.log('\n' + '='.repeat(66));
  console.log('验收流程断言 ' + checks.length + ' 条 · 通过 ' + pass +
    ' · 失败 ' + (checks.length - pass) + ' · 耗时 ' + dur + 's');
  checks.filter((c) => !c.ok).forEach((c) => console.log('  ✗ ' + c.name + ' — ' + c.detail));
  console.log('截图 ' + shots.length + ' 张，输出目录 acceptance/');

  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    viewport: VIEW,
    durationSec: Number(dur),
    checks,
    shots,
    failures: checks.filter((c) => !c.ok)
  }, null, 2), 'utf8');

  try { chrome.child.kill('SIGKILL'); } catch (e) {}
  try { fs.rmSync(DL, { recursive: true, force: true }); } catch (e) {}
  try { fs.rmSync(path.join(OUT, 'tmp-deco.png'), { force: true }); } catch (e) {}

  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(3);
});
