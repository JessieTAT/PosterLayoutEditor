#!/usr/bin/env node
/* =====================================================================
 * PosterLab · 补丁一键同步工具（零依赖，Node ≥ 22）
 *
 * 把云端/另一台机器产出的 PosterLayoutEditor-*.patch 应用到本地仓库，
 * 新建 trae/sync-* 分支、按需跑回归、提交并推送，失败全量回滚。
 *
 * 用法：
 *   node sync-poster.mjs --repo ~/code/PosterLayoutEditor     # 首次，记住路径
 *   node sync-poster.mjs                                      # 之后直接跑
 *   node sync-poster.mjs --patch ~/Downloads/xxx.patch --test
 *   node sync-poster.mjs --merge            # 建 PR 后立即 squash 合并
 *   node sync-poster.mjs --no-pr            # 只推分支，不建 PR
 *   node sync-poster.mjs --dry-run --yes
 *
 * 参数：
 *   --repo <path>      PosterLayoutEditor 仓库路径（首次必需，写入 ~/.poster-sync.json）
 *   --patch <file>     指定补丁；默认在 ~/Downloads、~/Desktop、当前目录找最新的
 *                      PosterLayoutEditor-*.patch
 *   --message <text>   提交信息（默认 chore: sync cloud patch <时间戳>）
 *   --test             提交前跑 node tests/run-tests.mjs，失败即中止；校对阶段复用其结果
 *   --no-pr            推送后不自动创建 PR（gh 缺失/未登录时也会自动退化为只推分支）
 *   --merge            建 PR 后执行 gh pr merge --squash --delete-branch（隐含需要建 PR）
 *   --dry-run          只做检查与预览，不建分支、不提交、不推送
 *   --yes              跳过确认（非交互环境必填）
 *   --help             显示帮助
 *
 * 安全约定：不 force push、不改写已有提交；任何失败都切回原分支并删除临时分支。
 * 推送成功后的 PR/合并失败不触发回滚（推送结果保留），只报告。
 * ===================================================================== */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';

const CONFIG_PATH = path.join(os.homedir(), '.poster-sync.json');
const PATCH_RE = /^PosterLayoutEditor-.*\.patch$/i;

/* ---------------- 输出 ---------------- */
const C = {
  reset: '\u001b[0m', bold: '\u001b[1m', dim: '\u001b[2m',
  green: '\u001b[32m', red: '\u001b[31m', yellow: '\u001b[33m', cyan: '\u001b[36m'
};
const useColor = process.stdout.isTTY;
const paint = (k, s) => (useColor ? C[k] + s + C.reset : s);

function step(msg) { console.log('\n' + paint('bold', '▶ ' + msg)); }
function info(msg) { console.log('  ' + msg); }
function ok(msg) { console.log('  ' + paint('green', '✓ ') + msg); }
function warn(msg) { console.log('  ' + paint('yellow', '! ') + msg); }
function fail(msg) { console.error('\n' + paint('red', '✗ ' + msg)); }

/* ---------------- 参数 ---------------- */
function parseArgs(argv) {
  const out = { repo: '', patch: '', message: '', test: false, dryRun: false, yes: false, noPr: false, merge: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') { out.repo = argv[++i] || ''; }
    else if (a === '--patch') { out.patch = argv[++i] || ''; }
    else if (a === '--message') { out.message = argv[++i] || ''; }
    else if (a === '--test') out.test = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--yes') out.yes = true;
    else if (a === '--no-pr') out.noPr = true;
    else if (a === '--merge') out.merge = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  return out;
}

function help() {
  console.log(`PosterLab 补丁同步工具（Node ≥ 22，零依赖）

  node sync-poster.mjs [选项]

  --repo <path>     PosterLayoutEditor 仓库路径（首次必需，之后存到 ~/.poster-sync.json）
  --patch <file>    指定补丁文件；默认自动查找最新的 PosterLayoutEditor-*.patch
  --message <text>  提交信息（默认 chore: sync cloud patch <时间戳>）
  --test            提交前运行 node tests/run-tests.mjs，失败即中止
  --no-pr           推送后不自动创建 PR
  --merge           建 PR 后执行 gh pr merge --squash --delete-branch
  --dry-run         只检查与预览，不建分支 / 不提交 / 不推送
  --yes             跳过确认（无 TTY 的环境必须加）
  --help            显示本帮助

  默认查找目录：~/Downloads、~/Desktop、当前目录`);
}

/* ---------------- 子进程 ---------------- */
function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...opts });
}

function git(cwd, args, opts = {}) {
  return run('git', args, { cwd, ...opts });
}

function mustGit(cwd, args, hint) {
  const r = git(cwd, args);
  if (r.status !== 0) {
    const msg = (r.stderr || r.stdout || '').trim() || ('git ' + args.join(' ') + ' 失败');
    throw new Error((hint ? hint + '：' : '') + msg);
  }
  return (r.stdout || '').trim();
}

/* ---------------- 交互 ---------------- */
async function ask(question) {
  if (!process.stdin.isTTY) throw new Error('当前环境不可交互，请加 --yes 或先配置 ~/.poster-sync.json');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

/* ---------------- 配置 ---------------- */
function readConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (j && typeof j.repo === 'string') return j;
  } catch (e) { /* 没有或损坏都当首次运行 */ }
  return null;
}

function saveConfig(repo) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({ repo: repo }, null, 2) + '\n', { mode: 0o600 });
    info('已记住仓库路径：' + CONFIG_PATH);
  } catch (e) {
    warn('无法写入配置 ' + CONFIG_PATH + '：' + e.message + '（本次仍可继续，下次请再带 --repo）');
  }
}

/* ---------------- 仓库 ---------------- */
function resolveRepo(args) {
  const cfg = readConfig();
  let repo = args.repo ? path.resolve(args.repo) : (cfg && cfg.repo ? path.resolve(cfg.repo) : '');

  if (!repo) {
    console.log('首次运行：还没有记住 PosterLayoutEditor 仓库路径。');
    console.log('示例：' + (process.platform === 'win32'
      ? 'C:\\Users\\me\\code\\PosterLayoutEditor'
      : '~/code/PosterLayoutEditor'));
    return { needPrompt: true };
  }
  return { repo, needPrompt: false, fromArgs: !!args.repo };
}

function validateRepo(repo) {
  if (!fs.existsSync(repo)) throw new Error('仓库路径不存在：' + repo);
  const r = git(repo, ['rev-parse', '--is-inside-work-tree']);
  if (r.status !== 0 || r.stdout.trim() !== 'true') throw new Error('不是 Git 工作区：' + repo);
  const top = mustGit(repo, ['rev-parse', '--show-toplevel']);
  return top;
}

/* ---------------- 补丁 ---------------- */
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

function findPatch(explicit) {
  if (explicit) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) throw new Error('补丁不存在：' + p);
    return p;
  }
  const dirs = [path.join(os.homedir(), 'Downloads'), path.join(os.homedir(), 'Desktop'), process.cwd()];
  const seen = new Set();
  const hits = [];
  dirs.forEach(function (d) {
    const abs = path.resolve(d);
    if (seen.has(abs) || !fs.existsSync(abs)) return;
    seen.add(abs);
    let names = [];
    try { names = fs.readdirSync(abs); } catch (e) { return; }
    names.forEach(function (n) {
      if (!PATCH_RE.test(n)) return;
      const f = path.join(abs, n);
      try {
        const st = fs.statSync(f);
        if (st.isFile()) hits.push({ file: f, mtime: st.mtimeMs });
      } catch (e) {}
    });
  });
  if (!hits.length) {
    throw new Error('没有找到 PosterLayoutEditor-*.patch。请用 --patch <file> 指定，' +
      '或把补丁放到 ~/Downloads、~/Desktop、当前目录。');
  }
  hits.sort((a, b) => b.mtime - a.mtime);
  return hits[0].file;
}

function unquoteGitPath(s) {
  // git 对含空格/特殊字符的路径会加双引号并做 C 风格转义，这里做最小还原
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) {
    let body = s.slice(1, -1);
    try { body = JSON.parse('"' + body.replace(/\\'/g, "'") + '"'); } catch (e) {}
    return body;
  }
  return s;
}

function readPatch(patchPath) {
  const buf = fs.readFileSync(patchPath);
  const text = buf.toString('utf8');
  const files = [];
  const add = (p) => { if (p && p !== '/dev/null' && files.indexOf(p) < 0) files.push(p); };
  text.split('\n').forEach(function (line) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m) { add(unquoteGitPath(m[1])); add(unquoteGitPath(m[2])); }
  });
  return { size: buf.length, files };
}

function fileChanges(patchPath, files) {
  // 统计每个文件新增/删除行，用于展示
  const map = {};
  let cur = '';
  fs.readFileSync(patchPath, 'utf8').split('\n').forEach(function (line) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m) { cur = unquoteGitPath(m[2]); map[cur] = { add: 0, del: 0 }; return; }
    if (!cur) return;
    if (line.startsWith('+++') || line.startsWith('---')) return;
    if (line.startsWith('+')) map[cur].add++;
    else if (line.startsWith('-')) map[cur].del++;
  });
  return map;
}

/* ---------------- 时间戳 / 分支 ---------------- */
function pad2(n) { return String(n).padStart(2, '0'); }
function stamp(d = new Date()) {
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

/* ---------------- 远端链接 ---------------- */
function compareUrl(repo, branch) {
  // 用原始配置值而不是 get-url：后者会把 insteadOf 重写后的地址吐出来（如本地镜像路径）
  let raw = mustGitSafe(repo, ['config', '--get', 'remote.origin.url']);
  if (!raw) {
    const r = git(repo, ['remote', 'get-url', 'origin']);
    if (r.status !== 0) return '';
    raw = r.stdout.trim();
  }
  let url = raw;
  let m = /^git@([^:]+):(.+?)(?:\.git)?$/.exec(url);
  if (m) url = 'https://' + m[1] + '/' + m[2].replace(/\.git$/, '');
  url = url.replace(/\.git$/, '');
  m = /^(https?:\/\/[^/]+\/[^/]+\/[^/]+)$/.exec(url);
  if (!m) return '';
  const ref = String(branch).split('/').map(encodeURIComponent).join('/');
  return m[1] + '/compare/main...' + ref + '?expand=1';
}

/* ---------------- 校对 / PR ---------------- */
function sha256File(p) {
  const h = createHash('sha256');
  h.update(fs.readFileSync(p));
  return h.digest('hex');
}

function head(s, n = 700) {
  s = (s || '').trim();
  return s.length > n ? s.slice(0, n) + '\n…' : s;
}

// 推送后校对：空白 / 语法 / 回归（回归在提交前已跑过则复用结果，代码树同一份）
function runVerification(repo, files, args, testsPassed) {
  const out = {
    whitespace: { pass: true, detail: '' },
    syntax: { pass: true, checked: [], failed: [] },
    tests: { state: args.test ? (testsPassed ? 'pass' : 'fail') : 'skipped', detail: '' }
  };

  const ws = git(repo, ['diff', '--check', 'origin/main', 'HEAD']);
  if (ws.status !== 0) {
    out.whitespace.pass = false;
    out.whitespace.detail = head((ws.stdout || '') + (ws.stderr || ''));
  }

  files.filter((f) => /\.(m?js)$/i.test(f)).forEach(function (f) {
    const abs = path.join(repo, f);
    if (!fs.existsSync(abs)) return; // 补丁里删除的文件不参与语法检查
    const r = run(process.execPath, ['--check', abs], { cwd: repo });
    out.syntax.checked.push(f);
    if (r.status !== 0) {
      out.syntax.pass = false;
      out.syntax.failed.push(f + '：' + head((r.stderr || '') + (r.stdout || ''), 400));
    }
  });
  return out;
}

function buildPrBody(o) {
  const L = [];
  L.push('## 云端补丁同步');
  L.push('');
  L.push('- 补丁：`' + path.basename(o.patchPath) + '`（' + fmtBytes(o.patchSize) + '，' + o.patchSize + ' 字节）');
  L.push('- 补丁 sha256：`' + o.patchSha + '`');
  L.push('- base：`main` @ `' + o.baseSha + '`');
  L.push('- head：`' + o.branch + '` @ `' + o.headSha + '`');
  L.push('- 提交：`' + o.msg.replace(/\s*\n\s*/g, ' ') + '`');
  L.push('');
  L.push('### 改动文件');
  L.push('');
  L.push('| 文件 | 新增 | 删除 |');
  L.push('| --- | ---: | ---: |');
  o.files.forEach(function (f) {
    const c = o.changes[f] || { add: 0, del: 0 };
    L.push('| `' + f + '` | +' + c.add + ' | -' + c.del + ' |');
  });
  L.push('');
  L.push('### 校对');
  L.push('');
  L.push('- 空白检查（`git diff --check`）：' + (o.verify.whitespace.pass ? '通过' : '发现空白问题\n\n```\n' + o.verify.whitespace.detail + '\n```'));
  if (!o.verify.syntax.checked.length) {
    L.push('- 语法检查（`node --check`）：无 .js/.mjs 改动，跳过');
  } else if (o.verify.syntax.pass) {
    L.push('- 语法检查（`node --check`）：通过（' + o.verify.syntax.checked.length + ' 个文件：' +
      o.verify.syntax.checked.map((f) => '`' + f + '`').join('、') + '）');
  } else {
    L.push('- 语法检查（`node --check`）：失败\n\n```\n' + o.verify.syntax.failed.join('\n\n') + '\n```');
  }
  if (o.verify.tests.state === 'pass') {
    L.push('- 回归测试（`node tests/run-tests.mjs`）：通过（提交前执行，代码树与 head 一致）');
  } else if (o.verify.tests.state === 'fail') {
    L.push('- 回归测试（`node tests/run-tests.mjs`）：失败');
  } else {
    L.push('- 回归测试（`node tests/run-tests.mjs`）：未运行（未加 `--test`）');
  }
  L.push('');
  L.push('> 由 `sync-poster.mjs` 自动生成。');
  return L.join('\n');
}

function ghUsable() {
  const v = run('gh', ['--version']);
  if (v.error || v.status !== 0) return { ok: false, reason: '未找到 GitHub CLI（gh）' };
  const a = run('gh', ['auth', 'status']);
  if (a.status !== 0) return { ok: false, reason: 'GitHub CLI 未登录' };
  return { ok: true };
}

function ghPrCreate(repo, o) {
  const r = run('gh', ['pr', 'create', '--base', 'main', '--head', o.branch, '--title', o.title, '--body', o.body], { cwd: repo });
  const text = ((r.stdout || '') + (r.stderr || '')).trim();
  if (r.status !== 0) return { ok: false, detail: head(text) };
  const m = /(https?:\/\/\S+\/pull\/\d+)/.exec(text);
  return { ok: true, url: m ? m[1] : (text.split('\n').filter(Boolean).pop() || '') };
}

function ghPrMerge(repo, target) {
  const r = run('gh', ['pr', 'merge', target, '--squash', '--delete-branch'], { cwd: repo });
  return { ok: r.status === 0, detail: head(((r.stdout || '') + (r.stderr || '')).trim()) };
}

/* ---------------- 主流程 ---------------- */
async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { fail(e.message); return 1; }
  if (args.help) { help(); return 0; }

  if (typeof fetch !== 'function' || !process.versions.node || Number(process.versions.node.split('.')[0]) < 22) {
    fail('需要 Node ≥ 22（检测到 ' + process.version + '）');
    return 1;
  }
  if (args.merge && args.noPr) {
    fail('--merge 需要创建 PR，不能与 --no-pr 同时使用');
    return 1;
  }

  /* 1. 仓库 */
  const rr = resolveRepo(args);
  let repo = rr.repo;
  if (rr.needPrompt) {
    const answer = await ask('请输入 PosterLayoutEditor 仓库路径：');
    if (!answer) { fail('没有提供仓库路径'); return 1; }
    repo = path.resolve(answer.replace(/^~(?=$|[\\/])/, os.homedir()));
  }
  let top;
  try { top = validateRepo(repo); } catch (e) { fail(e.message); return 1; }
  repo = top;
  console.log(paint('bold', 'PosterLab 补丁同步') + paint('dim', ' · Node ' + process.version));
  info('仓库：' + repo);
  if (args.repo || rr.needPrompt) saveConfig(repo);

  /* 2. 补丁 */
  let patchPath, patch;
  try {
    patchPath = findPatch(args.patch);
    patch = readPatch(patchPath);
  } catch (e) { fail(e.message); return 1; }
  if (!patch.files.length) { fail('补丁里没有可识别的文件改动：' + patchPath); return 1; }
  const changes = fileChanges(patchPath, patch.files);
  console.log('');
  info('补丁：' + patchPath);
  info('大小：' + fmtBytes(patch.size) + '（' + patch.size + ' 字节）');
  info('涉及文件（' + patch.files.length + ' 个）：');
  patch.files.forEach(function (f) {
    const c = changes[f] || { add: 0, del: 0 };
    console.log('    ' + f + paint('dim', '  +' + c.add + ' / -' + c.del));
  });

  /* 3. 工作区干净 */
  step('检查工作区');
  const dirty = mustGit(repo, ['status', '--porcelain']);
  if (dirty) {
    fail('工作区不干净，已退出。请先提交或暂存以下改动：\n' + dirty.split('\n').map((l) => '  ' + l).join('\n'));
    return 1;
  }
  ok('工作区干净');

  /* 4. 当前分支 / 远端 */
  const orig = mustGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (orig === 'HEAD') { fail('当前处于分离 HEAD，请先切到一个本地分支再运行'); return 1; }

  step('获取远端');
  const f = git(repo, ['fetch', 'origin']);
  if (f.status !== 0) { fail('git fetch origin 失败：' + ((f.stderr || '').trim() || '未知错误')); return 1; }
  ok('已 fetch origin');
  const base = 'origin/main';
  if (git(repo, ['rev-parse', '--verify', '--quiet', base]).status !== 0) {
    fail('远端没有 ' + base + ' 分支'); return 1;
  }
  const baseSha = mustGit(repo, ['rev-parse', '--short', base]);
  info(base + ' = ' + baseSha + '（当前分支 ' + orig + '）');

  const branch = 'trae/sync-' + stamp();
  const msg = args.message || ('chore: sync cloud patch ' + stamp());
  info('目标分支：' + branch);
  info('提交信息：' + msg);

  /* 5. dry-run：只检查，不改仓库 */
  if (args.dryRun) {
    step('应用预检（dry-run）');
    const r = git(repo, ['apply', '--check', patchPath]);
    if (r.status !== 0) {
      fail('补丁无法应用到当前工作区：\n' + ((r.stderr || '') + (r.stdout || '')).trim());
      return 1;
    }
    ok('git apply --check 通过');
    const headSha = mustGit(repo, ['rev-parse', '--short', 'HEAD']);
    if (headSha !== baseSha) {
      warn('当前 HEAD（' + headSha + '）与 ' + base + '（' + baseSha + '）不同；真正执行时会从 ' + base + ' 新建分支后再应用');
    }
    console.log('\n' + paint('cyan', 'dry-run：不会创建分支、不会提交、不会推送。'));
    info('将执行：git switch -c ' + branch + ' ' + base + ' && git apply --3way <patch>' +
      (args.test ? ' && node tests/run-tests.mjs' : '') + ' && git commit && git push -u origin HEAD');
    info('推送后：git diff --check + node --check 校对' +
      (args.noPr ? '，不创建 PR（--no-pr）' : '，gh 可用时自动创建 PR') +
      (args.merge ? '，并执行 gh pr merge --squash --delete-branch' : ''));
    return 0;
  }

  /* 6. 确认 */
  if (!args.yes) {
    const a = await ask('\n确认在 ' + base + ' 上新建分支并应用补丁？[y/N] ');
    if (!/^y(es)?$/i.test(a)) { console.log('已取消，仓库未改动。'); return 0; }
  }

  /* 7. 建分支 + 应用 */
  let state = { branchCreated: false, committed: false, pushed: false };
  const rollback = (reason) => {
    console.error('');
    fail(reason);
    console.error('  正在回滚…');
    try {
      if (mustGitSafe(repo, ['rev-parse', '--abbrev-ref', 'HEAD']) === branch) {
        git(repo, ['reset', '--hard']);
      }
    } catch (e) {}
    try { git(repo, ['switch', orig]); } catch (e) {}
    if (state.branchCreated) {
      const d = git(repo, ['branch', '-D', branch]);
      if (d.status === 0) console.error('  已删除临时分支 ' + branch);
      else console.error('  删除临时分支失败：' + (d.stderr || '').trim());
    }
    console.error('  已回到原分支 ' + orig + '，仓库保持运行前状态。');
  };

  step('新建分支并应用补丁');
  const sw = git(repo, ['switch', '-c', branch, base]);
  if (sw.status !== 0) { rollback('新建分支失败：' + ((sw.stderr || '').trim())); return 1; }
  state.branchCreated = true;
  ok('已从 ' + base + ' 新建 ' + branch);

  const chk = git(repo, ['apply', '--check', patchPath]);
  if (chk.status !== 0) {
    rollback('补丁预检失败：\n' + ((chk.stderr || '') + (chk.stdout || '')).trim());
    return 1;
  }
  ok('git apply --check 通过');

  const ap = git(repo, ['apply', '--3way', patchPath]);
  if (ap.status !== 0) {
    rollback('git apply --3way 失败：\n' + ((ap.stderr || '') + (ap.stdout || '')).trim());
    return 1;
  }
  ok('git apply --3way 完成');

  /* 8. 可选测试 */
  let testsPassed = false;
  if (args.test) {
    step('运行回归测试');
    const t = run(process.execPath, ['tests/run-tests.mjs'], { cwd: repo, stdio: 'inherit' });
    if (t.status !== 0) {
      rollback('回归测试失败（退出码 ' + t.status + '），已中止提交');
      return 1;
    }
    testsPassed = true;
    ok('回归测试通过');
  }

  /* 9. 只暂存补丁涉及的文件 */
  step('暂存与提交');
  const add = git(repo, ['add', '-A', '--'].concat(patch.files));
  if (add.status !== 0) {
    rollback('git add 失败：' + ((add.stderr || '').trim()));
    return 1;
  }
  const staged = mustGit(repo, ['diff', '--cached', '--name-only']);
  const stagedList = staged ? staged.split('\n') : [];
  const extra = stagedList.filter((p) => patch.files.indexOf(p) < 0);
  if (extra.length) {
    rollback('暂存区出现了补丁之外的文件：' + extra.join(', '));
    return 1;
  }
  if (!stagedList.length) {
    rollback('补丁没有产生实际改动（可能是空补丁）');
    return 1;
  }
  info('暂存 ' + stagedList.length + ' 个文件：' + stagedList.join(', '));

  const cm = git(repo, ['commit', '-m', msg]);
  if (cm.status !== 0) {
    rollback('提交失败：' + ((cm.stderr || cm.stdout || '').trim()));
    return 1;
  }
  state.committed = true;
  const sha = mustGit(repo, ['rev-parse', '--short', 'HEAD']);
  ok('已提交 ' + sha + '：' + msg);

  /* 10. 推送 */
  step('推送分支');
  const ps = git(repo, ['push', '-u', 'origin', 'HEAD'], { stdio: 'inherit' });
  if (ps.status !== 0) {
    rollback('推送失败（未使用 force，远端与本地提交都未被改写）');
    return 1;
  }
  state.pushed = true;
  ok('已推送 ' + branch);

  /* 11. 推送后校对 */
  step('推送后校对');
  const verify = runVerification(repo, patch.files, args, testsPassed);

  if (verify.whitespace.pass) {
    ok('空白检查（git diff --check）：通过');
  } else {
    warn('空白检查（git diff --check）发现问题：\n' + verify.whitespace.detail);
  }
  if (!verify.syntax.checked.length) {
    info('语法检查（node --check）：补丁未改动 .js/.mjs，跳过');
  } else if (verify.syntax.pass) {
    ok('语法检查（node --check）：通过（' + verify.syntax.checked.length + ' 个文件）');
  } else {
    warn('语法检查（node --check）失败：\n' + verify.syntax.failed.join('\n'));
  }
  if (verify.tests.state === 'pass') {
    ok('回归测试：通过（--test，提交前执行，代码树与 HEAD 一致）');
  } else if (verify.tests.state === 'fail') {
    warn('回归测试：失败');
  } else {
    info('回归测试：未运行（未加 --test）');
  }

  /* 12. 创建 PR（可跳过） */
  const url = compareUrl(repo, branch);
  let prUrl = '';
  let prFailed = false;
  if (args.noPr) {
    step('创建 PR');
    info('已按 --no-pr 跳过自动创建 PR');
  } else if (verify.tests.state === 'fail') {
    step('创建 PR');
    prFailed = true;
    warn('回归测试失败，不创建 PR（提交流程已按 --test 在提交前拦截，这里属兜底）');
  } else {
    step('创建 PR');
    const gh = ghUsable();
    if (!gh.ok) {
      warn(gh.reason + '，已跳过自动创建 PR；推送结果保留');
      info('需要自动建 PR 时请安装 GitHub CLI 并执行：gh auth login');
    } else {
      const body = buildPrBody({
        patchPath: patchPath,
        patchSize: patch.size,
        patchSha: sha256File(patchPath),
        baseSha: baseSha,
        branch: branch,
        headSha: sha,
        msg: msg,
        files: patch.files,
        changes: changes,
        verify: verify
      });
      const pr = ghPrCreate(repo, {
        branch: branch,
        title: msg.split('\n')[0],
        body: body
      });
      if (pr.ok) {
        prUrl = pr.url;
        ok('已创建 PR：' + (prUrl || branch));
      } else {
        prFailed = true;
        warn('gh pr create 失败：' + pr.detail);
        info('推送结果保留，可手动用 compare 链接创建 PR');
      }
    }
  }

  /* 13. 可选：合并 PR */
  let mergeFailed = false;
  if (args.merge) {
    step('合并 PR');
    if (!prUrl) {
      mergeFailed = true;
      warn('没有可用的 PR，已跳过 --merge（推送结果保留）');
    } else {
      const mg = ghPrMerge(repo, prUrl);
      if (mg.ok) {
        ok('已 squash 合并并删除远端分支' + (mg.detail ? '：' + mg.detail : ''));
      } else {
        mergeFailed = true;
        warn('gh pr merge 失败：' + mg.detail);
        info('PR 与推送结果都保留，未执行 force、未改写提交');
      }
    }
  }

  /* 14. 汇总 */
  console.log('\n' + paint('green', '同步完成'));
  info('远端分支：origin/' + branch);
  info('提交：' + sha + ' ' + msg);
  if (prUrl) info('PR：' + prUrl);
  if (url) info('Compare：' + url);
  else warn('无法从 origin 地址推导 compare 链接，请到托管平台手动创建 PR');
  if (prFailed || mergeFailed) {
    warn('推送已完成，但 PR/合并环节需要你手动处理（未回滚）');
    return 1;
  }
  return 0;
}

function mustGitSafe(cwd, args) {
  const r = git(cwd, args);
  return r.status === 0 ? (r.stdout || '').trim() : '';
}

main().then(function (code) {
  process.exitCode = code || 0;
}).catch(function (e) {
  fail((e && e.message) || String(e));
  process.exitCode = 1;
});
