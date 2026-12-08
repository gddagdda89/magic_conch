#!/usr/bin/env node
// 独立调试用 Chrome：.chrome-dev 配置目录 + 自动挂载 Tampermonkey。
// Chrome 137 起移除了 --load-extension，这里改用 CDP 的 Extensions.loadUnpacked，
// 并通过 chrome.developerPrivate 打开 "Allow User Scripts"，再把本地构建的脚本装进油猴。
// 用法：node dev-chrome.mjs [--watch] [url ...]
// 环境变量：CHROME_PATH、CHROME_DEV_PROFILE、CHROME_DEV_HEADLESS=1、TM_EXT_DIR、DEV_SCRIPT
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TM_ID = 'dhdgffkkebhmkfjojejmpbldmpobfkfo';
const PROFILE = path.resolve(process.env.CHROME_DEV_PROFILE || '.chrome-dev');
const HEADLESS = process.env.CHROME_DEV_HEADLESS === '1' || process.argv.includes('--headless');
const WATCH = process.argv.includes('--watch');
const scriptFile = path.resolve(process.env.DEV_SCRIPT || 'pc.user.js');
const urls = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const EXT_DIR = path.join(PROFILE, 'extensions', 'tampermonkey');
const chrome = findChrome();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function findChrome() {
    const candidates = [
        process.env.CHROME_PATH,
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ].filter(Boolean);
    const found = candidates.find(file => fs.existsSync(file));
    if (!found) {
        console.error('找不到 Chrome，请用 CHROME_PATH 指定可执行文件路径');
        process.exit(1);
    }
    return found;
}

function versionParts(version) {
    return String(version).split(/[.-]/).map(part => Number.parseInt(part, 10) || 0);
}

function newerVersion(a, b) {
    const left = versionParts(a);
    const right = versionParts(b);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const diff = (left[i] || 0) - (right[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

// 复用本机日常 Chrome 里已安装的 Tampermonkey 解包副本，避免依赖商店在线安装。
function findTampermonkeySource() {
    if (process.env.TM_EXT_DIR) return fs.realpathSync(process.env.TM_EXT_DIR);
    const roots = [
        path.join(os.homedir(), '.config', 'google-chrome'),
        path.join(os.homedir(), '.config', 'chromium'),
        path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
    ];
    let best = null;
    for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        for (const profile of fs.readdirSync(root)) {
            const parent = path.join(root, profile, 'Extensions', TM_ID);
            if (!fs.existsSync(parent)) continue;
            for (const version of fs.readdirSync(parent)) {
                const dir = path.join(parent, version);
                if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue;
                if (!best || newerVersion(version, best.version) > 0) best = { dir, version };
            }
        }
    }
    return best?.dir || null;
}

function syncExtension(source) {
    fs.mkdirSync(path.dirname(EXT_DIR), { recursive: true });
    const sourceVersion = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8')).version;
    const targetManifest = path.join(EXT_DIR, 'manifest.json');
    if (fs.existsSync(targetManifest)) {
        const current = JSON.parse(fs.readFileSync(targetManifest, 'utf8'));
        if (current.version === sourceVersion) return sourceVersion;
    }
    fs.rmSync(EXT_DIR, { recursive: true, force: true });
    fs.cpSync(source, EXT_DIR, { recursive: true });
    return sourceVersion;
}

// 上一轮被强杀时会留下 SingletonLock，Chrome 会因此不肯启动。
function clearStaleLock() {
    const lock = path.join(PROFILE, 'SingletonLock');
    try {
        const pid = Number(fs.readlinkSync(lock).split('-').pop());
        process.kill(pid, 0);
    } catch (_) {
        for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
            fs.rmSync(path.join(PROFILE, name), { force: true });
        }
    }
}

// 只提供本地构建产物；去掉 @updateURL/@downloadURL，避免油猴用线上版本覆盖调试中的代码。
function startScriptServer() {
    const server = http.createServer((req, res) => {
        if (!req.url.startsWith('/pc.user.js')) {
            res.statusCode = 404;
            res.end();
            return;
        }
        try {
            const source = fs.readFileSync(scriptFile, 'utf8').replace(/^\/\/\s*@(updateURL|downloadURL)\s+.*$/gm, '');
            res.setHeader('Content-Type', 'application/javascript');
            res.end(source);
        } catch (error) {
            res.statusCode = 500;
            res.end(String(error));
        }
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
        server.unref();
        resolve(server);
    }));
}

function matchPatternsOf(file) {
    try {
        return [...fs.readFileSync(file, 'utf8').matchAll(/^\/\/\s*@match\s+(.+?)\s*$/gm)]
            .map(match => new RegExp('^' + match[1].replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'));
    } catch (_) {
        return [];
    }
}

class PipeCdp {
    constructor(child) {
        this.write = child.stdio[3];
        this.read = child.stdio[4];
        this.pending = new Map();
        this.sequence = 0;
        this.buffer = Buffer.alloc(0);
        this.read.on('data', chunk => this.consume(chunk));
    }

    consume(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        let index;
        while ((index = this.buffer.indexOf(0)) !== -1) {
            const raw = this.buffer.subarray(0, index).toString('utf8');
            this.buffer = this.buffer.subarray(index + 1);
            if (!raw) continue;
            const message = JSON.parse(raw);
            const entry = this.pending.get(message.id);
            if (entry) {
                this.pending.delete(message.id);
                clearTimeout(entry.timer);
                entry.resolve(message);
            }
        }
    }

    send(method, params = {}, sessionId) {
        const id = ++this.sequence;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error('CDP 超时：' + method));
            }, 30000);
            this.pending.set(id, { resolve, timer });
            this.write.write(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }) + '\0');
        });
    }

    async evaluate(sessionId, expression) {
        const response = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (response.error) throw new Error(response.error.message || JSON.stringify(response.error));
        if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text);
        return response.result?.result?.value;
    }
}

async function waitForTarget(cdp, predicate, timeout = 10000) {
    for (let elapsed = 0; elapsed < timeout; elapsed += 200) {
        const { result } = await cdp.send('Target.getTargets');
        const target = result.targetInfos.find(predicate);
        if (target) return target;
        await sleep(200);
    }
    return null;
}

// 打开本地 .user.js，等待油猴的确认页，点“安装/更新”，再关掉临时标签页。
async function installScript(cdp, port) {
    if (!fs.existsSync(scriptFile)) throw new Error('找不到 ' + scriptFile + '，先运行 npm run build');
    let ask = null;
    let target = null;
    for (let attempt = 0; attempt < 3 && !ask; attempt++) {
        if (target) await cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {});
        target = (await cdp.send('Target.createTarget', { url: `http://127.0.0.1:${port}/pc.user.js` })).result;
        isInstallTab = target.targetId;
        ask = await waitForTarget(cdp, info => info.url.includes('/ask.html'), 5000);
        if (!ask) await sleep(800);
    }
    try {
        if (!ask) {
            throw new Error('油猴没有打开安装确认页（可能上一轮启动尚未就绪，重试一次即可）');
        }
        const { result: { sessionId } } = await cdp.send('Target.attachToTarget', { targetId: ask.targetId, flatten: true });
        let clicked = '';
        for (let i = 0; i < 50 && !clicked; i++) {
            clicked = await cdp.evaluate(sessionId, `(() => {
                const button = [...document.querySelectorAll('input.button, button')]
                    .find(element => element.offsetParent !== null && !/取消|cancel/i.test(element.value || element.textContent || ''));
                if (!button) return '';
                button.click();
                return button.value || button.textContent.trim();
            })()`).catch(() => '');
            if (!clicked) await sleep(200);
        }
        if (!clicked) throw new Error('安装确认页上没找到可点击的安装按钮');
        for (let i = 0; i < 20; i++) {
            const stillOpen = (await cdp.send('Target.getTargets')).result.targetInfos.some(target => target.url.includes('/ask.html'));
            if (!stillOpen) break;
            await sleep(100);
        }
        return clicked;
    } finally {
        if (target) await cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {});
        const stray = (await cdp.send('Target.getTargets')).result.targetInfos.find(info => info.url.includes('/ask.html'));
        if (stray) await cdp.send('Target.closeTarget', { targetId: stray.targetId }).catch(() => {});
        isInstallTab = null;
    }
}

let isInstallTab = null;

async function reloadMatchingTabs(cdp, port) {
    const patterns = matchPatternsOf(scriptFile);
    if (!patterns.length) return 0;
    const { result } = await cdp.send('Target.getTargets');
    let reloaded = 0;
    for (const target of result.targetInfos) {
        if (!/^https?:/.test(target.url) || target.targetId === isInstallTab) continue;
        if (!patterns.some(pattern => pattern.test(target.url))) continue;
        const { result: { sessionId } } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
        await cdp.send('Page.reload', { ignoreCache: true }, sessionId).catch(() => {});
        reloaded++;
    }
    return reloaded;
}

async function main() {
    const source = findTampermonkeySource();
    if (!source) {
        console.error('未找到本机已安装的 Tampermonkey。\n' +
            '请先在任意 Chrome 配置里从商店安装一次，或用 TM_EXT_DIR 指向解包目录。');
        process.exit(1);
    }
    fs.mkdirSync(PROFILE, { recursive: true });
    clearStaleLock();
    const version = syncExtension(source);
    const server = await startScriptServer();
    const port = server.address().port;

    const args = [
        '--user-data-dir=' + PROFILE,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--password-store=basic',
        '--remote-debugging-pipe',
        '--remote-debugging-port=' + (process.env.CHROME_DEV_PORT || '9222'),
        '--enable-unsafe-extension-debugging',
        ...(HEADLESS ? ['--headless=new', '--no-sandbox', '--disable-gpu'] : []),
        'about:blank',
    ];
    const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
    const cdp = new PipeCdp(child);
    const stop = () => { cdp.send('Browser.close').catch(() => child.kill('SIGTERM')); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);

    await Promise.race([
        cdp.send('Browser.getVersion'),
        new Promise((_, reject) => child.on('exit', () => reject(new Error(
            'Chrome 立即退出：该配置目录可能已有实例在运行，先关掉再试')))),
    ]);

    const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    if (loaded.error) throw new Error('挂载 Tampermonkey 失败：' + JSON.stringify(loaded.error));
    const extensionId = loaded.result.id;

    const { result: { targetId: extensionsTab } } = await cdp.send('Target.createTarget', { url: 'chrome://extensions/' });
    const { result: { sessionId: extensionsSession } } = await cdp.send('Target.attachToTarget', { targetId: extensionsTab, flatten: true });
    const extensionInfo = `new Promise(resolve => chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true }, list => resolve(list.find(item => item.id === '${extensionId}'))))`;
    for (let tries = 0; tries < 50; tries++) {
        const extension = await cdp.evaluate(extensionsSession, extensionInfo).catch(() => null);
        if (extension) {
            if (!extension.userScriptsAccess?.isActive) {
                await cdp.evaluate(extensionsSession, `new Promise(resolve => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${extensionId}', userScriptsAccess: true }, () => resolve(true)))`);
            }
            break;
        }
        await sleep(100);
    }
    await cdp.send('Target.closeTarget', { targetId: extensionsTab }).catch(() => {});

    console.log(`Chrome 调试环境：${PROFILE}（Tampermonkey v${version}）`);
    let installed = null;
    try {
        installed = await installScript(cdp, port);
        console.log(`本地脚本已装入油猴：${path.basename(scriptFile)}（${installed}）`);
    } catch (error) {
        console.error('本地脚本未装入：' + error.message);
    }

    for (const url of urls) {
        await cdp.send('Target.createTarget', { url });
        await sleep(100);
    }

    if (WATCH) {
        let watchTimer;
        fs.watchFile(scriptFile, { interval: 400 }, () => {
            clearTimeout(watchTimer);
            watchTimer = setTimeout(async () => {
                try {
                    await installScript(cdp, port);
                    const count = await reloadMatchingTabs(cdp, port);
                    console.log(`已同步 ${path.basename(scriptFile)} 到油猴，刷新 ${count} 个页面`);
                } catch (error) {
                    console.error('同步失败：' + error.message);
                }
            }, 400);
        });
        console.log('监听中：重新构建后自动重装脚本并刷新匹配的页面');
    }

    child.on('exit', code => {
        fs.unwatchFile(scriptFile);
        server.close();
        process.exit(code ?? 0);
    });
    console.log('按 Ctrl+C 关闭调试浏览器');
}

main().catch(error => {
    console.error(error.message);
    process.exit(1);
});
