const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { validateRelease } = require('./release-check.cjs');
const source = fs.readFileSync(path.join(__dirname, 'pc.js'), 'utf8');

test('发布检查拒绝相同版本或回退版本的新内容', () => {
    const version = validateRelease(source);
    assert.throws(() => validateRelease(source, version), /requires a newer version/);
    assert.throws(() => validateRelease(source, '9999.0.0'), /requires a newer version/);
});
test('发布检查拒绝指向其他仓库的安装地址', () => {
    assert.throws(() => validateRelease(source.replaceAll('/magic_conch/', '/wrong-repository/')));
});
test('发布检查拒绝 HUD 版本不一致和截断脚本', () => {
    assert.throws(() => validateRelease(source.replace(/>v\d+\.\d+\.\d+<\/span>/, '>v0.0.0</span>')), /HUD version/);
    assert.throws(() => validateRelease(source.trimEnd().slice(0, -5)), /Incomplete script/);
});

test('build injects the package version without mutating sources; --check never writes', t => {
    const { spawnSync } = require('node:child_process');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'conch-build-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const name of ['src', 'package.json', 'package-lock.json', 'build.cjs']) {
        fs.cpSync(path.join(__dirname, name), path.join(dir, name), { recursive: true });
    }
    const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
    const snapshot = () => fs.readdirSync(path.join(dir, 'src')).sort().map(file => read('src/' + file));
    const build = (...args) => spawnSync(process.execPath, ['build.cjs', ...args], { cwd: dir, encoding: 'utf8' });
    const original = snapshot();
    const result = build('--set-version=77.88.99');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(validateRelease(read('pc.user.js')), '77.88.99');
    assert.equal(read('pc.user.js'), read('pc.js'));
    assert.doesNotMatch(read('pc.js'), /__SCRIPT_VERSION__/);
    assert.match(read('pc.js'), /const SCRIPT_VERSION = '77\.88\.99'/);
    assert.match(read('pc.js'), /脚本初始化 v77\.88\.99，/);
    assert.equal(JSON.parse(read('package.json')).version, '77.88.99');
    const lock = JSON.parse(read('package-lock.json'));
    assert.equal(lock.version, '77.88.99');
    assert.equal(lock.packages[''].version, '77.88.99');
    const files = ['package.json', 'package-lock.json', 'pc.js', 'pc.user.js'];
    const expected = files.map(read);
    assert.equal(build().status, 0);
    assert.equal(build('--check').status, 0);
    assert.notEqual(build('--check', '--set-version=2.0.0').status, 0);
    assert.notEqual(build('2.0.0', '--check').status, 0);
    assert.notEqual(build('--set-version=invalid').status, 0);
    assert.deepEqual(files.map(read), expected);
    assert.deepEqual(snapshot(), original);
});
