# 酷狗 LX 音源兜底（echomusic-kg-lx-fallback）

为旧版 EchoMusic（`2.3.4-beta.1` 及以上）提供的兜底音源插件：当宿主内置解析（曲库）与云盘都取源失败时（`final-fallback`），在隔离沙箱中运行 **LX Music v2 兼容音源脚本**，尝试为酷狗（`kg`）曲目获取可播放的 http(s) 直链。

- 目标宿主：EchoMusic `>= 2.3.4-beta.1`（不是 EchoMusicNext）
- 触发位置：`final-fallback`，只在宿主全部失败后介入，不影响正常播放
- 音源范围：仅酷狗 `kg`（曲目带 32 位 hex `hash`，且未设置 `source` 或 `source` 为 `kg` / `kugou`）
- 返回结果：`{ url, quality, effect: 'none', sourceKind: 'plugin' }`，失败返回 `null`，不向宿主抛错
- 许可：插件整体 MIT；内置第三方脚本保留各自许可/声明，版权归原作者所有，来源与可用性不保证

## 内置音源（无需导入，可直接切换）

插件内置 **8 个** LX 音源脚本，设置页直接列出并点选切换（同一时间启用一个），默认启用 `jiexiang`：

- **7 个来自 [pdone/lx-music-source](https://github.com/pdone/lx-music-source)** 活跃清单中声明酷狗 `kg` 的源：**全部通过加速链接** `https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/<id>/latest.js` 下载。其中 6 个逐字节原样内置、**未修改**；`jiexiang` 仅将酷狗 `kg` 后端域名 `yy.zddyr.top` 改为同服务的 `yy.kxwa.top`（**1 行差异**，其余原样；2026-12-20 复测：经系统代理访问 `yy.zddyr.top` 报 `ERR_SSL_VERSION_OR_CIPHER_MISMATCH`，`yy.kxwa.top` 直连与经代理均返回直链）。原始链接为 `https://raw.githubusercontent.com/pdone/lx-music-source/main/<id>/latest.js`，每个内置源的 `sourceUrl` 字段即加速链接。
- **1 个沿用的社区源** `wangqi`（不在 pdone 清单中，原样保留）。

| id | 名称 | 版本 | 来源 | kg 声明音质（本插件请求档位） | 许可 / 声明 |
| --- | --- | --- | --- | --- | --- |
| `doubao` | 豆包定制[聚合音源] | 11.11 接口满编版 | pdone `doubao` | 128k / 320k / flac | 未声明（版权归原作者） |
| `fish` | fish_music | 1.10.0 | pdone `fish` | 128k / 320k / flac | 未声明（版权归原作者） |
| `helloworld` | 𝖧౿ᥣᥣ𝗈 Ԝ𝗈𝗋ᥣᑯ | 260925 | pdone `helloworld` | 128k / 320k / flac | 未声明（版权归原作者） |
| `hyw` | HYWmusic_公益版 | v1.3.2 | pdone `hyw` | 128k / 320k / flac / flac24bit | 脚本头部 `@license MIT` |
| `jiexiang`（默认） | 杰翔聚合音源 | 2.4.8 | pdone `jiexiang`（1 行 kg 域名修正） | 128k / 320k | MIT（`@license MIT`，保留许可全文） |
| `xinghai` | 星海音乐源 | v3.2.23 | pdone `xinghai` | 128k / 320k / flac | 脚本头部声明：仅供学习交流，请支持正版 |
| `xinglan` | 星澜聚合音源 (StellarWave) | v4.0.2 | pdone `xinglan` | 128k / 320k / flac | 脚本头部 `@license MIT` |
| `wangqi` | 忘欺音乐库音源 | 1.0.0 | <https://github.com/AyanamiRei-lu/wangqi-lx-source> | 128k / 320k / flac / flac24bit | MIT（仓库 LICENSE，副本 `LICENSE-wangqi.txt`） |

说明：

- **加速地址**：以上 7 个 pdone 源的获取地址统一为 `https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/<id>/latest.js`。若 `gh-proxy.org` 不可用，可按 pdone README 将前缀替换为 `https://gh.llkk.cc/`、`https://github.moeyy.xyz/`、`https://ghproxy.cn/`、`https://gh.api.99988866.xyz/`、`https://ghp.ci/`、`https://ghproxy.net/` 之一；脚本内容本身不含任何 GitHub raw 或加速代理引用。
- **未内置的 pdone 源**：`grass`（野草🌾，仅声明 `kw`）、`huanyin`（幻音音源，仅 `tx/kw/wy/mg`）、`suyin`（溯音音源，仅 `tx/wy/kw/mg`）均**不声明 `kg`**，在本插件仅支持酷狗的范围下无法使用，故未纳入；上游 `archive/` 中的归档源（`ikun`、`sixyin`）被项目明确标注“仅归档、请勿导入”，也未纳入。
- **脚本声明的额外档位不参与请求**：`helloworld` / `xinghai` / `xinglan` 还声明了 `hires` / `atmos` / `master` 等非标准档位；bridge 仅保留 `128k` / `320k` / `flac` / `flac24bit`，本插件不会请求这些额外档位。
- **杰翔聚合音源**：使用 pdone 加速链接发布的最新版 `2.4.8`，仅保留 1 处酷狗 `kg` 后端域名修正（上游 `yy.zddyr.top` → 同服务的 `yy.kxwa.top`；经系统代理访问 `yy.zddyr.top` 会 TLS 握手失败，`yy.kxwa.top` 直连/经代理均可正常返回 320k 直链），其余平台与代码原样。
- **忘欺音乐库音源**：沿用上一版本内置的原仓库固定版本未修改；其原 README 含“仅供学习交流，请勿用于商业用途”声明，仓库以 MIT 许可发布，本插件按仓库 LICENSE 再分发并保留声明。
- **许可说明**：pdone 仓库根目录未提供 LICENSE；各脚本保留原有 `@license` 头部声明（`hyw` / `jiexiang` / `xinglan` 为 MIT，`xinghai` 为“仅供学习交流，请支持正版”），未声明的脚本版权仍归原作者所有。完整来源、SHA-256 与声明见 `THIRD_PARTY_NOTICES.md`。如原作者有异议，可在后续版本中移除对应内置源。
- **全量实测与已移除无效源（2026-12-20）**：对当时内置的 16 个源逐一以免费曲《抱歉》与付费曲《迷人的危险》实测，每首按脚本声明的受支持档位 `flac24bit → flac → 320k → 128k` 逐档取链，并对返回 URL 做 `Range: bytes=0-15` 探测（要求 HTTP 200/206 且音频魔数/类型有效）。保留 8 个在免费曲与付费曲均至少一档可播的源（`doubao` / `fish` / `helloworld` / `hyw` / `jiexiang` / `xinghai` / `xinglan` / `wangqi`；其中 `hyw` 免费曲四档均可播，付费曲 `flac` 可播，其余档位返回的 `fsdg360.tx.kugou.com` 在探测环境存在 TLS 证书域名不匹配）。以下 8 个源判定无效并已从插件中删除（脚本、清单、声明与测试引用一并移除）：`changqing`（仅返回无响应的 `yinyue.haitangw.net`，HTTP 522）、`feichangdao`（所有音源均失败）、`flower`（仅 128k，取链接口 HTTP 404）、`huibq`（后端 HTTP 502/超时）、`juhe`（免费曲可播、付费曲全部档位 `get url failed`）、`qdy`（后端返回 400 `source not supported`）、`qingliang`（免费曲可播、付费曲全部档位无可用链接）、`yuningxi`（免费曲可播、付费曲全部档位失败）。该结果仅代表探测时刻状态，不代表长期可用。
- 社区脚本绑定多平台（wy / qq / kw / mg 等），本插件只调用其酷狗 `kg` 的 `musicUrl`。

### 导入脚本（备用）

设置页保留原有的单槽位导入能力：支持任意 LX Music v2 兼容脚本（需声明 `kg` 音源、`musicUrl` 动作及至少一个受支持音质）。导入前先做语法检查，并在隔离沙箱中校验能否初始化（8 秒超时）；通过后保存为 `imported/script.js` 并自动设为当前音源。导入的脚本读取失败时自动回退默认内置脚本，并在记录中显示原因。

### 音质请求与回退

**不论宿主请求何种音质**（`128` / `320` / `flac` / `high` / `viper_tape` / `viper_clear` / `viper_atmos`），解析时都优先从脚本在 `inited` 中声明的最低受支持档位开始请求以提高成功率，某一档失败后逐档向上重试，直到成功或耗尽总预算（15 秒，单次调用硬超时 12 秒）：

```text
128k → 320k → flac → flac24bit
```

- 仅尝试脚本声明**且**受支持（`128k` / `320k` / `flac` / `flac24bit`）的档位；脚本声明但未在链中的 `hires` / `atmos` / `master` / `24bit` / `192k` 等额外档位不会请求。
- 优先返回最低档 `128k`（加载更快、请求成功率更高）；仅当更低档位失败时才尝试更高档位。失败后按剩余预算继续下一档；若某次调用超时（`LX_CALL_TIMEOUT`）或沙箱失效，则停止继续尝试并重建沙箱。
- 返回的 `quality` 按成功档位映射：`flac24bit → high`、`flac → flac`、`320k → 320`、`128k → 128`。记录中的 `requestedQuality` 保留宿主请求值，`requestedLxQuality` 记录实际成功（或最后尝试）的脚本档位。
- `effect` 始终返回 `'none'`。映射按请求档位计算返回 `quality`，不校验实际音频内容；第三方换源可能返回降级/转码音频、其他平台直链或加密 `.mflac` 文件，音质不保证。

## 安装

将以下文件放入 `%APPDATA%\echo-music\plugins\echomusic-kg-lx-fallback\`（或在工程目录执行 `npm run build` 自动安装）：

- `index.js`（单文件 ESM 入口，包含沙箱桥接层与内置的第三方脚本）
- `manifest.json`
- `icon.svg`
- `README.md`
- `THIRD_PARTY_NOTICES.md`（第三方脚本来源、许可与版权声明）

导入的脚本与记录保存在插件目录 / 插件存储中：

- `imported/script.js`：用户导入的 LX 脚本
- `ctx.storage`：`settings`、`importedScriptMeta`、`recentRecords`

安装只覆盖上述插件自身文件，不会删除 `imported/` 等用户数据；旧版本中已移除的内置源 id（如旧自写源 `builtin` 或未知 id）会回退并写回默认内置源 `jiexiang`。

## 设置页

在「插件管理 → 酷狗 LX 音源兜底 → 设置」中：

- **音源来源**：内置脚本列表（默认为「杰翔聚合音源」，共 8 个第三方脚本，显示名称、版本、作者、许可、大小、来源链接、简介与脚本声明的音质；点「使用此脚本」直接切换，无需导入），以及导入脚本槽位（导入 / 更换 / 移除）。
  - 切换到不同脚本后记录中会显示脚本显示名与 id（如 `杰翔聚合音源（jiexiang）`、`忘欺音乐库音源（wangqi）`）。
  - 切换脚本/导入/移除时销毁旧沙箱，下次解析按新脚本重建。
- **允许第三方换源兜底**（默认开启）：关闭后，沙箱宿主层仅允许访问酷狗官方域名 `*.kugou.com`，**所有**其它主机请求（包括内置脚本初始化时的版本检测/配置拉取，以及社区脚本使用的 `yy.zddyr.top`、`yy.kxwa.top`、`animemusic.bzxhkj.com`、`oiapi.net`、`musicserver.haitangw.cc`、`m-api.ceseet.me`、`23.254.145.153`、`103.79.184.97` 等及导入脚本的任意第三方域名）一律拦截并返回明确错误。关闭该开关时会同时销毁当前沙箱（清除脚本内部可能缓存的第三方解析结果），下次解析按新策略重建；重新开启则即时生效。
- **恢复默认设置**：恢复为「允许第三方换源兜底 + 使用默认内置脚本杰翔聚合音源」，不清除已导入脚本。
- **脚本测试**：使用当前启用的脚本解析测试曲目「抱歉 - 李圣杰」（免费曲目），可选择测试请求音质（128 / 320 / flac / high；实际均优先按脚本声明的最低档起始并逐档向上回退），显示脚本名、结果与耗时。
- **最近解析记录**：最多保留 10 条（成功/失败、脚本来源与显示名、请求与返回音质、耗时、URL 或错误原因、hash），通过运行时订阅实时刷新面板。

## 运行时行为

- **沙箱**：隐藏 iframe + `sandbox="allow-scripts"`（无 `allow-same-origin`，不透明源，无法访问宿主 DOM / Cookie / 存储）+ 内嵌 CSP（`default-src 'none'; connect-src 'none'` 等），脚本无法直接 `fetch` / XHR / WebSocket / 加载外部脚本，网络请求只能通过 `postMessage` RPC 交给宿主，由 `ctx.net.request`（`capabilities.unrestrictedNetwork`）发出；宿主校验 URL 协议（仅 http/https）、方法、请求头与请求体大小。
- **LX API 兼容层**：提供 `lx.EVENT_NAMES`、`lx.version`（`2.0.0`）、`lx.env`（`desktop`）、`lx.currentScriptInfo`、`lx.request`（返回 abort 函数，支持 `method/headers/body/form/formData/timeout`，响应 `statusCode/statusMessage/headers/bytes/raw/body`，JSON 自动解析）、`lx.on('request')`、`lx.send('inited' | 'updateAlert')`、`lx.utils.crypto`（`md5` / `randomBytes` / `aesEncrypt` / `rsaEncrypt`）、`lx.utils.buffer`、`lx.utils.zlib`（`inflate` / `deflate`）。
- **超时与自愈**：脚本初始化超时 5 秒；单次 `musicUrl` 硬超时 12 秒（整体解析预算 15 秒，含逐档降级尝试）；脚本卡死或超时会销毁并重建 iframe，下一次解析重新初始化。失败只记录日志并返回 `null`。
- **去重**：相同 `hash + 宿主请求音质 + 沙箱代次` 的并发解析共享同一个 in-flight Promise；切换脚本或重建沙箱后不会复用旧脚本的 in-flight。
- **清理**：插件停用或卸载时移除 iframe、清理全部定时器、中止未完成的网络请求并拒绝等待中的调用。

## 第三方接口与免责声明

- 内置的 7 个 pdone 源经 `gh-proxy.org` 加速链接从 `pdone/lx-music-source` 活跃清单获取并原样内置（`jiexiang` 仅含上述 1 行 `kg` 后端域名修正）；其脚本内部会请求各自配置的第三方聚合接口（详见 `THIRD_PARTY_NOTICES.md`），插件不控制也不背书这些接口。
- 内置的 `wangqi` 为第三方作者以 MIT 许可公开的脚本，原样内置；其线路来自对第三方客户端的逆向分析并声明“仅供学习交流，请勿用于商业用途”。
- 上述接口均由第三方或其他服务方提供或控制，与插件作者无关，**不保证长期可用、稳定性、音质或合法性**；第三方换源可能返回其他音乐平台的播放地址或经转码、加密的音频文件，插件不对其内容负责。
- 请仅在你所在地区法律法规允许的范围内使用本插件，并遵守相关服务条款；因使用本插件产生的任何后果由使用者自行承担。
- 导入的 LX 脚本来自第三方，可能发起任意网络请求（经宿主 RPC）。请只导入你信任的脚本；关闭「允许第三方换源兜底」仅允许 `*.kugou.com` 请求。

## 开发与构建

```bash
npm install
npm run build            # 构建 dist/ 并安装到 %APPDATA%\echo-music\plugins\echomusic-kg-lx-fallback
node scripts/build.mjs --no-install   # 只构建
node scripts/build.mjs --watch        # 监听 src/ 变化自动构建并安装
npm run test:unit        # 单元测试（内置源清单/哈希、音质链与回退、多源设置兼容、域名拦截）
node test/e2e-run.mjs    # 浏览器 E2E（真实网络 + 本地代理）
node test/live-builtin.mjs free                     # Node vm 真网络实测默认内置脚本（paid / --script=<path> / --builtin=<id>）
node test/live-builtin.mjs --builtin=jiexiang free   # 实测某个内置源脚本文本
node test/live-builtin.mjs --builtin=wangqi free     # 实测社区内置源
```

- `src/builtin-sources.json`：内置脚本清单（id、文件、名称、版本、来源加速链接、许可、声明音质、默认项；默认 `jiexiang`）。
- `src/community/`：内置的第三方 LX 脚本（7 个 pdone 源与 `wangqi`，除 `jiexiang` 含 1 行 `kg` 域名修正外均原样内置未修改）及随附 LICENSE/README 存档（不直接对外安装，打包进 `dist/index.js`）。
- `src/bridge.js`：沙箱内 LX 兼容层（esbuild 打包为 IIFE，依赖 `buffer` / `crypto-js` / `pako` / `node-forge` 全部内联）。
- `src/sandbox-host.js`：隐藏 iframe 宿主与 RPC、CSP、请求校验。
- `src/runtime.js`：多内置源与导入脚本管理、设置兼容、沙箱生命周期、域名拦截、音质回退链、去重、记录。
- `src/index.js`：插件入口（注册 `final-fallback` 解析器、设置面板）。
- `scripts/build.mjs`：用虚拟模块把 bridge base64、内置源清单注入单文件 ESM，并复制 `manifest.json` / `icon.svg` / `README.md` / `THIRD_PARTY_NOTICES.md`。

## MIT License

Copyright (c) 2026 echomusic-kg-lx-fallback contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### 第三方依赖与脚本许可

- 依赖：`buffer`（MIT）、`crypto-js`（MIT）、`pako`（MIT 与 Zlib）、`node-forge`（BSD-3-Clause 与 MIT）。
- 内置第三方脚本：7 个来自 `pdone/lx-music-source`（经 `gh-proxy.org` 加速链接获取并内置，`jiexiang` 含 1 行 `kg` 后端域名修正，其余原样；其中 `hyw` / `jiexiang` / `xinglan` 头部声明 MIT，`xinghai` 声明仅供学习交流，其余未声明许可、版权归原作者）、1 个来自 `wangqi-lx-source`（MIT，Copyright (c) 2026 AyanamiRei-lu）；2026-12-20 全量实测无效的 8 个源（`changqing`、`feichangdao`、`flower`、`huibq`、`juhe`、`qdy`、`qingliang`、`yuningxi`）已移除；完整声明与 SHA-256 见 `THIRD_PARTY_NOTICES.md`。
