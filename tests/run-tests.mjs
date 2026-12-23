#!/usr/bin/env node
/* =====================================================================
 * PosterLab · 回归测试入口
 *
 * 依赖（只在本地跑测试用，不进入产品）：
 *   - Node ≥ 22（用到内置 fetch / WebSocket，无任何 npm 包）
 *   - 本机 Chrome / Chromium（headless 启动，用 DevTools Protocol 驱动）
 * 产品本体仍是零依赖静态页：脚本不改 js/、不引入 package.json。
 *
 * 用法：
 *   node tests/run-tests.mjs                 # 全量
 *   node tests/run-tests.mjs --only blur     # 只跑名称包含 blur 的用例
 *   node tests/run-tests.mjs --list          # 列出用例
 *   node tests/run-tests.mjs --verbose       # 打印每条断言的实际值
 *   node tests/run-tests.mjs --chrome /path/to/chrome
 *   node tests/run-tests.mjs --json out.json # 另存机器可读结果
 *
 * 退出码：0 全通过 / 1 有失败 / 2 环境不可用（Node 版本或 Chrome）
 * ===================================================================== */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const SUITE_FILE = path.join(ROOT, 'tests', 'page-suite.js');
const VIEW = { width: 1440, height: 900 };

/* 启动竞态用例：在页面脚本执行前把 Image.src 的赋值整体延后，模拟底图解码慢。
   钩子记录首次赋值的时间点（window.__RACE_SRC_AT），用例据此判断「解码窗口内」。 */
const RACE_DELAY_MS = 1500;
const RACE_HOOK = `(function () {
  var DELAY = ${RACE_DELAY_MS};
  window.__RACE_DELAY_MS = DELAY;
  var d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  if (!d || !d.set) return;
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: d.enumerable,
    get: d.get,
    set: function (v) {
      if (window.__RACE_SRC_AT === undefined) window.__RACE_SRC_AT = performance.now();
      var self = this;
      setTimeout(function () { d.set.call(self, v); }, DELAY);
    }
  });
})();`;

/* ---------------- 参数 ---------------- */
const argv = process.argv.slice(2);
function arg(name) {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : null;
}
const ONLY = arg('only');
const VERBOSE = !!arg('verbose');
const LIST = !!arg('list');
const JSON_OUT = typeof arg('json') === 'string' ? arg('json') : null;
const CHROME_ARG = typeof arg('chrome') === 'string' ? arg('chrome') : null;

const REQUIRED_STATE_KEYS = [
  'bg', 'content', 'imgData', 'layout', 'lockRatio', 'overlays', 'ratio', 'size', 'style'
];

function canonState(v) {
  if (Array.isArray(v)) return v.map(canonState);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = canonState(v[k]);
    return o;
  }
  return v;
}

/* ---------------- Chrome 定位 ---------------- */
function chromeCandidates() {
  if (CHROME_ARG) return [CHROME_ARG];
  if (process.env.CHROME_BIN) return [process.env.CHROME_BIN];
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    ];
  }
  if (process.platform === 'win32') {
    return [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
  }
  return [
    '/opt/google/chrome/chrome',   // 容器/CI 里的真实二进制（PATH 上的启动器可能只接受 URL）
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
}

function findChrome() {
  for (const c of chromeCandidates()) {
    try {
      if (path.isAbsolute(c) ? fs.existsSync(c) : true) return c;
    } catch (e) {}
  }
  return null;
}

/* ---------------- 极简 CDP 客户端 ---------------- */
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
  close() { try { this.ws.close(); } catch (e) {} }
}

function waitFile(file, timeoutMs, getStderr) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (fs.existsSync(file)) return resolve(fs.readFileSync(file, 'utf8'));
      } catch (e) {}
      if (Date.now() - t0 > timeoutMs) {
        return reject(new Error('等待 Chrome 调试端口超时\n' + (getStderr ? getStderr() : '')));
      }
      setTimeout(tick, 60);
    };
    tick();
  });
}

async function launchChrome(bin) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'posterlab-rt-'));
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-dev-shm-usage', '--disable-extensions', '--mute-audio', '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--window-size=' + VIEW.width + ',' + VIEW.height,
    '--user-data-dir=' + profile,
    '--remote-debugging-port=0',
    'about:blank'
  ];
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.on('error', (e) => { stderr += '\n' + e.message; });
  try {
    const txt = await waitFile(path.join(profile, 'DevToolsActivePort'), 20000, () => stderr);
    const [port, wsPath] = txt.trim().split('\n');
    return { child, profile, port, wsPath, stderr: () => stderr };
  } catch (e) {
    try { child.kill('SIGKILL'); } catch (err) {}
    throw e;
  }
}

async function connect(port, wsPath) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools WebSocket')), { once: true });
  });
  return new Cdp(ws);
}

function killChrome(child) {
  try { child.kill('SIGKILL'); } catch (e) {}
}

function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 }); } catch (e) {}
}

/* ---------------- 输出 ---------------- */
const C = {
  reset: '\u001b[0m', bold: '\u001b[1m', dim: '\u001b[2m',
  green: '\u001b[32m', red: '\u001b[31m', yellow: '\u001b[33m', cyan: '\u001b[36m'
};
const color = process.stdout.isTTY ? (k, s) => C[k] + s + C.reset : (_k, s) => s;

function hr(ch = '─') { return ch.repeat(66); }

/* ===================================================================== */
async function main() {
  if (typeof WebSocket !== 'function') {
    console.error('需要 Node ≥ 22（内置 WebSocket）。当前：' + process.version);
    process.exit(2);
  }
  if (!fs.existsSync(SUITE_FILE)) {
    console.error('缺少 tests/page-suite.js');
    process.exit(2);
  }
  const bin = findChrome();
  if (!bin) {
    console.error('未找到 Chrome / Chromium。请用 --chrome <路径> 或设置 CHROME_BIN 环境变量。');
    process.exit(2);
  }

  if (LIST) {
    console.log('用例列表（--only 可用前缀/子串匹配）：');
    const src = fs.readFileSync(SUITE_FILE, 'utf8');
    for (const m of src.matchAll(/^\s{4}'([a-z0-9-]+)':\s*\{ title:\s*'([^']+)'/gm)) {
      console.log('  ' + m[1].padEnd(18) + m[2]);
    }
    return 0;
  }

  const t0 = Date.now();
  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterlab-dl-'));
  let chrome = null;
  let cdp = null;
  let sessionId = null;
  const results = [];
  let pageErrors = [];
  /* JSON 导入用例：window.confirm 的自动应答策略与计数 */
  let dialogAction = 'accept';
  let dialogAccepts = 0;
  let dialogDismisses = 0;

  try {
    chrome = await launchChrome(bin);
    cdp = await connect(chrome.port, chrome.wsPath);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));

    cdp.on((msg) => {
      if (msg.sessionId && msg.sessionId !== sessionId) return;
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        pageErrors.push('exception: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        pageErrors.push('log: ' + msg.params.entry.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        pageErrors.push('console.error: ' + msg.params.args.map((a) => a.value || a.description || '').join(' '));
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        const accept = dialogAction !== 'dismiss';
        if (accept) dialogAccepts++; else dialogDismisses++;
        cdp.send('Page.handleJavaScriptDialog', { accept }, sessionId).catch(() => {});
      }
    });

    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('DOM.enable', {}, sessionId);
    await cdp.send('Log.enable', {}, sessionId);
    await cdp.send('Browser.setDownloadBehavior',
      { behavior: 'allow', downloadPath: dlDir, eventsEnabled: true }).catch(() => {});

    const suiteSrc = fs.readFileSync(SUITE_FILE, 'utf8');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: suiteSrc }, sessionId);

    const ev = async (expression, timeoutMs = 30000) => {
      const r = await withTimeout(
        cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId),
        timeoutMs, '页面表达式超时：' + expression.slice(0, 60));
      if (r.exceptionDetails) {
        throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
          r.exceptionDetails.text);
      }
      return r.result.value;
    };

    const navigate = async () => {
      await cdp.send('Page.navigate', { url: PAGE_URL }, sessionId);
      const okReady = await poll(async () => {
        try { return await ev('!!(window.__RT && window.__RT.ready())'); } catch (e) { return false; }
      }, 15000);
      if (!okReady) throw new Error('页面未就绪：' + PAGE_URL);
      await sleep(120);
    };

    const reload = async () => {
      await cdp.send('Page.reload', { ignoreCache: false }, sessionId);
      const okReady = await poll(async () => {
        try { return await ev('!!(window.__RT && window.__RT.ready())'); } catch (e) { return false; }
      }, 15000);
      if (!okReady) throw new Error('页面重载后未就绪');
      await sleep(120);
    };

    /* JSON 导入：把本地文件灌进 #jsonInput，触发产品自己的 change → FileReader 流程 */
    const setFileInput = async (file) => {
      const { root } = await cdp.send('DOM.getDocument', { depth: 0 }, sessionId);
      const { nodeId } = await cdp.send('DOM.querySelector',
        { nodeId: root.nodeId, selector: '#jsonInput' }, sessionId);
      if (!nodeId) throw new Error('页面里找不到 #jsonInput');
      await cdp.send('DOM.setFileInputFiles', { files: [file], nodeId }, sessionId);
    };

    /* 每个用例开始前清空下载目录，避免上一条用例的文件干扰 waitDownload */
    const clearDownloads = () => {
      try {
        for (const f of fs.readdirSync(dlDir)) {
          try { fs.unlinkSync(path.join(dlDir, f)); } catch (e) {}
        }
      } catch (e) {}
    };

    const waitFileExt = (ext, timeoutMs) => poll(() => {
      let list = [];
      try { list = fs.readdirSync(dlDir); } catch (e) { return false; }
      const hit = list.find((f) => f.toLowerCase().endsWith(ext) && !f.endsWith('.crdownload'));
      return hit ? path.join(dlDir, hit) : false;
    }, timeoutMs, 120);

    await navigate();
    const meta = JSON.parse(await ev('JSON.stringify(window.__RT.meta)'));
    const selected = meta.filter((m) => !ONLY || m.id.includes(ONLY));
    if (!selected.length) {
      console.error('没有匹配 --only ' + ONLY + ' 的用例');
      return 2;
    }

    const chromeVersion = await ev('navigator.userAgent').catch(() => '');
    console.log(color('bold', 'PosterLab 回归测试'));
    console.log('  页面   ' + PAGE_URL);
    console.log('  Chrome ' + (chromeVersion.match(/Chrome\/[\d.]+/) || ['未知'])[0] +
      '   Node ' + process.version + '   ' + process.platform + ' ' + process.arch);
    console.log('  视口   ' + VIEW.width + '×' + VIEW.height + ' @1x（headless）');
    console.log('');

    let idx = 0;
    for (const item of selected) {
      idx++;
      const caseStart = Date.now();
      pageErrors = [];
      dialogAccepts = 0;
      dialogDismisses = 0;
      dialogAction = 'accept';
      clearDownloads();
      const rows = [];
      let hookId = null;
      try {
        const seedRes = await ev('window.__RT.seed(' + JSON.stringify(item.id) + ')');
        if (seedRes !== 'ok') throw new Error('写入初始存档失败：' + seedRes);
        if (item.kind === 'race') {
          const r = await cdp.send('Page.addScriptToEvaluateOnNewDocument',
            { source: RACE_HOOK }, sessionId);
          hookId = r.identifier;
        }
        await reload();

        if (item.kind === 'export') {
          rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","pre")')));

          const rect = JSON.parse(await ev(`(function(){
            var r=document.querySelector('#btnExport').getBoundingClientRect();
            return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2});
          })()`));
          await cdp.send('Input.dispatchMouseEvent',
            { type: 'mouseMoved', x: rect.x, y: rect.y }, sessionId);
          await cdp.send('Input.dispatchMouseEvent',
            { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sessionId);
          await cdp.send('Input.dispatchMouseEvent',
            { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sessionId);

          const file = await waitDownload(dlDir, 20000);
          if (!file) {
            rows.push({ name: '导出 · 浏览器落盘生成 PNG', ok: false, detail: '20s 内没有文件' });
          } else {
            const buf = fs.readFileSync(file);
            const isPng = buf.length > 24 &&
              buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG';
            const wid = isPng ? buf.readUInt32BE(16) : 0;
            const hei = isPng ? buf.readUInt32BE(20) : 0;
            rows.push({
              name: '导出 · 落盘文件是 PNG', ok: isPng,
              detail: path.basename(file) + ' ' + (buf.length / 1024 / 1024).toFixed(2) + ' MB'
            });
            rows.push({
              name: '导出 · PNG 像素尺寸 = 画布 2×', ok: wid === 2160 && hei === 2880,
              detail: wid + '×' + hei + '（期望 2160×2880）'
            });
            rows.push({
              name: '导出 · 文件名含版式与比例', ok: /^底部色带-3x4-\d+\.png$/.test(path.basename(file)),
              detail: path.basename(file)
            });
            rows.push({
              name: '导出 · 文件体积合理', ok: buf.length > 50000,
              detail: (buf.length / 1024).toFixed(0) + ' KB'
            });
          }
          const toast = await poll(async () => {
            const t = await ev('document.querySelector("#toast").textContent');
            return /已导出 2160×2880 PNG/.test(t) ? t : false;
          }, 3000, 100);
          rows.push({
            name: '导出 · 成功提示正确', ok: toast === true || (typeof toast === 'string' && toast.length > 0),
            detail: typeof toast === 'string' ? toast : '未捕获到提示'
          });
          rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","post")')));
        } else if (item.kind === 'json') {
          /* 1) 导出备份：页内触发下载，Node 侧校验落盘 JSON 结构 */
          rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","pre")')));
          const beforeRaw = await ev('localStorage.getItem("posterlab.state.v1")');
          const before = beforeRaw ? JSON.parse(beforeRaw) : null;
          const jsonPath = await waitFileExt('.json', 15000);
          if (!jsonPath) {
            rows.push({ name: 'JSON · 浏览器落盘生成 .json', ok: false, detail: '15s 内没有文件' });
          } else {
            const base = path.basename(jsonPath);
            rows.push({
              name: 'JSON · 导出文件名符合规范',
              ok: /^PosterLab-备份-3x4-\d{8}-\d{4}\.json$/.test(base), detail: base
            });
            let data = null;
            try { data = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch (e) {}
            rows.push({ name: 'JSON · 文件是合法 JSON', ok: !!data, detail: data ? '' : '解析失败' });
            if (data) {
              rows.push({
                name: 'JSON · format / version / app 正确',
                ok: data.format === 'posterlab.project' && data.version === 1 && data.app === 'PosterLab',
                detail: [data.format, data.version, data.app].join(' / ')
              });
              rows.push({
                name: 'JSON · savedAt 是 ISO 时间',
                ok: typeof data.savedAt === 'string' && !isNaN(Date.parse(data.savedAt)),
                detail: String(data.savedAt)
              });
              const st = data.state || {};
              const keys = Object.keys(st).sort().join(',');
              const missing = REQUIRED_STATE_KEYS.filter(
                k => !Object.prototype.hasOwnProperty.call(st, k));
              const mismatched = before
                ? REQUIRED_STATE_KEYS.filter(
                  k => JSON.stringify(canonState(st[k])) !== JSON.stringify(canonState(before[k])))
                : REQUIRED_STATE_KEYS;
              rows.push({
                name: 'JSON · state 必需字段齐全且值往返一致',
                ok: missing.length === 0 && mismatched.length === 0,
                detail: missing.length || mismatched.length
                  ? '缺少=' + missing.join(',') + ' 不一致=' + mismatched.join(',')
                  : keys
              });
              rows.push({
                name: 'JSON · 导出的是种子状态（版式/文案/底图/装饰）',
                ok: st.layout === 'panel' && !!st.content && st.content.title === '导入前标题' &&
                  /^data:image\//.test(st.imgData || '') &&
                  Array.isArray(st.overlays) && st.overlays.length === 1,
                detail: st.layout + ' / ' + (st.content && st.content.title) +
                  ' / overlays=' + (Array.isArray(st.overlays) ? st.overlays.length : 'n/a')
              });

              /* 2) 改动后用同一份 JSON 导入（自动接受 confirm） */
              rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","modify")')));
              dialogAction = 'accept';
              await setFileInput(jsonPath);
              rows.push(...JSON.parse(
                await ev('window.__RT.run("' + item.id + '","restored")', 30000)));
              rows.push({
                name: 'JSON · 导入前的确认弹窗已被接受',
                ok: dialogAccepts >= 1, detail: '已接受 ' + dialogAccepts + ' 次'
              });

              /* 3) 再改动后导入但取消：状态必须原样 */
              rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","snap")')));
              dialogAction = 'dismiss';
              await setFileInput(jsonPath);
              await sleep(1300);
              rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","unchanged")')));
              rows.push({
                name: 'JSON · 取消导入时确认框被取消',
                ok: dialogDismisses >= 1, detail: '已取消 ' + dialogDismisses + ' 次'
              });

              /* 4) 非法 JSON / 版本不符：提示失败且保持原状 */
              dialogAction = 'accept';
              const badJson = path.join(dlDir, 'bad-project.json');
              fs.writeFileSync(badJson, '{这不是合法 JSON', 'utf8');
              await setFileInput(badJson);
              await sleep(700);
              rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","bad-json")')));

              const ver2 = path.join(dlDir, 'ver2-project.json');
              fs.writeFileSync(ver2, JSON.stringify({
                format: 'posterlab.project', version: 2, savedAt: new Date().toISOString(),
                state: {}
              }), 'utf8');
              await setFileInput(ver2);
              await sleep(700);
              rows.push(...JSON.parse(await ev('window.__RT.run("' + item.id + '","bad-version")')));
            }
          }
        } else {
          rows.push(...JSON.parse(await ev('window.__RT.run(' + JSON.stringify(item.id) + ')')));
        }

        rows.push({
          name: '运行期间无未捕获 JS 异常',
          ok: pageErrors.length === 0,
          detail: pageErrors.length ? pageErrors.slice(0, 3).join(' | ') : ''
        });
      } catch (e) {
        rows.push({ name: '用例执行中断', ok: false, detail: e.message });
        rows.push({
          name: '运行期间无未捕获 JS 异常', ok: pageErrors.length === 0,
          detail: pageErrors.slice(0, 3).join(' | ')
        });
      }
      if (hookId) {
        await cdp.send('Page.removeScriptToEvaluateOnNewDocument',
          { identifier: hookId }, sessionId).catch(() => {});
      }

      const ms = Date.now() - caseStart;
      results.push({ id: item.id, title: item.title, rows, ms });
      printCase(idx, selected.length, results[results.length - 1]);
    }

    return summarize(results, Date.now() - t0);
  } finally {
    if (cdp) cdp.close();
    if (chrome) {
      killChrome(chrome.child);
      rmrf(chrome.profile);
    }
    rmrf(dlDir);
    if (JSON_OUT) {
      try { fs.writeFileSync(JSON_OUT, JSON.stringify(results, null, 2)); }
      catch (e) { console.error('写入 --json 文件失败：' + e.message); }
    }
  }
}

/* ---------------- 辅助 ---------------- */
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function withTimeout(p, ms, what) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error((what || '操作') + ' 超过 ' + (ms / 1000) + 's 未返回')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); });
  });
}

async function poll(fn, timeoutMs, interval = 80) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(interval);
  }
  return false;
}

async function waitDownload(dir, timeoutMs) {
  const found = await poll(() => {
    let list = [];
    try { list = fs.readdirSync(dir); } catch (e) { return false; }
    const done = list.filter((f) => !f.endsWith('.crdownload'));
    return done.length ? path.join(dir, done[0]) : false;
  }, timeoutMs, 150);
  return found || null;
}

function printCase(idx, total, r) {
  const pass = r.rows.filter((x) => x.ok).length;
  const fail = r.rows.length - pass;
  const head = `[${String(idx).padStart(2)}/${total}] ${r.title}`;
  const tag = fail === 0
    ? color('green', `✓ ${pass}/${r.rows.length}`)
    : color('red', `✗ ${pass}/${r.rows.length}`);
  console.log(color('bold', head) + '  ' + tag + color('dim', `  ${(r.ms / 1000).toFixed(2)}s`));
  for (const row of r.rows) {
    const mark = row.ok ? color('green', '  ✓') : color('red', '  ✗');
    const detail = row.detail && (VERBOSE || !row.ok) ? color('dim', ' — ' + row.detail) : '';
    console.log(mark + ' ' + row.name + detail);
  }
}

function summarize(results, ms) {
  const rows = results.flatMap((r) => r.rows);
  const fail = rows.filter((r) => !r.ok);
  const pass = rows.length - fail.length;
  console.log('');
  console.log(hr());
  console.log(color('bold', `用例 ${results.length} 个 · 断言 ${rows.length} 条 · 通过 ${pass} · 失败 ${fail.length}`) +
    color('dim', ` · 总耗时 ${(ms / 1000).toFixed(1)}s`));
  if (fail.length) {
    console.log(color('red', '失败项：'));
    for (const f of fail) {
      const owner = results.find((r) => r.rows.includes(f));
      console.log('  ✗ [' + owner.id + '] ' + f.name + (f.detail ? ' — ' + f.detail : ''));
    }
  } else {
    console.log(color('green', '全部通过'));
  }
  return fail.length ? 1 : 0;
}

main().then((code) => {
  process.exitCode = code;
}).catch((e) => {
  console.error('\n测试运行失败：' + (e && e.stack || e));
  process.exitCode = 2;
});
