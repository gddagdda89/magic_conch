    // Version discovery and caching. No dependency on the HUD or its state.
    function semverCompare(a, b) {
        const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
        const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            const na = pa[i] || 0;
            const nb = pb[i] || 0;
            if (na > nb) return 1;
            if (na < nb) return -1;
        }
        return 0;
    }

    function getCachedUpdateVersion() {
        const version = getLocalItem(STORAGE_KEYS.latestVersion, '');
        return semverCompare(version, SCRIPT_VERSION) > 0 ? version : '';
    }

    // Only a valid remote response is authoritative. A skipped/failed check
    // must not clear a previously cached notice or advance the check time.
    async function checkScriptUpdate(force = false) {
        if (typeof fetch !== 'function') return null;
        const lastCheck = parseInt(getLocalItem(STORAGE_KEYS.lastUpdateCheck, '0'), 10) || 0;
        if (!force && Date.now() - lastCheck < CONFIG.updateCheckInterval) return null;

        try {
            const resp = await fetch(CONFIG.updateUrl, { cache: 'no-cache' });
            if (!resp.ok) return null;
            const match = (await resp.text()).match(/^\/\/[ \t]*@version[ \t]+(\d+\.\d+\.\d+)[ \t]*\r?$/m);
            if (!match) return null;
            const version = match[1];
            const hasUpdate = semverCompare(version, SCRIPT_VERSION) > 0;
            setLocalItem(STORAGE_KEYS.lastUpdateCheck, String(Date.now()));
            setLocalItem(STORAGE_KEYS.latestVersion, hasUpdate ? version : '');
            return { version, hasUpdate };
        } catch (_) {
            return null;
        }
    }
