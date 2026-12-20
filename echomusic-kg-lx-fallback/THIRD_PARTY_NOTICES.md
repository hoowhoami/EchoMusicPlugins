# 第三方声明与许可（THIRD-PARTY NOTICES）

本插件（`echomusic-kg-lx-fallback`）整体以 MIT License 发布，版权归 `echomusic-kg-lx-fallback contributors` 所有。

随插件内置分发的第三方 LX Music 音源脚本共 8 个：

- **7 个来自 [pdone/lx-music-source](https://github.com/pdone/lx-music-source)** 活跃清单中声明酷狗 `kg` 的源：全部通过加速链接 `https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/<id>/latest.js` 下载后内置。其中 6 个**逐字节原样内置、未修改**；`jiexiang` 仅将酷狗 `kg` 后端域名 `yy.zddyr.top` 替换为同服务的 `yy.kxwa.top`（1 行差异，其余原样；避免系统代理下 `yy.zddyr.top` 的 TLS 握手失败）。该仓库根目录未提供 LICENSE 文件，各脚本仅保留自身头部声明（若有）。对未声明许可的脚本，版权仍归原作者所有；本插件按公开仓库现状内置供个人学习/测试，若原作者或权利人提出异议，将在后续版本中移除。
- **1 个沿用自上一版本的社区源** `wangqi`：来自 `AyanamiRei-lu/wangqi-lx-source`，以 MIT License 发布，原样内置未修改。

所有第三方脚本的解析接口均由第三方或社区维护，**可用性、稳定性、音质、安全性与合规性不作任何保证**，可能随时变更或失效。本插件仅调用其酷狗（`kg`）`musicUrl`。可在插件设置页切换脚本或关闭第三方换源。

## 1. 来自 pdone/lx-music-source 的内置源（7 个）

统一获取方式（加速地址，`<id>` 为下表标识）：

```text
https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/<id>/latest.js
```

原始地址（供核对）：

```text
https://raw.githubusercontent.com/pdone/lx-music-source/main/<id>/latest.js
```

内置文件均位于 `src/community/<id>.lx.js`（构建时打包进 `dist/index.js`），下表 SHA-256 为内置文件（亦即上述加速链接下载文件）的哈希：

| id / 内置文件 | 脚本内名称与版本 | 作者 | 许可 / 声明 | SHA-256 |
| --- | --- | --- | --- | --- |
| `doubao` / `doubao.lx.js` | 豆包定制[聚合音源] 11.11 接口满编版 | 豆包定制 | 未声明（版权归原作者） | `c630fa29c6f7f1b7edd6b7a17b0e122cae475161d1e055d5082a8a250197f1c2` |
| `fish` / `fish.lx.js` | fish_music 1.10.0 | 大鱼吃小鱼 | 未声明（版权归原作者） | `33c2a263934bf915f091f5c8d0ec5439e3a40b6274727f41f76bb5b806ec271b` |
| `helloworld` / `helloworld.lx.js` | 𝖧౿ᥣᥣ𝗈 Ԝ𝗈𝗋ᥣᑯ 260925 | hello world | 未声明（版权归原作者） | `12d7a289647b4f4ff8b94d4b27d06a55b7ca9b9be6ac89c602cac2052eced723` |
| `hyw` / `hyw.lx.js` | HYWmusic_公益版 v1.3.2 | Ryn | 脚本头部 `@license MIT` | `aed5c0cf66239f76781a68c03958bb940ba0c73b896f52c1a1b80b5c27b3a8ba` |
| `jiexiang` / `jiexiang.lx.js`（默认启用，含 1 行 `kg` 域名修正） | 杰翔聚合音源 2.4.8 | jiexiang（haonanren118）/ 白姬9527（baiji6） | MIT（`@license MIT`；原仓库 LICENSE 副本见 `src/community/LICENSE-jiexiang.txt`） | `004d46ec92f141fa81964877755755a41f8eddede72f1131d2a1eb7633dd06d6` |
| `xinghai` / `xinghai.lx.js` | 星海音乐源 v3.2.23 | 万去了了 / 科学大魔王 | 脚本头部 `@license 仅供学习交流，请支持正版` | `32354bd9c539e15c96cf3c3bbeff862ea446b17097eb40730ed0a14b3f400cee` |
| `xinglan` / `xinglan.lx.js` | 星澜聚合音源 (StellarWave) v4.0.2 | 星澜团队 | 脚本头部 `@license MIT` | `d186346cec8f813dc447bebcc4d5a29a5ad41f62c90102edb196d67cc870eaf2` |

说明：

- 上述脚本均来自 pdone 仓库 README / `CreateLatest.py` 的活跃清单。除 `jiexiang` 外未做任何本地修改；`jiexiang` 基于加速链接发布的最新版 `2.4.8`，仅将酷狗 `kg` 后端域名 `yy.zddyr.top` 替换为同服务的 `yy.kxwa.top`（1 行差异；上游文件 SHA-256 为 `088bb5d6daf0b416c01e90fe6ba011936f141ee90f11fe7aed0fd3c5b00ef563`，其余平台仍使用 `yy.zddyr.top`）。
- 脚本内自带的 `@description` / 注释里的 QQ 群、公众号、交流群、更新地址等均属原作者内容，与本插件无关；插件不会主动访问这些联系方式。
- 未纳入的 pdone 源：`grass`、`huanyin`、`suyin`（均不声明 `kg`，本插件仅支持酷狗）；`archive/` 中的 `ikun`、`sixyin`（上游标注仅归档、请勿导入）。

### 1.1 脚本头部声明 MIT 的源（`hyw` / `xinglan` / `jiexiang`）

`hyw`、`xinglan` 在脚本头部以 `@license MIT` 声明 MIT 许可，版权归各自作者所有；`jiexiang` 头部同样声明 `@license MIT`，其上游仓库（<https://github.com/haonanren118/jiexiang-Music-Source>）LICENSE 副本见 `src/community/LICENSE-jiexiang.txt`，版权声明为：

```text
MIT License

Copyright (c) 2026 baiji6
Copyright (c) 2026 jiexiang (https://github.com/haonanren118/jiexiang-Music-Source)
```

MIT 许可全文（适用于上述声明 MIT 的脚本，`Copyright (c)` 年份与持有人以各脚本作者/上游仓库为准）：

```text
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
```

### 1.2 星海音乐源（`xinghai`）

脚本头部原文声明 `@license 仅供学习交流，请支持正版`，未授予商业用途或再分发许可；本插件按 pdone 仓库公开现状原样内置，版权归原作者万去了了 / 科学大魔王所有。如权利人要求，将在后续版本中移除。

### 1.3 未声明许可的脚本

`doubao`、`fish`、`helloworld` 的脚本文本中未包含版权许可条款（部分脚本含“禁止批量下载”等使用要求）。其版权归各原作者所有；本插件仅按 pdone 公开仓库现状原样内置，不主张对这些脚本的任何权利。如原作者或权利人提出异议，将在后续版本中移除对应内置源。

### 1.4 2026-12-20 全量实测后移除的无效源（8 个）

2026-12-20 对当时内置的 16 个源逐一实测：免费曲《抱歉》（hash `8A0794091A68D5281ABD1A1E52BFBD43`）与付费曲《迷人的危险》（hash `0F666EF632DB9404308219BE5AAE43B4`）分别按脚本声明的受支持档位 `flac24bit → flac → 320k → 128k` 逐档取链，并对返回 URL 做 `Range: bytes=0-15` 探测（HTTP 200/206 且音频魔数/类型有效）。以下源因免费曲或付费曲无法获得可播直链，已从插件中移除（脚本、清单、声明与测试引用一并删除）：

| 已移除 id | 移除原因 |
| --- | --- |
| `changqing` | 仅返回无响应的 `yinyue.haitangw.net` 取链地址（HTTP 522），免费曲与付费曲均超时 |
| `feichangdao` | 免费曲与付费曲所有档位均返回“所有音源均失败” |
| `flower` | 仅声明 128k，取链接口 `97.64.37.235` 返回 HTTP 404 |
| `huibq` | 后端 `lxmusicapi.onrender.com` 返回 HTTP 502 / 超时，无法取链 |
| `juhe` | 免费曲可播，但付费曲所有档位均 `get url failed` |
| `qdy` | 后端 `music-api.gdstudio.xyz` 返回 400 `source not supported`，免费曲与付费曲均失败 |
| `qingliang` | 免费曲可播，但付费曲所有档位均未找到可播链接（含 HTTP 410） |
| `yuningxi` | 免费曲可播，但付费曲所有档位均提示“酷狗接口未获取到有效播放链接” |

保留的 `hyw` 在免费曲四档均可播，付费曲 `flac` 可播；其付费曲 `flac24bit` / `320k` / `128k` 返回的 `fsdg360.tx.kugou.com` 在探测环境存在 TLS 证书域名不匹配，但仍满足“至少一档可播”。该结果仅代表探测时刻状态，不代表长期可用。

## 2. 忘欺音乐库音源（内置 id：`wangqi`，v1.0.0）

- 内置文件：`src/community/wangqi.lx.js`（由 `wangqi-lx-source.js` 原样复制，**未修改**）
- 来源仓库：<https://github.com/AyanamiRei-lu/wangqi-lx-source>
- 固定版本：提交 `a5a4b00ba5176e96afe207e24b7d97e10ba24782`（2026-12-17）
- 作者：analysis / AyanamiRei-lu
- 许可：MIT License（仓库根目录 `LICENSE`，副本见 `src/community/LICENSE-wangqi.txt`；脚本头部无 `@license`，以仓库 LICENSE 为准）
- SHA-256（脚本）：`e83c78c624377484fedd2e107f16adac24dded996befe1bf2802aa3cf7481634`
- 说明：原 README 说明其线路来自对「忘欺音乐库 11.0」客户端的逆向分析并声明“仅供学习交流，请勿用于商业用途”；仓库同时以 MIT License 发布，本插件按仓库 LICENSE 再分发并保留声明。如原作者有异议，可在后续版本中移除该内置源。本插件仅调用其酷狗（`kg`）`musicUrl`，声明 `128k` / `320k` / `flac` / `flac24bit`。

### 原许可与版权声明

```text
MIT License

Copyright (c) 2026 AyanamiRei-lu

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
```

## 3. 第三方网络接口

内置脚本在运行时经宿主 `ctx.net.request` 访问各脚本配置的第三方接口（具体路径与主机以对应脚本版本为准；以下为探测时观察到的部分主机）：

- 酷狗相关域名：`*.kugou.com`（含 `wwwapi.kugou.com`、`gateway.kugou.com`、`m.kugou.com`、`fsandroid.tx.kugou.com`、`sharefs.kugou.com`、`fsdg360.hw.kugou.com` 等）
- `doubao`：`oiapi.net` 等聚合接口
- `fish`：`m-api.ceseet.me`（版本检测）、`musicapi.haitangw.net`
- `helloworld`：`103.79.184.97`、`yy.zddyr.top`
- `hyw`：`23.254.145.153`
- `jiexiang`：`yy.kxwa.top`（`kg` 后端，1 行域名修正）、`yy.zddyr.top`（`wy` / `mg` 后端，上游原值）、`animemusic.bzxhkj.com`、`oiapi.net`
- `xinghai`：`yy.kxwa.top` / `yy.zddyr.top` 等星海服务
- `xinglan`：`musicserver.haitangw.cc`、`103.79.184.97`
- `wangqi`：`103.79.184.97`、`m.kugou.com`、`musicserver.haitangw.cc`、`yy.zddyr.top`、`oiapi.net` 等

这些接口均由第三方提供或控制，与插件作者无关；插件不保证其长期可用、稳定性、音质、安全性或合法性。在设置页关闭“允许第三方换源兜底”后，沙箱层仅允许访问 `*.kugou.com`，其余主机请求一律拦截。

## 4. 未内置的参考脚本

- pdone/lx-music-source 中不声明 `kg` 的 `grass`、`huanyin`、`suyin`，以及上游标注仅归档、请勿导入的 `archive/`（`ikun`、`sixyin`）均未内置。
- 其他调研过但**未内置**的脚本：`baiji6/molanyinyueyuan`（MIT，为杰翔上游；脚本经混淆且含远程校验）、`xzh767/lxmusic-source-all` 中的聚合脚本（header 声称 MIT，但衍生自 GPL-3.0 与无许可项目，再分发许可存疑）、`cdyUuu/lx-music-xinghai-source` 等（无明确再分发许可）。

## 5. 运行依赖

- `buffer`（MIT）、`crypto-js`（MIT）、`pako`（MIT 与 Zlib）、`node-forge`（BSD-3-Clause 与 MIT）
- 以上依赖均被打包内联进 `dist/index.js`。
