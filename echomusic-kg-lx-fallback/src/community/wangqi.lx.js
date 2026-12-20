/**
 * @name 忘欺音乐库音源
 * @description 从忘欺音乐库 11.0 提取的多线路音乐 URL 解析源（网易/酷狗/酷我/QQ/咪咕）
 * @version 1.0.0
 * @author analysis
 * @homepage https://github.com
 */
const { EVENT_NAMES, request, on, send } = globalThis.lx

const QUALITYS = ['128k', '320k', 'flac', 'flac24bit']

const QUALITY_FALLBACK = {
  '128k': ['128k'],
  '320k': ['320k', '128k'],
  flac: ['flac', '320k', '128k'],
  flac24bit: ['flac24bit', 'flac', '320k', '128k'],
}

// ---------- 基础工具 ----------
const httpRequest = (url, options) => new Promise((resolve, reject) => {
  request(url, options, (err, resp) => {
    if (err) return reject(err)
    resolve(resp)
  })
})

const fillTemplate = (tpl, vars) => {
  if (typeof tpl === 'string') {
    return tpl.replace(/\{(\w+)\}/g, (m, k) => {
      const v = vars[k]
      return v === undefined || v === null ? '' : String(v)
    })
  }
  if (Array.isArray(tpl)) return tpl.map(v => fillTemplate(v, vars))
  if (tpl && typeof tpl === 'object') {
    const o = {}
    for (const k of Object.keys(tpl)) o[k] = fillTemplate(tpl[k], vars)
    return o
  }
  return tpl
}

const hasPlaceholder = (obj, name) => {
  const needle = '{' + name + '}'
  if (typeof obj === 'string') return obj.includes(needle)
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) {
      if (hasPlaceholder(obj[k], name)) return true
    }
  }
  return false
}

const getByPath = (obj, path) => {
  if (obj === null || obj === undefined) return undefined
  let cur = obj
  for (const part of String(path).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

const normalizeUrl = (val) => {
  if (typeof val !== 'string') return null
  const s = val.trim()
  if (!s) return null
  if (/^https?:\/\//i.test(s)) return s
  if (/^\/\//.test(s)) return 'https:' + s
  return null
}

// 把 [a, b, c] 中第一个非空且像 URL 的值取出来
const pickUrl = (obj, fields) => {
  if (obj === null || obj === undefined) return null
  const direct = normalizeUrl(obj)
  if (direct) return direct
  if (typeof obj !== 'object') return null
  for (const f of (fields && fields.length ? fields : ['url', 'data.url', 'playUrl'])) {
    const u = normalizeUrl(getByPath(obj, f))
    if (u) return u
  }
  return null
}

const randomString = (len) => {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)]
  return s
}

// 纯 JS base64（用于 zddyr X-Token）
const b64 = (str) => {
  const bytes = []
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    if (c < 0x80) bytes.push(c)
    else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 63))
    else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    out += chars[b0 >> 2]
    out += chars[((b0 & 3) << 4) | (b1 === undefined ? 0 : b1 >> 4)]
    out += b1 === undefined ? '=' : chars[((b1 & 15) << 2) | (b2 === undefined ? 0 : b2 >> 6)]
    out += b2 === undefined ? '=' : chars[b2 & 63]
  }
  return out
}

// ---------- zddyr 线路的 X-Token ----------
let yyDeviceId = ''
let yyToken = ''
let yyTokenTime = 0
const yyBefore = (req) => {
  const now = Date.now()
  if (!yyDeviceId) yyDeviceId = 'lx-online-' + randomString(6) + String(Math.floor(now / 1000))
  if (!yyToken || now - yyTokenTime > 300000) {
    const payload = JSON.stringify({
      device_id: yyDeviceId,
      ip: '0.0.0.0',
      timestamp: Math.floor(now / 1000),
      random: randomString(10),
    })
    yyToken = b64(payload)
    yyTokenTime = now
  }
  req.headers = Object.assign({}, req.headers || {}, {
    'X-Token': yyToken,
    'X-Client': 'YYMusicSource/v1.0.0 (Android)',
  })
  return req
}

// ---------- 各线路定义（按可用性排序，来自 MibaLuaMusic.lua） ----------
const SOURCE_APIS = {
  kw: [
    {
      api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: { source: 'kw', rid: '{id}', level: '{quality}' },
      idField: ['hash', 'songmid', 'rid', 'id'],
      urlField: ['data.url'],
      quality: { atmos: 'atmos', atmos_plus: 'atmos_plus', master: 'master' },
    },
    {
      api: 'http://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_6.6.6.6_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid={id}&br={quality}',
      idField: ['rid', 'hash', 'songId', 'id', 'songmid'],
      urlField: ['data.url'],
      quality: {
        '128k': '128kmp3', '320k': '320kmp3', flac: '2000kflac', flac24bit: '4000kflac',
        hires: '4000kflac', atmos: '20201kmflac', atmos_plus: '20501kmflac', master: '20900kmflac',
      },
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android) AppleWebKit/537.36' },
    },
    {
      // main2.lua 原版直连：返回纯文本 URL
      api: 'https://antiserver.kuwo.cn/anti.s?type=convert_url&rid={id}&format=mp3&response=url',
      idField: ['rid', 'songmid', 'id', 'hash'],
      headers: { 'User-Agent': 'Mozilla/5.0' },
      urlField: [],
    },
  ],
  kg: [
    {
      api: 'http://103.79.184.97/api/music/url?source=kg&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG',
      idField: ['hash', 'songmid', 'id', 'rid'],
      headers: { 'User-Agent': 'Mozilla/5.0', 'X-Card-Key': '6C1F-53W0-GRKI-EVFG' },
      urlField: ['url', 'data.url'],
      quality: { '128k': '128k', '320k': '320k', flac: 'flac' },
    },
    {
      api: 'https://yy.zddyr.top/lx/api/?source=kg&quality={quality}&mainHash={id}',
      idField: ['hash', 'songmid', 'id', 'rid'],
      urlField: ['url'],
      quality: { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires' },
      before: yyBefore,
    },
    {
      api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: { source: 'kg', rid: '{id}', level: '{quality}' },
      idField: ['hash', 'songmid', 'id', 'rid'],
      urlField: ['data.url'],
      quality: {
        '128k': 'standard', '320k': 'exhigh', flac: 'lossless', hires: 'hires', atmos: 'atmos', master: 'clear',
      },
    },
    {
      // main2.lua 原版直连：JSON 里取 url
      api: 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash={id}',
      idField: ['hash', 'songmid', 'id', 'rid'],
      headers: { 'User-Agent': 'Mozilla/5.0' },
      urlField: ['url'],
    },
  ],
  tx: [
    {
      api: 'http://103.79.184.97/api/music/url?source=tx&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG',
      idField: ['songmid', 'id', 'hash'],
      headers: { 'User-Agent': 'Mozilla/5.0', 'X-Card-Key': '6C1F-53W0-GRKI-EVFG' },
      urlField: ['url', 'data.url'],
      quality: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit' },
    },
    {
      api: 'https://yy.zddyr.top/lx/api/?source=tx&songmid={id}&quality={quality}',
      idField: ['songmid', 'id', 'hash'],
      urlField: ['url'],
      quality: { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires' },
      before: yyBefore,
    },
    {
      api: 'https://tang.api.s01s.cn/music_open_api.php?mid={id}',
      idField: ['songmid', 'id', 'hash'],
      quality: {
        '128k': 'song_play_url_standard', '320k': 'song_play_url_hq', flac: 'song_play_url_sq',
        flac24bit: 'song_play_url_pq', atmos: 'song_play_url_pq',
      },
      after: (data) => {
        if (!data || typeof data !== 'object') return null
        for (const f of ['song_play_url_pq', 'song_play_url_sq', 'song_play_url_hq', 'song_play_url_standard', 'song_play_url_fq', 'song_play_url']) {
          const v = data[f]
          if (typeof v === 'string' && v.trim()) return v
        }
        return null
      },
    },
    {
      api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: { source: 'tx', rid: '{id}', level: '{quality}' },
      idField: ['songmid', 'id', 'hash'],
      urlField: ['data.url'],
      quality: {
        '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires', hires: 'hires',
        atmos: '1999', atmos_plus: '2999', master: 'jymaster',
      },
    },
  ],
  wy: [
    {
      api: 'https://c.wwwweb.top/music/url',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'lx-music-desktop/2.10.1' },
      body: { source: 'wy', musicId: '{id}', quality: '{quality}' },
      idField: ['hash', 'songmid'],
      urlField: ['url'],
      quality: {
        '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'hires',
        atmos: 'atmos', master: 'master',
      },
      after: (data) => {
        if (data && data.code === 200 && typeof data.url === 'string' && data.url) return data.url
        return null
      },
    },
    {
      api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: { source: 'wy', rid: '{id}', level: '{quality}' },
      idField: ['songmid', 'id', 'hash'],
      urlField: ['data.url'],
      quality: {
        '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires', hires: 'hires',
        atmos: 'jyeffect', master: 'jymaster',
      },
    },
    {
      api: 'https://yy.zddyr.top/lx/api/?source=wy&songmid={id}&quality={quality}',
      idField: ['hash', 'songmid', 'id'],
      urlField: ['url', 'data.url'],
      quality: { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires' },
      before: yyBefore,
    },
    {
      api: 'https://mcp.nianxinxz.com/share/ceshi/wy.php?id={id}&level={quality}',
      idField: ['hash', 'songmid', 'id'],
      urlField: ['url'],
      quality: {
        '128k': 'standard', '320k': 'exhigh', flac: 'lossless', flac24bit: 'hires', hires: 'hires',
        master: 'jymaster', atmos: 'jyeffect',
      },
      after: (data) => {
        if (data && data.code === 200 && typeof data.url === 'string' && data.url) return data.url
        return null
      },
    },
    {
      api: 'http://103.79.184.97/api/music/url?platform=wy&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG',
      idField: ['songmid', 'songId', 'id', 'hash'],
      headers: { 'User-Agent': 'lx-music-mobile/2.0.0', 'X-Card-Key': '6C1F-53W0-GRKI-EVFG' },
      urlField: ['url', 'data.url', 'data'],
      quality: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit', hires: 'hires' },
    },
    {
      // main2.lua 原版直连（xfabe 代理，直接把该 URL 当作播放地址）
      api: 'https://node.api.xfabe.com/api/wangyi/music?type=mp3&id={id}',
      idField: ['songmid', 'id', 'hash'],
      direct: true,
    },
  ],
  mg: [
    {
      api: 'https://yy.zddyr.top/lx/api/?source=migu&songmid={id}&quality={quality}',
      idField: ['songmid', 'id', 'hash'],
      urlField: ['url', 'data.url'],
      quality: { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires' },
      before: yyBefore,
    },
    {
      api: 'https://oiapi.net/api/MiGu_Music?msg={keyword}&br={quality}&n=1',
      idField: ['songmid', 'id', 'hash'],
      urlField: ['data.url', 'url'],
      quality: { '128k': 'LQ', '320k': 'HQ', flac: 'SQ', hires: 'SQ' },
    },
  ],
}

const SOURCE_NAMES = { kw: '酷我音乐', kg: '酷狗音乐', tx: 'QQ音乐', wy: '网易云音乐', mg: '咪咕音乐' }

// ---------- 执行 ----------
const pickId = (source, api, musicInfo, quality) => {
  for (const field of api.idField || []) {
    let v = musicInfo[field]
    // 酷狗：每种音质对应不同 hash，优先取 types 中匹配音质的那个
    if (source === 'kg' && field === 'hash' && Array.isArray(musicInfo.types)) {
      const hit = musicInfo.types.find(t => t && t.type === quality && t.hash)
      if (hit) v = hit.hash
    }
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim()
  }
  return ''
}

const keywordOf = (musicInfo) => {
  const n = musicInfo.name || musicInfo.songname || ''
  return String(n).trim()
}

const tryApi = async (source, api, musicInfo, quality, deadline) => {
  const q = (api.quality && api.quality[quality]) || quality
  const vars = { id: pickId(source, api, musicInfo, quality), keyword: keywordOf(musicInfo), quality: q }
  if (hasPlaceholder([api.api, api.body, api.headers], 'id') && !vars.id) throw new Error('缺少id字段')
  if (hasPlaceholder([api.api, api.body, api.headers], 'keyword') && !vars.keyword) throw new Error('缺少歌曲名')
  if (Date.now() > deadline) throw new Error('超时')

  let req = {
    url: fillTemplate(api.api, vars),
    method: api.method || 'GET',
    headers: fillTemplate(api.headers, vars),
    body: fillTemplate(api.body, vars),
  }
  if (api.before) req = api.before(req) || req

  // 部分线路本身就是可播放地址（如 xfabe 代理），不需要再请求一次
  if (api.direct) return normalizeUrl(req.url)

  const timeout = Math.max(1, Math.min(8000, deadline - Date.now()))
  const resp = await httpRequest(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    timeout,
  }).catch(err => { throw err })

  let data = resp && resp.body !== undefined ? resp.body : resp
  if (typeof data === 'string') {
    const t = data.trim()
    if (/^https?:\/\//i.test(t)) return normalizeUrl(t)
    try { data = JSON.parse(t) } catch (_) {}
  }
  if (api.after) {
    const r = api.after(data)
    if (r) return normalizeUrl(r) || (typeof r === 'string' ? r : null)
    throw new Error('解析失败')
  }
  return pickUrl(data, api.urlField)
}

const getMusicUrl = async (source, musicInfo, quality) => {
  const apis = SOURCE_APIS[source]
  if (!apis || !apis.length) throw new Error('不支持的音源: ' + source)
  const qualitys = QUALITY_FALLBACK[quality] || [quality]
  const deadline = Date.now() + 20000
  const errors = []
  for (const q of qualitys) {
    for (const api of apis) {
      try {
        const url = await tryApi(source, api, musicInfo, q, deadline)
        if (url) return url
        errors.push('empty')
      } catch (err) {
        errors.push((err && err.message) || String(err))
      }
    }
  }
  throw new Error('全部线路失败: ' + errors.slice(0, 8).join(' | '))
}

on(EVENT_NAMES.request, ({ source, action, info }) => {
  switch (action) {
    case 'musicUrl':
      return getMusicUrl(source, info.musicInfo, info.type).catch(err => {
        console.log(err)
        return Promise.reject(err)
      })
    default:
      return Promise.reject(new Error('不支持的 action: ' + action))
  }
})

const sources = {}
for (const key of Object.keys(SOURCE_APIS)) {
  sources[key] = {
    name: SOURCE_NAMES[key] || key,
    type: 'music',
    actions: ['musicUrl'],
    qualitys: QUALITYS,
  }
}

send(EVENT_NAMES.inited, { openDevTools: false, sources })
