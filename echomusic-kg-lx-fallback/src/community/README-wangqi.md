# 忘欺音乐库音源（LX Music 自定义源）

> 在忘欺音乐库提取的音源，感谢忘欺让我们用上了免费的音源。

从「忘欺音乐库 11.0」中提取出来的多平台音乐解析源，适配 [LX Music](https://github.com/lyswhut/lx-music-desktop) 的自定义源接口（桌面版 / 移动版）。

> 仅供学习交流，请勿用于商业用途，接口随时可能失效。

## 支持平台

| 源 key | 平台 | 音质 |
| --- | --- | --- |
| `wy` | 网易云音乐 | 128k / 320k / flac / flac24bit |
| `kg` | 酷狗音乐 | 128k / 320k / flac / flac24bit |
| `kw` | 酷我音乐 | 128k / 320k / flac / flac24bit |
| `tx` | QQ 音乐 | 128k / 320k / flac / flac24bit |
| `mg` | 咪咕音乐 | 128k / 320k / flac / flac24bit |

## 安装

1. 打开 LX Music → **设置 → 自定义源**（或"音源管理"）；
2. 导入 `wangqi-lx-source.js`；
3. 在 LX Music 里选择对应平台，播放时会走本源的 `musicUrl` 接口。

## 特性

- 每个平台内置多条线路，失败自动回退到下一条；
- 请求音质不可用时自动降级（flac24bit → flac → 320k → 128k）；
- 支持 `zddyr` 线路的 `X-Token` 签名（`X-Client: YYMusicSource/v1.0.0 (Android)`，token 为 base64 JSON，5 分钟缓存）；
- 保留原 App 中的直连兜底（`antiserver.kuwo.cn`、`m.kugou.com`、`node.api.xfabe.com`）；
- 纯 JavaScript，无额外依赖，使用 LX Music 的 `globalThis.lx.request` 发请求。

## 实现来源

- 线路与参数来自对「忘欺音乐库 11.0」的逆向分析（`MibaLuaMusic.lua`、`main2.lua` 中 `getMusicUrl`）；
- 只实现了 LX Music 自定义源允许的 `musicUrl` 动作（LX 的自定义源规范中，非 `local` 源只支持 `musicUrl`）；
- 原 App 中的汽水音乐 / 抖音 / 快手音源无法映射为 LX 的 5 个源 key，因此未包含。

## 已知问题

- 第三方线路可能随时失效（有的已返回 410 / 502 / 需要 App 签名），脚本会继续尝试后面的线路；
- 部分线路需要原 App 的客户端签名（如 `haitangw` 的 ticket），本脚本无法生成，会直接跳过；
- 接口中的 key / 请求头来自原 App，若服务方要求下架或失效，会移除对应线路。

## 免责声明

本项目与「忘欺音乐库」原作者及任何音乐平台均无关联。所有音频、歌词、封面等内容版权归各平台与原作者所有，本项目只做接口适配。请勿将本项目用于商业用途或大规模抓取；请支持正版音乐。

## License

MIT
