# 本地调试环境：独立 Chrome + 油猴 + 本地脚本

本文档说明如何为「神奇海螺」用户脚本搭建一个与日常浏览器完全隔离的调试环境，并在其中安装 Tampermonkey、自动加载本地构建产物、持续调试。

## 前置条件

- Node.js（仓库已有 `package.json`）
- Google Chrome（本机路径：`/usr/bin/google-chrome-stable`）
- 日常 Chrome 中已安装过 Tampermonkey（启动器会复用这份解包副本；也可以后续用 `TM_EXT_DIR` 指定）

## 一键启动

仓库根目录已提供 [dev-chrome.mjs](../dev-chrome.mjs)，默认使用 `.chrome-dev/` 作为配置目录，并打开有界面的 Chrome：

```bash
# 先构建，pc.user.js 是 src/ 的生成产物
npm run build

# 启动调试浏览器
node dev-chrome.mjs --watch

# 直接打开课程页面
node dev-chrome.mjs --watch https://pc.kmelearning.com/jsncxyslhs/home/my/myTask
```

启动成功后终端会输出：

```text
Chrome 调试环境：<仓库>/.chrome-dev（Tampermonkey v5.5.1）
本地脚本已装入油猴：pc.user.js（安装）
监听中：重新构建后自动重装脚本并刷新匹配的页面
按 Ctrl+C 关闭调试浏览器
```

### 开发循环

1. 修改 `src/` 下的模块；
2. 执行 `npm run build`；
3. `--watch` 检测到 `pc.user.js` 变化后，自动重新装入油猴，并刷新与脚本 `@match` 匹配的标签页；
4. 在课程页面直接验证 / 打断点。

## 启动器做了什么

Chrome 137 起移除了 `--load-extension`，因此启动器改用下面的链路自动完成安装，全程无需手动点商店安装：

1. 把日常 Chrome 里的 Tampermonkey 解包副本同步到 `.chrome-dev/extensions/tampermonkey/`；
2. 用 `--remote-debugging-pipe --enable-unsafe-extension-debugging` 启动 Chrome；
3. 通过 CDP `Extensions.loadUnpacked` 挂载油猴（解包扩展只在本次会话生效，所以每次启动都会重新挂载）；
4. 打开 `chrome://extensions`，通过 `chrome.developerPrivate.updateExtensionConfiguration` 自动打开「允许用户脚本」；
5. 启动本地 HTTP 服务提供 `pc.user.js`，打开安装页并自动点击「安装 / 更新 / 重新安装」。

油猴中已保存的脚本和设置会保留在 `.chrome-dev/`，下次启动无需重新安装脚本本体，启动器仍会做一次覆盖式更新，保证用的是最新构建。

### 关于线上更新覆盖

`pc.user.js` 头部带有指向 gh-proxy 的 `@updateURL` / `@downloadURL`。本地服务返回副本时会去掉这两行，避免油猴自动更新用线上版本覆盖你正在调试的代码。

## 常用命令与环境变量

| 变量 | 作用 |
| --- | --- |
| `CHROME_PATH` | 指定 Chrome 可执行文件 |
| `CHROME_DEV_PROFILE` | 指定配置目录（默认当前工作目录下的 `.chrome-dev`） |
| `CHROME_DEV_HEADLESS=1` | 无头启动（仅用于验证，调试请保持有界面） |
| `CHROME_DEV_PORT` | CDP 调试端口，默认 `9222`（可用 `http://127.0.0.1:9222/json/list` 查看标签页） |
| `TM_EXT_DIR` | 指定 Tampermonkey 解包目录，不依赖日常 Chrome |
| `DEV_SCRIPT` | 指定要装入的脚本文件（默认 `pc.user.js`） |

`--watch` 开启文件监听；`--headless` 等价于无头模式；其余参数按 URL 打开。

## 调试技巧

- 断点：`F12 → Sources → Tampermonkey → 神奇海螺`，用 `Ctrl+P` 搜索 `pc.user.js` 后打断点。
- 该脚本会频繁跳转页面，手动断点容易丢失；更稳的做法是在 `src/` 对应模块里写 `debugger;`，重建后复现。
- 播放相关排查：把 [src/02-config.js](../src/02-config.js) 中的 `debugPlayback` 改为 `true`；复现并发/计时问题时同时把 `enableJitter` 改为 `false`。
- 诊断日志：HUD 的「诊断」面板可复制日志，也可以在控制台执行：

  ```js
  JSON.parse(sessionStorage.getItem('_kme_diagnostics'))
  ```

- 请求排查：Network 面板过滤 `SetTime.ashx`（心跳）、`Layer_CourseInfo.aspx`、`MyDutyList.aspx`，勾选 Preserve log / Disable cache。

## 手动方案（不使用启动器）

若只需临时验证，也可以手动搭建：

```bash
# 1. 独立配置目录启动 Chrome
/usr/bin/google-chrome-stable \
  --user-data-dir="$PWD/.chrome-dev" \
  --no-first-run --no-default-browser-check --disable-sync \
  --password-store=basic about:blank
```

1. 在该实例中从 Chrome 应用商店安装 Tampermonkey；
2. 打开 `chrome://extensions`，启用右上角「开发者模式」；
3. 进入 Tampermonkey 详情页，打开「允许用户脚本」；
4. 在油猴管理面板新建脚本，粘贴 `npm run build` 生成的 `pc.user.js`；
5. 或者启动本地服务后从 URL 安装，便于反复更新：

   ```bash
   python3 -m http.server 8777 --bind 127.0.0.1
   ```

   在油猴「实用工具 → Install from URL」填 `http://127.0.0.1:8777/pc.user.js`。

手动方案中扩展会正常持久化，不必每次重新挂载；但也需要自行留意 `@updateURL` 可能带来的覆盖。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 提示「Chrome 立即退出：该配置目录可能已有实例在运行」 | 关闭该 `.chrome-dev` 实例后再启动；启动器会自动清理进程已退出的 `SingletonLock` |
| 提示「油猴没有打开安装确认页」 | 首次启动油猴尚未就绪，重新运行即可；仍失败时检查 `TM_EXT_DIR` 指向的目录是否含 `manifest.json` |
| 脚本安装成功但页面不生效 | 确认「允许用户脚本」已开启；确认当前页面 URL 命中脚本 `@match`（`pc.kmelearning.com` / `jnftc.jnbank.com.cn`）；刷新页面 |
| 想彻底重置调试环境 | 关闭窗口后执行 `rm -rf .chrome-dev`，下次启动会重新创建（登录态也会清空） |
| 想用别处的油猴版本 | 设置 `TM_EXT_DIR` 指向解包目录 |

## 相关文件

- [dev-chrome.mjs](../dev-chrome.mjs)：调试浏览器启动器
- [build.cjs](../build.cjs)：由 `src/` 生成 `pc.js` / `pc.user.js`
- [src/01-header.js](../src/01-header.js)：用户脚本元数据（`@match`、`@version`）
- [src/02-config.js](../src/02-config.js)：运行参数与调试开关
- `.chrome-dev/`：调试浏览器配置目录，已在 `.gitignore` 中忽略，不要提交
