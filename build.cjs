const fs = require('node:fs');
const path = require('node:path');

const pkgPath = path.join(__dirname, 'package.json');
const srcDir = path.join(__dirname, 'src');
const outputFile = path.join(__dirname, 'pc.js');
const userScriptOutputFile = path.join(__dirname, 'pc.user.js');

const lockPath = path.join(__dirname, 'package-lock.json');

function validateVersion(version) {
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
        throw new Error('Expected a three-part version (e.g. 1.2.3).');
    }
    return version;
}

function getPackageVersion() {
    return validateVersion(JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version);
}

// Explicit release command only. A normal build never rewrites src/ or manifests.
function syncVersion(version) {
    validateVersion(version);
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    pkg.version = lock.version = lock.packages[''].version = version;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
}

function build() {
    const version = getPackageVersion();

    const headerPath = path.join(srcDir, '01-header.js');
    if (!fs.existsSync(headerPath)) {
        throw new Error(`Header file not found: ${headerPath}`);
    }
    const header = fs.readFileSync(headerPath, 'utf8').trim();

    const bodyFiles = fs.readdirSync(srcDir)
        .filter(f => f.endsWith('.js') && f !== '01-header.js')
        .sort();

    const bodyParts = bodyFiles.map(file => {
        const fullPath = path.join(srcDir, file);
        return fs.readFileSync(fullPath, 'utf8').trim();
    });

    const body = bodyParts.join('\n\n');

    const content = `${header}\n\n(function () {\n    'use strict';\n\n${body}\n\n})();\n`;
    return content.replaceAll('__SCRIPT_VERSION__', version);
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const isCheck = args.includes('--check');
    if (args.length > 1) {
        throw new Error('Use --check or a version, not both.');
    }
    if (!isCheck && args.length) {
        syncVersion(args[0].replace(/^--set-version=/, ''));
    }

    const content = build();

    if (isCheck) {
        if (!fs.existsSync(outputFile)) {
            console.error('Error: pc.js does not exist. Run "npm run build".');
            process.exit(1);
        }
        if (!fs.existsSync(userScriptOutputFile)) {
            console.error('Error: pc.user.js does not exist. Run "npm run build".');
            process.exit(1);
        }
        const existing = fs.readFileSync(outputFile, 'utf8');
        const existingUserScript = fs.readFileSync(userScriptOutputFile, 'utf8');
        const normalizedContent = content.replace(/\r\n/g, '\n');
        if (existing.replace(/\r\n/g, '\n') !== normalizedContent) {
            console.error('Error: pc.js is out of date with src/. Run "npm run build" to update.');
            process.exit(1);
        }
        if (existingUserScript.replace(/\r\n/g, '\n') !== normalizedContent) {
            console.error('Error: pc.user.js is out of date with src/. Run "npm run build" to update.');
            process.exit(1);
        }
        console.log('Build check passed: pc.js and pc.user.js match src/ modules.');
    } else {
        fs.writeFileSync(outputFile, content, 'utf8');
        fs.writeFileSync(userScriptOutputFile, content, 'utf8');
        const ver = getPackageVersion();
        console.log(`Successfully built ${outputFile} and ${userScriptOutputFile} (v${ver}) from ${srcDir} (${fs.readdirSync(srcDir).length} modules).`);
    }
}

module.exports = { build, syncVersion, getPackageVersion };
