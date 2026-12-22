    function getTaskCards() {
        return Array.from(document.querySelectorAll('div.group.cursor-pointer, .grid > div'))
            .filter(c => /学习地图|进行中|截止|学时|课程|已学/.test(c.innerText || '') && c.offsetParent !== null);
    }

    function getTaskSelection() {
        try {
            const value = JSON.parse(getLocalItem(STORAGE_KEYS.selectedTasks, 'null'));
            return value?.mode === 'all' || (value?.mode === 'ids' && Array.isArray(value.ids)) ? value : { mode: 'all' };
        } catch (_) { return { mode: 'all' }; }
    }

    function saveTaskSelection(selection) {
        localStorage.setItem(STORAGE_KEYS.selectedTasks, JSON.stringify(selection));
    }

    function isTaskKeySelected(key, catalog) {
        const selection = getTaskSelection();
        if (selection.mode === 'all' || selection.ids.includes(key)) return true;
        // 旧版手动选择保存裸 ID。仅在目录证明该 ID 唯一且是独立课程时沿用。
        if (IS_JNFTC || !/^courseplay_\d+$/.test(key)) return false;
        const id = key.slice(11);
        const possible = (catalog || getTaskCatalog()).filter(task => taskIdOf(task) === id);
        return selection.ids.includes(id) && possible.length === 1 && possible[0].key === key;
    }

    let taskCatalogMemory = [];
    // 金培列表涉及账号数据：仅保留本页观察到的快照，不读取跨页/跨账号的持久缓存。
    let jnFullTaskCatalog = null;
    let jnPageTaskSnapshot = [];
    let taskCatalogLoading = null;
    let taskCatalogAttemptAt = -Infinity;
    let taskCatalogMessage = '';
    function taskCatalogDay() {
        const date = new Date();
        return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    }

    function getTaskCatalog() {
        if (IS_JNFTC) return accountStale ? [] : (jnFullTaskCatalog ?? jnPageTaskSnapshot);
        try {
            const cache = JSON.parse(getLocalItem(STORAGE_KEYS.taskCatalog, 'null'));
            if (cache?.day === taskCatalogDay() && Array.isArray(cache.entries)) return cache.entries.map(normalizeCatalogTask);
        } catch (_) {}
        return taskCatalogMemory;
    }

    function normalizeCatalogTask(item) {
        const type = taskTypeOf(item.taskType);
        return { ...item, key: taskRouteKey(taskIdOf(item), type), taskType: type };
    }

    function saveTaskCatalog(entries, fetchedAt) {
        taskCatalogMemory = [...new Map(entries.filter(item => item.key && item.title).map(normalizeCatalogTask)
            .map(item => [item.key, item])).values()];
        if (fetchedAt === undefined) {
            try { fetchedAt = JSON.parse(getLocalItem(STORAGE_KEYS.taskCatalog, 'null'))?.fetchedAt; } catch (_) {}
        }
        setLocalItem(STORAGE_KEYS.taskCatalog, JSON.stringify({ day: taskCatalogDay(), entries: taskCatalogMemory, fetchedAt }));
    }

    function cardTitle(card) {
        return (card.innerText || '').split(/\r?\n/).map(line => line.trim())
            .find(line => line && !/^\d{1,2}:\d{2}$/.test(line)) || '';
    }

    function rememberTaskCards(cards) {
        if (!cards.length) return;
        const catalog = getTaskCatalog();
        const before = JSON.stringify(catalog);
        const conflicts = new Set();
        for (const card of cards) {
            const info = readTaskCard(card), title = cardTitle(card);
            if (!title) continue;
            const same = catalog.filter(item => info.id ? taskIdOf(item) === info.id : !info.id && item.title === title);
            const known = same.filter(item => item.taskType === info.type && info.type);
            const matches = known.length ? known : same;
            if (info.conflict || (info.type && !known.length && same.some(item => item.taskType && item.typeSource === 'catalog')) ||
                (!info.type && matches.length > 1)) {
                for (const item of matches) conflicts.add(item);
                if (matches.length) continue;
            }
            // 同名不是身份。没有可核验 ID 的卡片不修改有 ID 的任务状态，也不代点。
            if (!info.id && same.some(item => !item.key.startsWith('title:'))) continue;
            let item = matches.find(entry => !entry.taskType || !info.type || info.type === entry.taskType);
            if (!item) { item = { key: info.id || 'title:' + title, title }; catalog.push(item); }
            if (info.type && !item.taskType) {
                item.taskType = info.type; item.typeSource = info.source;
                item.key = taskRouteKey(info.id, info.type);
            }
            if (info.conflict) conflicts.add(item);
            else if (info.type && info.type === item.taskType) delete item.routeConflict;
            if (!item.routeConflict) item.completed = isItemCompleted(card);
        }
        for (const item of conflicts) item.routeConflict = true;
        if (JSON.stringify(catalog) !== before) saveTaskCatalog(catalog);
    }

    function cardForTask(task, cards) {
        // 对同 ID 的地图/独立课程，不能只按数字选择卡片。
        const candidates = cards.filter(card => {
            const info = readTaskCard(card);
            if (!info.id) return !info.conflict && task.key.startsWith('title:') && cardTitle(card) === task.title;
            return !info.conflict && info.id === taskIdOf(task) &&
                (info.type ? info.type === task.taskType : getTaskCatalog().filter(item => taskIdOf(item) === info.id).length === 1);
        });
        return candidates.length === 1 ? candidates[0] : null;
    }

    // 复用平台已登录的请求客户端，仅查询任务列表，不修改播放器或学习上报。
    function getPlatformTaskClient() {
        let requirePlatform;
        if (!window.webpackChunkwmy_pc?.push) throw new Error('平台任务接口尚未就绪');
        window.webpackChunkwmy_pc.push([[], {}, runtime => { requirePlatform = runtime; }]);
        if (!requirePlatform) throw new Error('平台任务接口尚未就绪');
        return { api: requirePlatform(90025).Z, base: requirePlatform(63601).kT };
    }

    async function loadTaskCatalog(force = false) {
        if (IS_JNFTC) return loadJnTaskCatalog(force);
        const accountEpoch = getLocalItem(ACCOUNT_EPOCH_KEY);
        if (taskCatalogLoading) return taskCatalogLoading;
        try {
            const cache = JSON.parse(getLocalItem(STORAGE_KEYS.taskCatalog, 'null'));
            if (!force && cache?.day === taskCatalogDay() && typeof cache.fetchedAt === 'number' && Date.now() - cache.fetchedAt < 60000) return getTaskCatalog();
        } catch (_) {}
        if (!force && Date.now() - taskCatalogAttemptAt < 60000) return getTaskCatalog();
        taskCatalogAttemptAt = Date.now();
        taskCatalogMessage = '正在读取任务列表...';
        taskCatalogLoading = (async () => {
            let timer;
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            try {
                const { api, base } = getPlatformTaskClient();
                const date = new Date(); date.setHours(0, 0, 0, 0);
                const collect = async () => {
                    const entries = [];
                    let seen = 0;
                    for (let page = 1; page <= 20; page++) {
                        const response = await api.post(base + '/calendar/api/pc/getPage',
                            { date: date.getTime(), pageNo: page, pageSize: 100 }, controller ? { signal: controller.signal } : {});
                        if (String(response?.code) !== '1000' || !Array.isArray(response.data?.records)) throw new Error('任务列表读取失败');
                        const records = response.data.records;
                        for (const item of records) {
                            if ((Number(item.taskType) === 1 || Number(item.taskType) === 2) && typeof item.taskId === 'string') {
                                entries.push({ key: item.taskId, title: String(item.taskName || item.name || '学习地图'), taskType: Number(item.taskType), typeSource: 'catalog' });
                            }
                        }
                        seen += records.length;
                        if (!records.length || seen >= Number(response.data.total || 0)) return entries;
                    }
                    throw new Error('任务列表过多，请在任务中心分批选择');
                };
                const entries = await Promise.race([collect(), new Promise((_, reject) => {
                    timer = setTimeout(() => { controller?.abort(); reject(new Error('任务列表加载超时')); }, 5000);
                })]);
                if (accountEpoch !== getLocalItem(ACCOUNT_EPOCH_KEY) || accountStale) return getTaskCatalog();
                const prior = new Map(getTaskCatalog().map(item => [item.key, item]));
                const fresh = entries.map(normalizeCatalogTask).map(item => {
                    const old = prior.get(item.key);
                    // 列表接口只返回类型，不提供完成证据；同一类型的卡片标记不能被空字段覆盖。
                    return old && old.taskType === item.taskType && old.completed !== undefined ?
                        { ...item, completed: old.completed } : item;
                });
                saveTaskCatalog(fresh, Date.now());
                taskCatalogMessage = entries.length ? '' : '今天暂无学习地图。';
            } catch (error) {
                taskCatalogMessage = `${error.message}；可点击刷新，已有任务仍可选择。`;
            } finally {
                if (timer) clearTimeout(timer);
            }
            return getTaskCatalog();
        })();
        try { return await taskCatalogLoading; } finally { taskCatalogLoading = null; }
    }

    function processedStandaloneScopes() {
        const processed = new Set(getCourseOutcomes().map(value => value.mapId).filter(id => /^courseplay_\d+$/.test(id)));
        // 老版本跨页保留的按课程分组记录；无需枚举本地存储，也不将其视作平台任务完成证明。
        for (const key of getHandledCourses()) {
            const match = /^(courseplay_\d+)::.+$/.exec(key);
            if (match) processed.add(match[1]);
        }
        return processed;
    }

    function getPendingTasks(cards = []) {
        rememberTaskCards(cards);
        const handled = getHandledMaps();
        const catalog = getTaskCatalog();
        // 旧版独立课程已经记录在 courseplay_<id> 命名空间，不代表任务中心已确认完成。
        const processed = processedStandaloneScopes();
        return catalog.filter(task => isTaskKeySelected(task.key, catalog) && !task.completed &&
            !(task.taskType === 2 && processed.has(task.key)) &&
            !handled.includes(task.key) && !(task.key.startsWith('title:') && handled.includes(task.title)));
    }

    function getTaskLoad(key) {
        return Object.entries(getActiveTabs()).filter(([id, tab]) => id !== TAB_ID && tab.mapId === key).length;
    }

    function pickNextTask(tasks, excludedMap = '') {
        return tasks.filter(task => task.key !== excludedMap && Number(getLocalItem('_kme_task_busy_' + task.key, '0')) <= Date.now())
            .sort((a, b) => getTaskLoad(a.key) - getTaskLoad(b.key))[0];
    }

    function enterAssignedTask(task, card) {
        const kind = taskTypeOf(task.taskType), id = taskIdOf(task);
        const source = task.typeSource === 'catalog' ? 'catalog' :
            ['card-link', 'card-type'].includes(task.typeSource) ? task.typeSource : kind ? 'cached-type' : 'unknown';
        const entry = new URL(location.href);
        if (!/\/home\/my\/myTask\/?$/.test(entry.pathname)) return;
        const priorCourse = !kind && (processedStandaloneScopes().has('courseplay_' + id) ||
            (task.key.startsWith('title:') && getCourseOutcomes().some(value => /^courseplay_\d+$/.test(value.mapId) && value.title === task.title)));
        // 原生可点击卡片自身就是入口；此时不推测类型、不构造 URL。已有同号课程处理记录时不重入。
        const nativeOnly = !kind && card && readTaskCard(card).opaque && !priorCourse;
        if ((!kind && !nativeOnly) || task.routeConflict || (!nativeOnly && !/^\d+$/.test(id))) {
            routeDiagnostic('WARN', 'hold', kind, source, task.routeConflict ? 'type-conflict' : priorCourse ? 'ambiguous-processed-course' : 'unverified-entry', priorCourse ? 'verify-on-platform' : 'pending');
            pauseAutomation('任务入口类型未能核实或信息冲突，已暂停。请刷新任务列表，或从平台任务卡手动进入。', true);
            return;
        }
        state.isActionPending = true;
        state.currentTask = task.title;
        if (!registerTabHeartbeat('', '正在进入任务', task.key)) throw new Error('无法保存任务分配，已暂停');
        updateHUD(`进入任务: ${task.title}`, task.title);
        setManagedTimeout(() => {
            if (!isTaskKeySelected(task.key)) { pauseAutomation('任务选择已改变，请重新开始。'); return; }
            if (location.href !== entry.href) {
                pauseAutomation('任务页已变化，取消旧入口操作。');
                return;
            }
            const cards = getTaskCards();
            const current = getPendingTasks(cards).find(item => item.key === task.key);
            if (!current || taskTypeOf(current.taskType) !== kind || current.routeConflict ||
                (card && (card.isConnected === false || cardForTask(current, cards) !== card))) {
                routeDiagnostic('WARN', 'hold', kind, source, 'evidence-changed', 'verify-on-platform');
                pauseAutomation('任务入口或状态已变化，取消旧入口操作。', true);
                return;
            }
            routeDiagnostic('INFO', 'enter', kind, source, card ? 'platform-card' : 'typed-route', 'pending');
            if (card) simulateHumanClick(card);
            else {
                // 即使原来在其他租户，也不使用配置里的硬编码地址拼接。
                entry.pathname = entry.pathname.replace(/my\/myTask\/?$/, (kind === 2 ? 'courseplay/' : 'training/detail/') + id);
                entry.search = ''; entry.hash = '';
                location.href = entry.href;
            }
            waitForPageReady('任务学习入口加载', () =>
                (location.href.includes('/home/training/detail/') && !!getStudyEntryButton()) || isStudyPageReady());
        }, 1000);
    }

    async function spawnTaskWorker() {
        if (!state.enabled || !navigator.locks || typeof window.open !== 'function') return false;
        return navigator.locks.request('_kme_worker_spawn', { ifAvailable: true }, lock => {
            if (!lock || !state.enabled) return false;
            const count = Object.keys(getActiveTabs()).length;
            if (count >= getConcurrencySetting()) return false;
            let pending;
            try { pending = JSON.parse(getLocalItem('_kme_worker_pending', 'null')); } catch (_) {}
            if (pending && pending.until > Date.now() && count <= pending.count) return false;
            setLocalItem('_kme_worker_pending', JSON.stringify({ count, until: Date.now() + 10000 }));
            const opened = window.open(CONFIG.myTaskUrl, '_blank');
            if (!opened) removeLocalItem('_kme_worker_pending');
            return !!opened;
        });
    }

    let taskSelectionRenderKey = '';
    function renderTaskSelection(force = false) {
        const panel = getHUDElement('jinpei-task-selection');
        const list = getHUDElement('jinpei-task-list');
        if (!panel || !list) return;
        panel.style.display = 'block';
        if (location.href.includes('/home/my/myTask')) rememberTaskCards(getTaskCards());
        const tasks = getTaskCatalog();
        getHUDElement('jinpei-task-all').disabled = state.enabled;
        getHUDElement('jinpei-task-clear').disabled = state.enabled;
        const renderKey = JSON.stringify([state.enabled, getTaskSelection(), tasks, taskCatalogMessage]);
        if (!force && renderKey === taskSelectionRenderKey) return;
        taskSelectionRenderKey = renderKey;
        list.textContent = '';
        if (!tasks.length || taskCatalogMessage || (IS_JNFTC && jnFullTaskCatalog === null)) {
            const hint = document.createElement('div');
            hint.textContent = taskCatalogMessage || (IS_JNFTC && jnFullTaskCatalog === null && tasks.length
                ? '当前仅显示本页任务，刷新后可查看完整列表。'
                : '默认全选，展开或点击刷新即可读取任务列表。');
            list.appendChild(hint);
        }
        for (const task of tasks) {
            const label = document.createElement('label');
            label.className = 'jinpei-task-item';
            label.style.cssText = 'display:flex;gap:6px;align-items:center;margin:4px 0;';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'jinpei-checkbox';
            checkbox.checked = isTaskKeySelected(task.key);
            checkbox.disabled = state.enabled;
            const text = document.createElement('span');
            text.style.cssText = 'min-width:0;overflow-wrap:anywhere;';
            text.textContent = task.title;
            label.append(checkbox, text);
            checkbox.addEventListener('change', () => {
                if (state.enabled) return;
                const ids = new Set(tasks.filter(item => isTaskKeySelected(item.key, tasks)).map(item => item.key));
                if (checkbox.checked) ids.add(task.key); else ids.delete(task.key);
                saveTaskSelection({ mode: 'ids', ids: [...ids] });
            });
            list.appendChild(label);
        }
    }

    function getStudyEntryButton() {
        return Array.from(document.querySelectorAll('button, .ant5-btn, [role="button"]'))
            .find(b => /进入学习|继续学习|去学习/.test((b.innerText || '').trim()) && b.offsetParent !== null);
    }

    function isStudyPageReady() {
        if (!/\/home\/(training\/study\/|courseplay\/)/.test(location.href)) return false;
        const video = document.querySelector('video');
        if (!video) return getCourseItems().length > 0;
        return Number.isFinite(video.duration) && video.duration > 0 &&
            (typeof video.readyState !== 'number' || video.readyState >= 2) &&
            getAllSubVideoItems().some(isSubVideoActive);
    }

