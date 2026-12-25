import test from 'node:test'
import assert from 'node:assert/strict'
import { KgLxRuntime, LX_FALLBACK_CHAIN, TEST_TRACK } from '../src/runtime.js'

const createCtx = (initial) => {
  const store = new Map(Object.entries(initial || {}))
  return {
    store,
    id: 'echomusic-kg-lx-fallback',
    storage: {
      async get(key) {
        return store.has(key) ? structuredClone(store.get(key)) : null
      },
      async set(key, value) {
        store.set(key, structuredClone(value))
        return structuredClone(value)
      },
    },
  }
}

const BUILTINS = [
  { id: 'doubao', kind: 'community', name: '豆包定制[聚合音源]', version: '11.11 接口满编版', license: '未声明（版权归原作者）', qualities: ['128k', '320k', 'flac'], source: '/* doubao */\nconst a = 1\n' },
  { id: 'jiexiang', kind: 'community', name: '杰翔聚合音源', version: '2.4.8', license: 'MIT', qualities: ['128k', '320k'], source: '/* jiexiang */\nconst b = 2\n' },
  { id: 'wangqi', kind: 'community', name: '忘欺音乐库音源', version: '1.0.0', license: 'MIT', qualities: ['128k', '320k', 'flac', 'flac24bit'], source: '/* wangqi */\nconst c = 3\n' },
]

const createRuntime = (ctx) =>
  new KgLxRuntime({
    ctx,
    bridgeBase64: 'AAAA',
    builtins: BUILTINS,
    defaultBuiltinId: 'jiexiang',
  })

test('旧配置 activeSource=builtin/official 回退默认源，切换社区源并持久化', async () => {
  const ctx = createCtx({ settings: { allowThirdParty: true, activeSource: 'builtin' } })
  const runtime = createRuntime(ctx)
  let snap = await runtime.load()
  assert.equal(snap.activeSource, 'jiexiang')
  assert.equal(snap.activeSourceName, '杰翔聚合音源')
  assert.equal(snap.builtins.length, 3)
  assert.deepEqual(snap.builtins.map((item) => item.kind), ['community', 'community', 'community'])
  assert.deepEqual(snap.builtins.map((item) => item.community), [true, true, true])
  assert.ok(snap.builtins.every((item) => !('official' in item)), '不应再暴露 official 字段')
  assert.deepEqual(ctx.store.get('settings'), { allowThirdParty: true, activeSource: 'jiexiang' }, '旧 activeSource=builtin 应自动迁移并写回默认源')

  // 旧版本曾可选官方源（official），该源已移除，加载后也应回退到默认源
  const legacyCtx = createCtx({ settings: { allowThirdParty: true, activeSource: 'official' } })
  const legacyRuntime = createRuntime(legacyCtx)
  snap = await legacyRuntime.load()
  assert.equal(snap.activeSource, 'jiexiang')
  assert.deepEqual(legacyCtx.store.get('settings'), { allowThirdParty: true, activeSource: 'jiexiang' }, '旧 activeSource=official 应回退默认源并写回')
  legacyRuntime.dispose('测试结束')

  snap = await runtime.updateSettings({ activeSource: 'doubao' })
  assert.equal(snap.activeSource, 'doubao')
  assert.equal(snap.activeSourceName, '豆包定制[聚合音源]')
  assert.deepEqual(ctx.store.get('settings'), { allowThirdParty: true, activeSource: 'doubao' })

  // 重新加载模拟重启
  const reloaded = createRuntime(ctx)
  snap = await reloaded.load()
  assert.equal(snap.activeSource, 'doubao')
  assert.equal(snap.builtins.find((item) => item.id === 'doubao').current, true)

  let script = await reloaded.getActiveScript()
  assert.equal(script.source, 'builtin')
  assert.equal(script.sourceId, 'doubao')
  assert.equal(script.name, '豆包定制[聚合音源]')
  assert.match(script.text, /doubao/)

  snap = await reloaded.updateSettings({ activeSource: 'jiexiang' })
  assert.equal(snap.activeSource, 'jiexiang')
  assert.equal(snap.activeSourceName, '杰翔聚合音源')
  script = await reloaded.getActiveScript()
  assert.equal(script.sourceId, 'jiexiang')
  assert.match(script.text, /jiexiang/)
  assert.deepEqual(ctx.store.get('settings'), { allowThirdParty: true, activeSource: 'jiexiang' })
  reloaded.dispose('测试结束')
  runtime.dispose('测试结束')
})

test('未知 activeSource 回退默认内置源，resetDefaults 恢复默认设置', async () => {
  const ctx = createCtx({ settings: { allowThirdParty: false, activeSource: 'removed-source' } })
  const runtime = createRuntime(ctx)
  let snap = await runtime.load()
  assert.equal(snap.activeSource, 'jiexiang')
  assert.equal(snap.settings.allowThirdParty, false)

  snap = await runtime.updateSettings({ activeSource: 'wangqi' })
  assert.equal(snap.activeSource, 'wangqi')
  assert.equal(snap.settings.allowThirdParty, false)

  snap = await runtime.updateSettings({ activeSource: 'not-exist' })
  assert.equal(snap.activeSource, 'wangqi')

  snap = await runtime.resetDefaults()
  assert.equal(snap.activeSource, 'jiexiang')
  assert.equal(snap.settings.allowThirdParty, true)
  assert.deepEqual(ctx.store.get('settings'), { allowThirdParty: true, activeSource: 'jiexiang' })
  runtime.dispose('测试结束')
})

test('关闭第三方换源时仅允许酷狗官方域名，其它第三方域名全部拦截', async () => {
  const ctx = createCtx({ settings: { allowThirdParty: false, activeSource: 'jiexiang' } })
  const runtime = createRuntime(ctx)
  await runtime.load()

  for (const url of [
    'https://gateway.kugou.com/v5/url',
    'https://wwwapi.kugou.com/yy/index.php',
    'https://m.kugou.com/app/i/getSongInfo.php',
    'https://kugou.com/',
  ]) {
    assert.equal(runtime._checkRequestAllowed(url, new URL(url)), '', '应允许 ' + url)
  }
  for (const url of [
    'https://raw.githubusercontent.com/pdone/lx-music-source/main/jiexiang/latest.js',
    'https://cdn.jsdelivr.net/gh/pdone/lx-music-source/package.json',
    'https://musicserver.haitangw.cc/v1/music/resolve-url',
    'https://yy.kxwa.top/lx/api/',
    'https://yy.zddyr.top/lx/api/',
    'https://animemusic.bzxhkj.com/api',
    'https://oiapi.net/api/MiGu_Music',
    'https://example.com/anything',
  ]) {
    const message = runtime._checkRequestAllowed(url, new URL(url))
    assert.match(message, /关闭|拦截/, '应拦截 ' + url)
  }

  // 伪造后缀不能绕过
  assert.match(runtime._checkRequestAllowed('https://evil-kugou.com/x', new URL('https://evil-kugou.com/x')), /拦截/)
  assert.match(runtime._checkRequestAllowed('https://kugou.com.evil.example/x', new URL('https://kugou.com.evil.example/x')), /拦截/)

  await runtime.updateSettings({ allowThirdParty: true })
  assert.equal(runtime._checkRequestAllowed('https://raw.githubusercontent.com/pdone/lx-music-source/main/jiexiang/latest.js', new URL('https://raw.githubusercontent.com/pdone/lx-music-source/main/jiexiang/latest.js')), '')
  const epochBeforeDisable = runtime._epoch
  await runtime.updateSettings({ allowThirdParty: false })
  assert.ok(runtime._epoch > epochBeforeDisable, '关闭第三方换源时应重置沙箱以清除脚本内部缓存')
  assert.match(runtime._checkRequestAllowed('https://yy.zddyr.top/lx/api/', new URL('https://yy.zddyr.top/lx/api/')), /拦截/)
  runtime.dispose('测试结束')
})

test('音质请求：不论宿主请求档位，均优先从脚本声明的最低档 128k 开始，失败后逐档向上重试', async () => {
  assert.deepEqual([...LX_FALLBACK_CHAIN], ['128k', '320k', 'flac', 'flac24bit'])
  const ctx = createCtx({ settings: { activeSource: 'jiexiang' } })
  const runtime = createRuntime(ctx)
  await runtime.load()

  const calls = []
  runtime.sandbox = { isReady: true }
  runtime.ensureSandbox = async () => ({
    script: { source: 'builtin', sourceId: 'jiexiang', name: '杰翔聚合音源' },
    // 声明包含非标准额外档位（hires / master / 24bit / 192k）与受支持档位；额外档位不参与请求
    sources: { kg: { type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k', 'flac', 'hires', 'master', '24bit', '192k'] } },
    sandbox: {
      call: async (request) => {
        calls.push(request.quality)
        if (request.quality === '128k' || request.quality === '320k') throw new Error('档位不可用：' + request.quality)
        return 'https://example.com/' + request.quality + '.mp3'
      },
    },
  })

  // 宿主请求 high，仍优先最低声明档 128k，失败后逐档升到 flac
  const result = await runtime.resolve({ track: TEST_TRACK, quality: 'high' })
  assert.ok(result && /\/flac\.mp3$/.test(result.url), JSON.stringify(result))
  assert.equal(result.quality, 'flac')
  assert.equal(result.effect, 'none')
  assert.equal(result.sourceKind, 'plugin')
  assert.deepEqual(calls, ['128k', '320k', 'flac'], '应从低到高逐档尝试且忽略未支持档位')
  const record = runtime.getSnapshot().recentRecords[0]
  assert.equal(record.ok, true)
  assert.equal(record.requestedQuality, 'high')
  assert.equal(record.requestedLxQuality, 'flac')
  assert.equal(record.sourceId, 'jiexiang')
  runtime.dispose('测试结束')
})

test('音质请求：首档成功即返回，最低档由 4 档链过滤脚本声明得到', async () => {
  const ctx = createCtx({ settings: { activeSource: 'wangqi' } })
  const runtime = createRuntime(ctx)
  await runtime.load()
  const calls = []
  runtime.sandbox = { isReady: true }
  runtime.ensureSandbox = async () => ({
    script: { source: 'builtin', sourceId: 'wangqi', name: '忘欺音乐库音源' },
    sources: { kg: { type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] } },
    sandbox: {
      call: async (request) => {
        calls.push(request.quality)
        if (request.quality !== '128k') throw new Error('不支持 ' + request.quality)
        return 'https://example.com/128.mp3'
      },
    },
  })

  // 宿主请求 high，但脚本只声明 128k/320k：优先最低档 128k 并成功，映射返回 quality=128
  const result = await runtime.resolve({ track: TEST_TRACK, quality: 'high' })
  assert.ok(result)
  assert.equal(result.quality, '128')
  assert.deepEqual(calls, ['128k'])
  const record = runtime.getSnapshot().recentRecords[0]
  assert.equal(record.requestedQuality, 'high')
  assert.equal(record.requestedLxQuality, '128k')
  assert.equal(record.quality, '128')
  runtime.dispose('测试结束')
})

test('音质请求：脚本仅声明非标准档位时拒绝请求且不调用脚本', async () => {
  const ctx = createCtx({ settings: { activeSource: 'jiexiang' } })
  const runtime = createRuntime(ctx)
  await runtime.load()
  const calls = []
  runtime.sandbox = { isReady: true }
  runtime.ensureSandbox = async () => ({
    script: { source: 'builtin', sourceId: 'jiexiang', name: '杰翔聚合音源' },
    sources: { kg: { type: 'music', actions: ['musicUrl'], qualitys: ['hires', 'master'] } },
    sandbox: { call: async (request) => { calls.push(request.quality); return 'https://example.com/x.mp3' } },
  })

  const result = await runtime.resolve({ track: TEST_TRACK, quality: 'high' })
  assert.equal(result, null)
  assert.deepEqual(calls, [])
  const record = runtime.getSnapshot().recentRecords[0]
  assert.equal(record.ok, false)
  assert.match(record.error, /未声明受支持的酷狗音质/)
  runtime.dispose('测试结束')
})

test('记录中保留来源 id 与显示名', async () => {
  const ctx = createCtx({ settings: { activeSource: 'wangqi' } })
  const runtime = createRuntime(ctx)
  await runtime.load()
  runtime._recordResolve({
    time: Date.now(),
    hash: '8a0794091a68d5281abd1a1e52bfbd43',
    title: '抱歉',
    artist: '李圣杰',
    source: 'builtin',
    sourceId: 'wangqi',
    sourceName: '忘欺音乐库音源',
    requestedQuality: '128',
    ok: true,
    elapsedMs: 10,
    quality: '128',
    url: 'https://example.com/a.mp3',
  })
  const snap = runtime.getSnapshot()
  assert.equal(snap.recentRecords[0].sourceId, 'wangqi')
  assert.equal(snap.recentRecords[0].sourceName, '忘欺音乐库音源')
  runtime.dispose('测试结束')
})
