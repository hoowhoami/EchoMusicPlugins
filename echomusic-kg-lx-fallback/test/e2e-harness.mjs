/**
 * 浏览器端 E2E 测试：直接加载 dist/index.js，在真实 Chromium（Edge headless）中验证
 * 隐藏 iframe 沙箱、CSP、postMessage RPC、内置/导入脚本、设置页交互、持久化与异常脚本处理。
 *
 * 由 test/e2e-run.mjs 通过本地 HTTP 服务提供 /plugin.js、/harness.js、/proxy、/stats。
 */
import { activate, deactivate } from '/plugin.js'

const results = []
const pageErrors = Array.isArray(window.__pageErrors) ? window.__pageErrors : []
window.__e2e = { done: false, results, pageErrors }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const assert = (condition, message) => {
  if (!condition) throw new Error(message || '断言失败')
}
const waitFor = async (fn, options) => {
  const opts = options || {}
  const timeout = opts.timeout || 15000
  const interval = opts.interval || 100
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = await fn()
    if (value) return value
    await sleep(interval)
  }
  throw new Error('等待超时：' + (opts.label || 'condition'))
}

let testCount = 0
const test = async (name, fn) => {
  testCount++
  const started = performance.now()
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail: detail === undefined ? '' : String(detail), ms: Math.round(performance.now() - started) })
  } catch (err) {
    results.push({
      name,
      ok: false,
      error: err && err.stack ? err.stack : String(err),
      ms: Math.round(performance.now() - started),
    })
  }
  window.__e2e.results = results
}

// ==================== 测试曲目 ====================

const FREE_TRACK = {
  id: '32152640',
  hash: '8A0794091A68D5281ABD1A1E52BFBD43',
  name: '抱歉',
  title: '李圣杰 - 抱歉',
  artist: '李圣杰',
  artists: [{ id: '1599', name: '李圣杰' }],
  albumName: '原谅我没有说',
  album: '原谅我没有说',
  albumId: '972698',
  albumAudioId: '32152640',
  mixSongId: '32152640',
  duration: 245.577,
  payType: 0,
  privilege: 0,
  relateGoods: [
    { quality: '128', hash: '8A0794091A68D5281ABD1A1E52BFBD43', status: 1, payType: 0, privilege: 0, goodsType: 'audio' },
    { quality: '320', hash: '5E072F473766F5FACE663E13156885AA', status: 1, payType: 0, privilege: 0, goodsType: 'audio' },
    { quality: 'flac', hash: '11B9D652CD13177B8C42169E7B74B6A4', status: 1, payType: 0, privilege: 0, goodsType: 'audio' },
  ],
}

const PAID_TRACK = {
  id: '64568847',
  hash: '0F666EF632DB9404308219BE5AAE43B4',
  name: '迷人的危险',
  title: 'Dance Flow - 迷人的危险',
  artist: 'Dance Flow',
  artists: [{ id: '7541', name: 'Dance Flow' }],
  albumName: 'df 1',
  album: 'df 1',
  albumId: '551560',
  albumAudioId: '64568847',
  mixSongId: '64568847',
  duration: 206.053,
  payType: 3,
  privilege: 10,
  relateGoods: [
    { quality: '128', hash: '0F666EF632DB9404308219BE5AAE43B4', status: 0, payType: 3, privilege: 10, goodsType: 'audio' },
    { quality: '320', hash: '217C9604E462C5A2015E809F3D934081', status: 0, payType: 3, privilege: 10, goodsType: 'audio' },
    { quality: 'flac', hash: 'C815EDF7DA25B0C4770F4167C6884FC0', status: 0, payType: 3, privilege: 10, goodsType: 'audio' },
  ],
}

// ==================== 浏览器侧 ctx 模拟 ====================

const toBase64 = (bytes) => {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}
const fromBase64 = (text) => {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
const bytesOf = (data) => {
  if (data === undefined || data === null) return new Uint8Array(0)
  if (typeof data === 'string') return new TextEncoder().encode(data)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return new TextEncoder().encode(JSON.stringify(data))
}

const proxyRequest = async (options) => {
  const bodyBase64 = options.body === undefined ? '' : toBase64(bytesOf(options.body))
  const response = await fetch('/proxy', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: options.signal,
    body: JSON.stringify({
      url: options.url,
      method: options.method || 'GET',
      headers: options.headers || {},
      bodyBase64,
      timeoutMs: options.timeoutMs,
      maxResponseBytes: options.maxResponseBytes,
    }),
  })
  const payload = await response.json()
  if (!payload || payload.ok !== true) {
    const info = payload && payload.error ? payload.error : {}
    const error = new Error(info.message || '代理请求失败')
    if (info.name) error.name = info.name
    if (info.code) error.code = info.code
    throw error
  }
  const bytes = fromBase64(payload.bodyBase64 || '')
  return {
    url: payload.url,
    status: payload.status,
    statusText: payload.statusText,
    headers: payload.headers || {},
    data: bytes.buffer,
  }
}

const getStats = async () => {
  const response = await fetch('/stats')
  return response.json()
}

const BUTTON = { __component: 'Button' }
const SWITCH = { __component: 'Switch' }
const SELECT = { __component: 'Select' }

const createEnvironment = (shared) => {
  const env = {
    shared,
    storage: shared.storage,
    pluginFiles: shared.pluginFiles,
    externalFiles: shared.externalFiles,
    toasts: [],
    registered: [],
    settingsDefinition: null,
    nextImportPath: '',
    ctx: null,
  }
  const clone = (value) => (value === undefined ? undefined : structuredClone(value))
  const h = (type, props, children) => ({ type, props: props || {}, children })
  const vue = {
    h,
    reactive: (value) => value,
    defineComponent: (options) => options,
    defineAsyncComponent: (component) => component,
    onMounted: (fn) => {
      try { fn() } catch (err) { /* 忽略 */ }
    },
  }

  const ctx = {
    id: 'echomusic-kg-lx-fallback',
    electron: {
      plugins: {
        async getDirectory() {
          return 'C:\\fake\\plugins'
        },
      },
    },
    storage: {
      async get(key) {
        await Promise.resolve()
        return env.storage.has(key) ? clone(env.storage.get(key)) : null
      },
      async set(key, value) {
        await Promise.resolve()
        env.storage.set(key, clone(value))
        return clone(value)
      },
      async delete(key) {
        await Promise.resolve()
        return env.storage.delete(key)
      },
    },
    fs: {
      async readTextFile(filePath, options) {
        await Promise.resolve()
        shared.readPaths.push(String(filePath))
        // 真实宿主对相对路径按进程工作目录解析，插件会传入插件目录内的绝对路径或 imported/script.js
        const normalized = String(filePath).replace(/\\/g, '/')
        const pluginPrefix = 'c:/fake/plugins/echomusic-kg-lx-fallback/'
        let key = normalized
        if (normalized.toLowerCase().startsWith(pluginPrefix)) key = normalized.slice(pluginPrefix.length)
        let source = env.externalFiles.has(filePath) ? env.externalFiles.get(filePath) : undefined
        if (typeof source !== 'string') source = env.pluginFiles.get(key)
        if (typeof source !== 'string') return { ok: false, error: 'ENOENT: ' + filePath }
        const bytes = new TextEncoder().encode(source)
        const maxBytes = options && Number.isFinite(options.maxBytes) ? options.maxBytes : 1024 * 1024
        const truncated = bytes.length > maxBytes
        return {
          ok: true,
          name: String(filePath).split(/[\\/]/).pop(),
          path: filePath,
          size: bytes.length,
          bytesRead: Math.min(bytes.length, maxBytes),
          truncated,
          content: truncated ? new TextDecoder().decode(bytes.subarray(0, maxBytes)) : source,
        }
      },
      async writeFile(filePath, data, options) {
        await Promise.resolve()
        const normalized = String(filePath).replace(/\\/g, '/').replace(/^C:\/fake\/plugins\/echomusic-kg-lx-fallback\//i, '')
        if (env.pluginFiles.has(normalized) && !(options && options.overwrite)) {
          return { ok: false, error: 'EEXIST' }
        }
        const text = typeof data === 'string' ? data : new TextDecoder().decode(bytesOf(data))
        env.pluginFiles.set(normalized, text)
        return { ok: true, name: String(normalized).split('/').pop(), path: normalized, size: new TextEncoder().encode(text).length }
      },
      async deleteFile(filePath) {
        await Promise.resolve()
        const normalized = String(filePath).replace(/\\/g, '/').replace(/^C:\/fake\/plugins\/echomusic-kg-lx-fallback\//i, '')
        const existed = env.pluginFiles.delete(normalized)
        return { ok: true, name: String(normalized).split('/').pop(), existed }
      },
    },
    dialog: {
      async selectFiles() {
        await Promise.resolve()
        return env.nextImportPath ? { canceled: false, paths: [env.nextImportPath] } : { canceled: true, paths: [] }
      },
      async selectDirectory() {
        return { canceled: true, paths: [] }
      },
    },
    toast: {
      info: (message) => env.toasts.push(['info', String(message)]),
      success: (message) => env.toasts.push(['success', String(message)]),
      warning: (message) => env.toasts.push(['warning', String(message)]),
      danger: (message) => env.toasts.push(['danger', String(message)]),
    },
    vue,
    ui: {
      components: { Button: BUTTON, Switch: SWITCH, Select: SELECT },
      settings: {
        define(definition) {
          env.settingsDefinition = definition
          return () => { env.settingsDefinition = null }
        },
      },
    },
    player: {
      audioSource: {
        register(options) {
          env.registered.push(options)
          return () => {
            const index = env.registered.indexOf(options)
            if (index >= 0) env.registered.splice(index, 1)
          }
        },
      },
    },
    net: { request: (options) => proxyRequest(options) },
  }
  env.ctx = ctx
  return env
}

// ==================== 设置面板（模拟 Vue h） ====================

const walk = (node, visit) => {
  if (!node) return
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  const children = node.children
  if (Array.isArray(children)) {
    for (const item of children) walk(item, visit)
  } else if (children && typeof children === 'object' && Object.prototype.hasOwnProperty.call(children, 'type') && Object.prototype.hasOwnProperty.call(children, 'props')) {
    walk(children, visit)
  } else if (children && typeof children === 'object') {
    for (const key of Object.keys(children)) {
      const value = children[key]
      if (typeof value === 'function') {
        try { walk(value(), visit) } catch (err) { /* 忽略插槽异常 */ }
      } else {
        walk(value, visit)
      }
    }
  }
}

const collectText = (node) => {
  let out = ''
  walk(node, (item) => {
    const children = item.children
    if (typeof children === 'string') out += children
    if (Array.isArray(children)) {
      for (const child of children) if (typeof child === 'string') out += child
    }
    if (children && typeof children === 'object' && typeof children.default === 'function') {
      try {
        const value = children.default()
        if (typeof value === 'string') out += value
        else if (Array.isArray(value)) for (const part of value) if (typeof part === 'string') out += part
      } catch (err) { /* 忽略 */ }
    }
  })
  return out
}

const findNodes = (tree, type) => {
  const out = []
  walk(tree, (node) => {
    if (node.type === type) out.push(node)
  })
  return out
}

const findButton = (tree, matcher) => {
  const buttons = findNodes(tree, BUTTON)
  return buttons.find((node) => {
    const text = collectText(node)
    return matcher instanceof RegExp ? matcher.test(text) : text.includes(matcher)
  })
}

const mountPanel = (env) => {
  assert(env.settingsDefinition && env.settingsDefinition.component, '设置页未注册')
  const component = env.settingsDefinition.component
  const setupResult = component.setup()
  const render = typeof setupResult === 'function' ? setupResult : setupResult && setupResult.render
  assert(typeof render === 'function', '设置组件未返回 render 函数')
  return {
    env,
    render,
    text: () => collectText(render()),
    clickInSource: async (sourceId, matcher) => {
      const scopes = findNodes(render(), 'div').filter((node) => node.props && node.props['data-source-id'] === sourceId)
      assert(scopes.length === 1, '找不到脚本卡片 ' + sourceId + '（匹配 ' + scopes.length + '）')
      const button = findButton(scopes[0], matcher)
      assert(button, '卡片 ' + sourceId + ' 中找不到按钮 ' + String(matcher))
      assert(!(button.props && button.props.disabled), '按钮被禁用：' + String(matcher))
      await button.props.onClick()
    },
    buttons: () => findNodes(render(), BUTTON),
    switch: () => findNodes(render(), SWITCH)[0] || null,
    selects: () => findNodes(render(), SELECT),
    click: async (matcher) => {
      const button = findButton(render(), matcher)
      assert(button, '找不到按钮 ' + String(matcher) + '；当前文本：' + collectText(render()).slice(0, 500))
      assert(!(button.props && button.props.disabled), '按钮被禁用：' + String(matcher))
      await button.props.onClick()
    },
  }
}

const getRecords = async (env) => {
  await sleep(80)
  const records = env.storage.get('recentRecords')
  return Array.isArray(records) ? records : []
}

const resolveTrack = (env, track, quality) => {
  const resolver = env.registered[0]
  assert(resolver, '没有已注册的解析器')
  return resolver.resolve({ track, quality, effect: 'none', forceReload: false, position: 'final-fallback' })
}

const importViaPanel = async (panel, fileName, scriptText) => {
  const filePath = 'C:\\fake\\' + fileName
  panel.env.nextImportPath = filePath
  panel.env.externalFiles.set(filePath, scriptText)
  await panel.click(/导入 LX 脚本|更换脚本/)
}

const removeImportedViaPanel = async (panel) => {
  const text = panel.text()
  if (!/移除/.test(text)) return
  await panel.click('移除')
}

// ==================== 测试脚本 ====================

const scriptHeader = (name, qualitys) =>
  "const { EVENT_NAMES, on, send } = globalThis.lx\n" +
  "send(EVENT_NAMES.inited, { sources: { kg: { name: " + JSON.stringify(name) + ", type: 'music', actions: ['musicUrl'], qualitys: " + JSON.stringify(qualitys) + " } } })\n"

const CSP_SCRIPT =
  "const { EVENT_NAMES, on, send } = globalThis.lx\n" +
  "let parentAccess = 'yes'\n" +
  "try { void window.parent.document.title } catch (e) { parentAccess = 'no' }\n" +
  "const fetchProbe = fetch('https://www.kugou.com/', { mode: 'no-cors' }).then(() => 'allowed').catch(() => 'blocked')\n" +
  "on(EVENT_NAMES.request, () => fetchProbe.then((status) => 'https://example.com/' + parentAccess + '-' + status + '.mp3'))\n" +
  "send(EVENT_NAMES.inited, { sources: { kg: { name: 'CSP 测试脚本', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } })\n"

const DUPLICATE_INITED_SCRIPT =
  scriptHeader('重复 inited', ['128k']) +
  "send(EVENT_NAMES.inited, { sources: { kg: { name: '重复 inited', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } })\n" +
  "on(EVENT_NAMES.request, () => 'https://example.com/duplicate-inited.mp3')\n"

const NO_HANDLER_SCRIPT = scriptHeader('未注册 handler', ['128k'])

const BAD_URL_SCRIPT =
  scriptHeader('非 http URL', ['128k']) +
  "on(EVENT_NAMES.request, () => 'ftp://example.com/not-http.mp3')\n"

const LONG_URL_SCRIPT =
  scriptHeader('超长 URL', ['128k']) +
  "on(EVENT_NAMES.request, () => 'https://example.com/' + 'a'.repeat(2100) + '.mp3')\n"

const NEVER_RESOLVE_SCRIPT =
  scriptHeader('永不 resolve', ['128k']) +
  "on(EVENT_NAMES.request, () => new Promise(() => {}))\n"

const GOOD_SCRIPT =
  scriptHeader('自定义测试脚本', ['128k', '320k']) +
  "on(EVENT_NAMES.request, ({ source, action, info }) => {\n" +
  "  if (source !== 'kg' || action !== 'musicUrl') return Promise.reject(new Error('unsupported'))\n" +
  "  return 'https://example.com/fake-' + info.type + '.mp3?hash=' + info.musicInfo.hash\n" +
  "})\n"

const HANG_SCRIPT =
  scriptHeader('挂起请求', ['128k']) +
  "on(EVENT_NAMES.request, () => new Promise(() => {\n" +
  "  lx.request('https://hang.test/slow', { method: 'GET', timeout: 30000 }, () => {})\n" +
  "}))\n"

// ==================== 主流程 ====================

const main = async () => {
  const shared = {
    storage: new Map(),
    pluginFiles: new Map(),
    externalFiles: new Map(),
    readPaths: [],
  }

  let env = createEnvironment(shared)
  let panel = null

  await test('activate 注册 final-fallback 解析器并匹配酷狗曲目', async () => {
    await activate(env.ctx)
    assert(env.registered.length === 1, '解析器数量：' + env.registered.length)
    const resolver = env.registered[0]
    assert(resolver.id === 'kg-lx-fallback', 'id=' + resolver.id)
    assert(resolver.position === 'final-fallback', 'position=' + resolver.position)
    assert(resolver.order === 100, 'order=' + resolver.order)
    assert(await resolver.match({ track: FREE_TRACK }) === true, '免费酷狗曲目应匹配')
    assert(await resolver.match({ track: Object.assign({}, FREE_TRACK, { source: 'cloud' }) }) === false, '云盘曲目不应匹配')
    assert(await resolver.match({ track: Object.assign({}, FREE_TRACK, { hash: '' }) }) === false, '无 hash 不应匹配')
    assert(await resolver.match({ track: Object.assign({}, FREE_TRACK, { source: 'webdav' }) }) === false, 'webdav 不应匹配')
    return 'id/position/order/match 均正确'
  })

  panel = mountPanel(env)

  await test('设置页默认状态与持久化字段', async () => {
    const text = panel.text()
    assert(/杰翔聚合音源/.test(text), '未显示默认内置源 杰翔聚合音源')
    assert(/忘欺音乐库音源/.test(text), '未显示社区内置源 忘欺音乐库音源')
    assert(/豆包定制\[聚合音源\]/.test(text), '未显示 pdone 内置源 豆包定制')
    assert(/HYWmusic_公益版/.test(text), '未显示 pdone 内置源 HYWmusic')
    assert(/v2\.4\.8/.test(text), '未显示杰翔脚本版本')
    assert(/社区第三方脚本/.test(text), '未标注社区第三方脚本')
    assert(!/LX Music 官方脚本|LX Music 官方音源|插件自写|内置精简脚本/.test(text), '不应再出现官方源或自写脚本')
    assert(/当前使用/.test(text), '未显示当前使用')
    const tree = panel.render()
    const cardText = (id) => {
      const scope = findNodes(tree, 'div').find((node) => node.props && node.props['data-source-id'] === id)
      assert(scope, '找不到内置源卡片：' + id)
      return collectText(scope)
    }
    const builtinCards = findNodes(tree, 'div').filter((node) => node.props && node.props['data-builtin-id'])
    assert(builtinCards.length === 8, '内置源卡片数量应为 8，实际 ' + builtinCards.length)
    assert(!builtinCards.some((node) => node.props['data-builtin-id'] === 'official'), '不应再有 official 卡片')
    assert(/当前使用/.test(cardText('jiexiang')), '默认应使用杰翔聚合音源')
    assert(!/当前使用/.test(cardText('wangqi')), '忘欺不应为默认')
    assert(!/当前使用/.test(cardText('doubao')), '豆包不应为默认')
    assert(text.includes('来源：https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/jiexiang/latest.js'), '未显示杰翔加速来源链接')
    assert(text.includes('来源：https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/doubao/latest.js'), '未显示 pdone 加速来源链接')
    const sw = panel.switch()
    assert(sw && sw.props.modelValue === true, '第三方开关默认应为开启')
    return '展示 8 个内置脚本（7 个 pdone 源 + 忘欺），默认使用杰翔聚合音源，第三方开关开启'
  })

  await test('免费曲：默认杰翔源优先最低声明档 128k 并返回 128k 直链', async () => {
    const result = await resolveTrack(env, FREE_TRACK, '128')
    assert(result && typeof result.url === 'string' && /^https?:\/\//.test(result.url), '未返回 URL：' + JSON.stringify(result))
    assert(result.quality === '128', 'quality=' + result.quality)
    assert(result.effect === 'none', 'effect=' + result.effect)
    assert(result.sourceKind === 'plugin', 'sourceKind=' + result.sourceKind)
    const records = await getRecords(env)
    assert(records[0].requestedQuality === '128', 'requestedQuality=' + records[0].requestedQuality)
    assert(records[0].requestedLxQuality === '128k', 'requestedLxQuality=' + records[0].requestedLxQuality)
    assert(records[0].quality === '128', 'record quality=' + records[0].quality)
    return result.url.slice(0, 140)
  })

  await test('免费曲 320k：即使宿主请求 320，仍优先返回最低档 128k 直链', async () => {
    const result = await resolveTrack(env, FREE_TRACK, '320')
    assert(result && result.url, '未返回 URL')
    assert(result.quality === '128', 'quality=' + result.quality)
    return result.url.slice(0, 140)
  })

  await test('免费曲 flac：杰翔仅声明 128k/320k，仍优先最低档 128k', async () => {
    const result = await resolveTrack(env, FREE_TRACK, 'flac')
    assert(result && result.url, '未返回 URL')
    assert(result.quality === '128', 'quality=' + result.quality)
    return result.url.slice(0, 140)
  })

  await test('最近解析记录：成功记录写入面板与存储', async () => {
    const records = await getRecords(env)
    assert(records.length >= 3, '记录数量：' + records.length)
    assert(records[0].ok === true, '最新记录应为成功')
    assert(/成功/.test(panel.text()), '面板未显示成功记录')
    return records[0].title + ' / ' + records[0].quality + ' / ' + records[0].elapsedMs + ' ms'
  })

  await test('付费曲 128k：第三方换源兜底', async () => {
    let result = null
    let lastError = ''
    for (let attempt = 0; attempt < 3 && !result; attempt++) {
      result = await resolveTrack(env, PAID_TRACK, '128')
      if (!result) {
        const records = await getRecords(env)
        lastError = records[0] && records[0].error ? records[0].error : ''
        await sleep(400)
      }
    }
    assert(result && /^https?:\/\//.test(result.url), '付费曲未解析成功：' + lastError)
    const stats = await getStats()
    const thirdPartyHosts = ['yy.kxwa.top', 'animemusic.bzxhkj.com', 'oiapi.net']
    assert(thirdPartyHosts.some((host) => (stats.byHost[host] || 0) > 0), '未观察到第三方换源请求')
    return result.url.slice(0, 140)
  })

  await test('相同 hash + 音质并发去重', async () => {
    await panel.click('清空记录')
    const before = (await getRecords(env)).length
    assert(before === 0, '清空记录失败：' + before)
    const [first, second] = await Promise.all([
      resolveTrack(env, FREE_TRACK, '320'),
      resolveTrack(env, FREE_TRACK, '320'),
    ])
    assert(first && second, '并发解析失败')
    assert(first.url === second.url, '并发结果不一致')
    const after = await getRecords(env)
    assert(after.length === 1, '记录数量应为 1，实际 ' + after.length)
    return '两次并发调用只产生 1 条记录'
  })

  await test('关闭第三方换源：沙箱层拦截杰翔第三方请求', async () => {
    const sw = panel.switch()
    assert(sw, '找不到第三方开关')
    await sw.props['onUpdate:modelValue'](false)
    const settings = shared.storage.get('settings')
    assert(settings && settings.allowThirdParty === false, '设置未持久化：' + JSON.stringify(settings))
    const beforeStats = await getStats()
    const thirdPartyHosts = ['yy.zddyr.top', 'yy.kxwa.top', 'animemusic.bzxhkj.com', 'oiapi.net']
    const countThirdParty = (stats) => thirdPartyHosts.reduce((sum, host) => sum + (stats.byHost[host] || 0), 0)
    const beforeCount = countThirdParty(beforeStats)
    const result = await resolveTrack(env, PAID_TRACK, '128')
    assert(result === null, '关闭第三方后付费曲仍解析成功')
    const records = await getRecords(env)
    assert(records[0] && records[0].ok === false, '最新记录应为失败')
    const error = String(records[0].error || '')
    assert(/关闭|拦截/.test(error), '错误信息未包含拦截原因：' + error)
    const afterStats = await getStats()
    const afterCount = countThirdParty(afterStats)
    assert(afterCount === beforeCount, '关闭后仍访问了第三方：' + beforeCount + ' -> ' + afterCount)
    return '已拦截；错误：' + error.slice(0, 120)
  })

  await test('重新开启第三方并恢复默认设置', async () => {
    const sw = panel.switch()
    await sw.props['onUpdate:modelValue'](true)
    assert(shared.storage.get('settings').allowThirdParty === true, '开启未持久化')
    await panel.click('恢复默认')
    const settings = shared.storage.get('settings')
    assert(settings && settings.allowThirdParty === true && settings.activeSource === 'jiexiang', '恢复默认结果异常：' + JSON.stringify(settings))
    return JSON.stringify(settings)
  })

  await test('切换 pdone 内置源（豆包定制）并解析免费曲', async () => {
    await panel.clickInSource('doubao', '使用此脚本')
    const settings = shared.storage.get('settings')
    assert(settings && settings.activeSource === 'doubao', '切换豆包定制后设置未持久化：' + JSON.stringify(settings))
    const text = panel.text()
    assert(/豆包定制\[聚合音源\]/.test(text) && /当前使用/.test(text), '面板未显示豆包定制为当前使用')
    let result = null
    let lastError = ''
    for (let attempt = 0; attempt < 3 && !result; attempt++) {
      result = await resolveTrack(env, FREE_TRACK, '320')
      if (!result) {
        const records = await getRecords(env)
        lastError = records[0] && records[0].error ? records[0].error : ''
        await sleep(500)
      }
    }
    assert(result && /^https?:\/\//.test(result.url), '豆包定制免费曲解析失败：' + lastError)
    assert(['flac', '320', '128'].includes(result.quality), '豆包定制返回 quality 异常：' + result.quality)
    const records = await getRecords(env)
    assert(records[0].ok === true, '豆包定制最新记录应为成功')
    assert(records[0].source === 'builtin' && records[0].sourceId === 'doubao', '豆包定制来源记录异常：' + JSON.stringify(records[0]))
    assert(records[0].sourceName === '豆包定制[聚合音源]', '豆包定制来源名异常：' + records[0].sourceName)
    return result.quality + ' · ' + result.url.slice(0, 120)
  })

  await test('切回杰翔聚合音源并解析免费曲 128k', async () => {
    await panel.clickInSource('jiexiang', '使用此脚本')
    const settings = shared.storage.get('settings')
    assert(settings && settings.activeSource === 'jiexiang', '切换杰翔后设置未持久化：' + JSON.stringify(settings))
    const text = panel.text()
    assert(/杰翔聚合音源/.test(text) && /当前使用/.test(text), '面板未显示杰翔为当前使用')
    let result = null
    let lastError = ''
    for (let attempt = 0; attempt < 3 && !result; attempt++) {
      result = await resolveTrack(env, FREE_TRACK, '128')
      if (!result) {
        const records = await getRecords(env)
        lastError = records[0] && records[0].error ? records[0].error : ''
        await sleep(500)
      }
    }
    assert(result && /^https?:\/\//.test(result.url), '杰翔免费曲解析失败：' + lastError)
    assert(result.quality === '128', '杰翔返回 quality=' + result.quality)
    const records = await getRecords(env)
    assert(records[0].ok === true, '杰翔最新记录应为成功')
    assert(records[0].source === 'builtin' && records[0].sourceId === 'jiexiang', '杰翔来源记录异常：' + JSON.stringify(records[0]))
    assert(records[0].sourceName === '杰翔聚合音源', '杰翔来源名异常：' + records[0].sourceName)
    assert(records[0].requestedLxQuality === '128k', '杰翔请求档位异常：' + records[0].requestedLxQuality)
    assert(/杰翔聚合音源/.test(panel.text()), '记录区未显示脚本名称')
    return result.url.slice(0, 120)
  })

  await test('社区内置源切换后重启持久化', async () => {
    deactivate()
    const env2 = createEnvironment(shared)
    await activate(env2.ctx)
    const settings = shared.storage.get('settings')
    assert(settings.activeSource === 'jiexiang', '重启后 activeSource=' + settings.activeSource)
    env = env2
    panel = mountPanel(env2)
    assert(/当前使用/.test(panel.text()), '重启后面板状态异常')
    const resolved = await resolveTrack(env, FREE_TRACK, '128')
    assert(resolved && /^https?:\/\//.test(resolved.url), '重启后杰翔解析失败')
    const records = await getRecords(env)
    assert(records[0].sourceId === 'jiexiang', '重启后来源记录异常：' + records[0].sourceId)
    return '重启后仍为杰翔聚合音源并可解析'
  })

  await test('切换社区内置源（忘欺音乐库音源）并优先从最低声明档解析免费曲', async () => {
    await panel.clickInSource('wangqi', '使用此脚本')
    const settings = shared.storage.get('settings')
    assert(settings && settings.activeSource === 'wangqi', '切换忘欺后设置未持久化：' + JSON.stringify(settings))
    let result = null
    let lastError = ''
    for (let attempt = 0; attempt < 3 && !result; attempt++) {
      result = await resolveTrack(env, FREE_TRACK, '320')
      if (!result) {
        const records = await getRecords(env)
        lastError = records[0] && records[0].error ? records[0].error : ''
        await sleep(500)
      }
    }
    assert(result && /^https?:\/\//.test(result.url), '忘欺免费曲解析失败：' + lastError)
    assert(['high', 'flac', '320', '128'].includes(result.quality), '忘欺返回 quality 异常：' + result.quality)
    const records = await getRecords(env)
    assert(records[0].ok === true && records[0].sourceId === 'wangqi', '忘欺来源记录异常：' + JSON.stringify(records[0]))
    assert(records[0].sourceName === '忘欺音乐库音源', '忘欺来源名异常：' + records[0].sourceName)
    assert(['flac24bit', 'flac', '320k', '128k'].includes(records[0].requestedLxQuality), '忘欺请求档位异常：' + records[0].requestedLxQuality)
    return result.quality + ' · ' + result.url.slice(0, 120)
  })

  await test('社区内置源关闭第三方换源：仅允许酷狗官方域名', async () => {
    const sw = panel.switch()
    await sw.props['onUpdate:modelValue'](false)
    assert(shared.storage.get('settings').allowThirdParty === false, '关闭第三方未持久化')
    const before = await getStats()
    const result = await resolveTrack(env, PAID_TRACK, '128')
    const after = await getStats()
    const isKugou = (host) => host === 'kugou.com' || host.endsWith('.kugou.com')
    const leaked = Object.keys(after.byHost).filter((host) => !isKugou(host) && (after.byHost[host] || 0) > (before.byHost[host] || 0))
    assert(leaked.length === 0, '关闭第三方后仍访问了非酷狗域名：' + leaked.join(', '))
    if (result) {
      assert(isKugou(new URL(result.url).hostname), '关闭第三方后返回了非酷狗域名地址：' + result.url)
    } else {
      const records = await getRecords(env)
      assert(records[0] && records[0].ok === false, '最新记录应为失败')
      assert(/关闭|拦截/.test(String(records[0].error || '')), '错误信息未包含拦截原因：' + records[0].error)
    }
    return result ? '经酷狗官方域名解析成功：' + result.url.slice(0, 100) : '付费曲全部第三方请求被拦截并失败'
  })

  await test('社区源测试后恢复默认并开启第三方', async () => {
    const sw = panel.switch()
    await sw.props['onUpdate:modelValue'](true)
    assert(shared.storage.get('settings').allowThirdParty === true, '开启未持久化')
    await panel.click('恢复默认')
    const settings = shared.storage.get('settings')
    assert(settings && settings.allowThirdParty === true && settings.activeSource === 'jiexiang', '恢复默认结果异常：' + JSON.stringify(settings))
    return JSON.stringify(settings)
  })

  await test('导入脚本：CSP 禁止直连网络且无法访问父页面', async () => {
    await importViaPanel(panel, 'csp-test.js', CSP_SCRIPT)
    assert(shared.pluginFiles.has('imported/script.js'), '未写入 imported/script.js')
    assert(shared.storage.get('settings').activeSource === 'imported', '导入后未切换为导入脚本')
    assert(/当前使用/.test(panel.text()), '面板未显示导入脚本当前使用')
    const result = await resolveTrack(env, FREE_TRACK, '128')
    assert(result && /example\.com\/no-blocked\.mp3$/.test(result.url), 'CSP/隔离结果异常：' + (result && result.url))
    return result.url
  })

  await test('重启后持久化：导入脚本与设置恢复', async () => {
    const absoluteRead = 'C:\\fake\\plugins\\echomusic-kg-lx-fallback\\imported\\script.js'
    assert(shared.readPaths.includes(absoluteRead), '导入脚本未按插件目录绝对路径读取：' + JSON.stringify(shared.readPaths.slice(-3)))
    deactivate()
    const env2 = createEnvironment(shared)
    await activate(env2.ctx)
    const settings = shared.storage.get('settings')
    assert(settings.activeSource === 'imported', '重启后 activeSource=' + settings.activeSource)
    const result = await resolveTrack(env2, FREE_TRACK, '128')
    assert(result && /no-blocked/.test(result.url), '重启后未使用导入脚本')
    env = env2
    panel = mountPanel(env2)
    assert(/当前使用/.test(panel.text()), '重启后面板状态异常')
    return '导入脚本与设置均已恢复'
  })

  await test('移除导入脚本后回退内置脚本', async () => {
    await panel.click('移除')
    assert(!shared.pluginFiles.has('imported/script.js'), '导入脚本文件未删除')
    assert(shared.storage.get('settings').activeSource === 'jiexiang', '未切回默认内置脚本')
    const result = await resolveTrack(env, FREE_TRACK, '128')
    assert(result && !/example\.com/.test(result.url), '仍在使用导入脚本')
    return result.url.slice(0, 120)
  })

  await test('导入失败：语法错误', async () => {
    await importViaPanel(panel, 'syntax-error.js', 'const broken = {')
    assert(/语法错误/.test(panel.text()), '未显示语法错误：' + panel.text().slice(0, 400))
    assert(!shared.storage.get('importedScriptMeta'), '语法错误脚本不应保存')
    return '已拒绝并显示语法错误'
  })

  await test('导入失败：脚本未发送 inited（8 秒超时）', async () => {
    await importViaPanel(panel, 'no-inited.js', "const { EVENT_NAMES, on } = globalThis.lx\non(EVENT_NAMES.request, () => 'https://example.com/x.mp3')\n")
    assert(/初始化超时/.test(panel.text()), '未显示初始化超时：' + panel.text().slice(0, 500))
    assert(!shared.storage.get('importedScriptMeta'), '未 inited 脚本不应保存')
    return '8 秒后拒绝导入'
  })

  await test('导入失败：顶层抛错', async () => {
    await importViaPanel(panel, 'throw.js', "throw new Error('boom-top-level')\n")
    const text = panel.text()
    assert(/脚本执行异常|boom-top-level/.test(text), '未显示顶层异常：' + text.slice(0, 500))
    assert(!shared.storage.get('importedScriptMeta'), '抛错脚本不应保存')
    return '已拒绝并显示脚本执行异常'
  })

  await test('导入失败：未声明 kg 音源', async () => {
    await importViaPanel(
      panel,
      'no-kg.js',
      "const { EVENT_NAMES, send } = globalThis.lx\nsend(EVENT_NAMES.inited, { sources: { kw: { name: 'kw only', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } })\n",
    )
    assert(/酷狗/.test(panel.text()), '未显示未声明酷狗：' + panel.text().slice(0, 500))
    assert(!shared.storage.get('importedScriptMeta'), '未声明 kg 的脚本不应保存')
    return '已拒绝并提示需要 kg 音源'
  })

  await test('异常脚本：未注册 request handler', async () => {
    await importViaPanel(panel, 'no-handler.js', NO_HANDLER_SCRIPT)
    const result = await resolveTrack(env, FREE_TRACK, '128')
    assert(result === null, '未注册 handler 仍返回结果')
    const records = await getRecords(env)
    assert(/Request event is not defined/.test(String(records[0] && records[0].error)), '错误信息异常：' + (records[0] && records[0].error))
    await removeImportedViaPanel(panel)
    return '返回 null 并记录 handler 未注册'
  })

  await test('异常脚本：返回非 http URL', async () => {
    await importViaPanel(panel, 'bad-url.js', BAD_URL_SCRIPT)
    const result = await resolveTrack(env, FREE_TRACK, '128')
    assert(result === null, '非 http URL 仍返回结果')
    const records = await getRecords(env)
    assert(/URL|http/i.test(String(records[0] && records[0].error)), '错误信息异常：' + (records[0] && records[0].error))
    await removeImportedViaPanel(panel)
    return '已拒绝非 http URL'
  })

  await test('异常脚本：返回超长 URL（>2048）', async () => {
    await importViaPanel(panel, 'long-url.js', LONG_URL_SCRIPT)
    const result = await resolveTrack(env, FREE_TRACK, '128')
    assert(result === null, '超长 URL 仍返回结果')
    const records = await getRecords(env)
    assert(/URL|2048/i.test(String(records[0] && records[0].error)), '错误信息异常：' + (records[0] && records[0].error))
    await removeImportedViaPanel(panel)
    return '已拒绝超长 URL'
  })

  await test('异常脚本：重复 inited 不影响正常取链', async () => {
    await importViaPanel(panel, 'duplicate-inited.js', DUPLICATE_INITED_SCRIPT)
    const result = await resolveTrack(env, FREE_TRACK, '128')
    assert(result && /duplicate-inited\.mp3$/.test(result.url), '重复 inited 脚本取链失败：' + JSON.stringify(result))
    await removeImportedViaPanel(panel)
    return '第二次 inited 被拒绝，但首次初始化与取链正常'
  })

  await test('异常脚本：handler 永不 resolve（12 秒硬超时）', async () => {
    await importViaPanel(panel, 'never-resolve.js', NEVER_RESOLVE_SCRIPT)
    const started = Date.now()
    const result = await resolveTrack(env, FREE_TRACK, '128')
    const elapsed = Date.now() - started
    assert(result === null, '永不 resolve 仍返回结果')
    assert(elapsed >= 11000 && elapsed <= 16000, '超时时长异常：' + elapsed + ' ms')
    const records = await getRecords(env)
    assert(/超时/.test(String(records[0] && records[0].error)), '错误信息未包含超时：' + (records[0] && records[0].error))
    return elapsed + ' ms 后超时并销毁沙箱'
  })

  await test('超时后重建沙箱并恢复解析', async () => {
    await importViaPanel(panel, 'good-script.js', GOOD_SCRIPT)
    const result = await resolveTrack(env, FREE_TRACK, '320')
    assert(result && /fake-128k\.mp3/.test(result.url), '重建后取链失败：' + JSON.stringify(result))
    assert(result.quality === '128', 'quality=' + result.quality)
    return result.url
  })

  await test('自定义脚本音质声明过滤：仅声明 128k/320k 时 flac 请求优先从最低档 128k 起始', async () => {
    const result = await resolveTrack(env, FREE_TRACK, 'flac')
    assert(result && /fake-128k\.mp3/.test(result.url), '未按声明过滤音质：' + JSON.stringify(result))
    assert(result.quality === '128', 'quality=' + result.quality)
    return 'flac 请求优先从脚本最低声明档 128k 起始并返回 128'
  })

  await test('切换脚本来源：内置忘欺脚本 ↔ 导入脚本', async () => {
    await panel.clickInSource('wangqi', '使用此脚本')
    assert(shared.storage.get('settings').activeSource === 'wangqi', '切换内置后设置未持久化')
    const builtinResult = await resolveTrack(env, FREE_TRACK, '128')
    assert(builtinResult && !/example\.com/.test(builtinResult.url), '切换内置后仍使用导入脚本：' + JSON.stringify(builtinResult))
    assert(/使用此脚本/.test(panel.text()), '未显示“使用此脚本”按钮')
    await panel.clickInSource('imported', /使用此脚本/)
    assert(shared.storage.get('settings').activeSource === 'imported', '切换导入后设置未持久化')
    const importedResult = await resolveTrack(env, FREE_TRACK, '128')
    assert(importedResult && /example\.com\/fake-128k\.mp3/.test(importedResult.url), '切换导入后未按最低声明档使用导入脚本：' + JSON.stringify(importedResult))
    return '内置（忘欺）→ 导入 往返切换成功'
  })

  await test('面板“测试当前脚本”：按所选音质解析并展示结果', async () => {
    await panel.click('清空记录')
    const selects = panel.selects()
    assert(selects.length >= 1, '找不到测试音质下拉框')
    await selects[0].props['onUpdate:modelValue']('320')
    await panel.click('测试当前脚本')
    const text = panel.text()
    assert(/✓ 解析成功/.test(text), '面板未显示测试成功：' + text.slice(0, 600))
    assert(/fake-128k\.mp3/.test(text), '未显示解析出的 URL：' + text.slice(0, 600))
    assert(/返回音质 128/.test(text), '未显示返回音质：' + text.slice(0, 600))
    const records = await getRecords(env)
    assert(records.length === 1 && records[0].ok === true, '测试记录数量异常：' + records.length)
    assert(records[0].hash === '8a0794091a68d5281abd1a1e52bfbd43', '测试曲目 hash 异常：' + records[0].hash)
    assert(records[0].requestedQuality === '320' && records[0].quality === '128', '音质记录异常：' + records[0].requestedQuality + '→' + records[0].quality)
    assert(records[0].source === 'imported', '来源记录异常：' + records[0].source)
    return '请求 320 → 优先最低档返回 128，记录已写入并实时刷新面板'
  })

  await test('停用插件时中止挂起的网络请求并清理沙箱', async () => {
    await importViaPanel(panel, 'hang.js', HANG_SCRIPT)
    const before = await getStats()
    const beforeHang = before.byHost['hang.test'] || 0
    const beforeAborted = before.aborted || 0
    const pending = resolveTrack(env, FREE_TRACK, '128')
    await waitFor(() => getStats().then((stats) => (stats.byHost['hang.test'] || 0) > beforeHang), { timeout: 6000, label: '挂起请求到达代理' })
    assert(document.querySelectorAll('iframe[sandbox="allow-scripts"]').length === 1, '沙箱 iframe 数量应为 1')
    deactivate()
    const result = await pending
    assert(result === null, '停用后挂起解析仍返回结果：' + JSON.stringify(result))
    await waitFor(() => getStats().then((stats) => (stats.aborted || 0) > beforeAborted), { timeout: 4000, label: '上游请求被中止' })
    assert(document.querySelectorAll('iframe[sandbox="allow-scripts"]').length === 0, '停用后仍残留沙箱 iframe')
    return '挂起请求随沙箱销毁被中止，解析返回 null'
  })

  await test('停用插件清理沙箱 iframe', async () => {
    deactivate()
    await sleep(50)
    const frames = document.querySelectorAll('iframe[sandbox="allow-scripts"]')
    assert(frames.length === 0, '仍存在 ' + frames.length + ' 个沙箱 iframe')
    return 'iframe 已移除'
  })

  window.__e2e.done = true
}

main().catch((err) => {
  window.__e2e.fatal = err && err.stack ? err.stack : String(err)
  window.__e2e.done = true
})
