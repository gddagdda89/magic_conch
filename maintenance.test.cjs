const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const source = name => fs.readFileSync(`${__dirname}/src/${name}.js`, 'utf8');

function storage(data = new Map()) {
    return {
        get length() { return data.size; },
        key: i => [...data.keys()][i],
        getItem: key => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, String(value)),
        removeItem: key => data.delete(key),
    };
}

test('Jiangnan logout invalidates old tab without touching the new tab cache', () => {
    const localStorage = storage(new Map([['_kme_account_epoch', 'a']]));
    const ctx = (path, sessionStorage) => vm.createContext({
        URL, IS_JNFTC: true, location: { href: 'https://example.invalid/WebTraining/' + path },
        localStorage, sessionStorage, STORAGE_KEYS: { taskCatalog: 'tasks', diagnostics: 'logs', hudCache: 'hud' },
        jnLoggedIn: () => path !== 'Website/Index.aspx',
    });
    const aStorage = storage();
    const a = ctx('Web/MyDuty/MyDutyList.aspx', aStorage);
    vm.runInContext(source('03-account'), a);
    aStorage.setItem('logs', 'A');
    aStorage.setItem('hud', 'A');
    const bStorage = storage();
    vm.runInContext(source('03-account'), ctx('Website/Index.aspx', bStorage));
    const b = ctx('Web/MyDuty/MyDutyList.aspx', bStorage);
    vm.runInContext(source('03-account'), b);
    assert.equal(vm.runInContext('accountStale', b), false);
    localStorage.setItem('tasks', 'new data');
    assert.equal(vm.runInContext('checkAccountStorage(); accountStale', a), true);
    assert.equal(aStorage.getItem('logs'), null);
    assert.equal(aStorage.getItem('hud'), null);
    assert.equal(localStorage.getItem('tasks'), 'new data');
});

test('current-page snapshot cannot replace a complete catalog, even when complete catalog is empty', () => {
    const c = vm.createContext({ IS_JNFTC: true, accountStale: false,
        getLocalItem: () => { throw new Error('must not read shared storage'); } });
    vm.runInContext(source('16-task-selector'), c);
    const run = code => vm.runInContext(code, c);
    assert.equal(run('getTaskCatalog().length'), 0);
    assert.equal(run("jnPageTaskSnapshot = [{key:'p1'}]; getTaskCatalog()[0].key"), 'p1');
    assert.equal(run("jnFullTaskCatalog = [{key:'p1'},{key:'p2'}]; jnPageTaskSnapshot = []; getTaskCatalog().length"), 2);
    assert.equal(run("jnFullTaskCatalog = []; jnPageTaskSnapshot = [{key:'p2'}]; getTaskCatalog().length"), 0);
    assert.equal(run("accountStale = true; jnFullTaskCatalog = [{key:'p1'}]; getTaskCatalog().length"), 0);
});

test('an authoritative no-update response clears cached and visible update state', async () => {
    const data = storage(new Map([['latest', '9.0.0']]));
    const badge = { style: {} };
    const header = { classList: { contains: () => true } };
    const state = {};
    const c = vm.createContext({
        state, CONFIG: { updateUrl: 'https://example.invalid/', updateCheckInterval: 60000 }, SCRIPT_VERSION: '1.8.9',
        STORAGE_KEYS: { latestVersion: 'latest', lastUpdateCheck: 'last' },
        getLocalItem: (key, fallback) => data.getItem(key) ?? fallback,
        setLocalItem: data.setItem,
        getHUDElement: id => id.endsWith('badge') ? badge : header,
        fetch: async () => ({ ok: true, text: async () => '// @version 1.8.9' }),
    });
    await vm.runInContext(source('10-hud-updater') + '\ncheckScriptUpdate(true)', c);
    assert.equal(data.getItem('latest'), '');
    assert.equal(state.remoteVersion, '');
    assert.equal(badge.style.display, 'none');
    assert.doesNotMatch(header.title, /发现新版本/);
});
