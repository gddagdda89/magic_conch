    // Render cached data immediately, then reconcile with the remote result.
    function applyUpdateNotice(remoteVersion) {
        state.remoteVersion = remoteVersion;
        const badge = getHUDElement('jinpei-hud-update-badge');
        if (badge) {
            badge.innerText = `更新 v${remoteVersion}`;
            badge.href = CONFIG.updateUrl;
            badge.title = `发现新版本 v${remoteVersion} (当前 v${SCRIPT_VERSION})，点击跳转更新脚本`;
            badge.style.display = 'inline-block';
        }
        const header = getHUDElement('jinpei-hud-header');
        if (header && header.classList?.contains('jinpei-collapsed')) {
            header.title = `🐚 神奇海螺 · 发现新版本 v${remoteVersion} (点击展开)`;
        }
    }

    function clearUpdateNotice() {
        state.remoteVersion = '';
        const badge = getHUDElement('jinpei-hud-update-badge');
        if (badge) {
            badge.innerText = '更新';
            badge.title = '更新';
            badge.style.display = 'none';
        }
        const header = getHUDElement('jinpei-hud-header');
        if (header && header.classList?.contains('jinpei-collapsed')) {
            const status = state.enabled ? (state.videoProgress || state.statusText || '运行中') : '已暂停';
            header.title = `🐚 神奇海螺 · ${status} (点击展开)`;
        }
    }

    async function refreshUpdateNotice(force = false) {
        const cachedVersion = getCachedUpdateVersion();
        if (cachedVersion) applyUpdateNotice(cachedVersion);

        const result = await checkScriptUpdate(force);
        if (!result) return;
        if (!result.hasUpdate) {
            clearUpdateNotice();
            return;
        }
        applyUpdateNotice(result.version);
        diagnosticConsole.log(`【神奇海螺】检测到新版本: v${result.version} (当前: v${SCRIPT_VERSION})，可点击 HUD 上的更新按钮前往安装。`);
    }
