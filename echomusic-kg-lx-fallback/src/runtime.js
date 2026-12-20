/**
 * 酷狗 LX 音源兜底运行时：设置与导入脚本管理、沙箱生命周期、in-flight 去重、
 * 音质映射、最近解析记录。与 Vue UI 完全解耦，便于单元测试。
 */
import { LxSandbox } from './sandbox-host.js'

export const STORAGE_KEYS = Object.freeze({
  settings: 'settings',
  importedMeta: 'importedScriptMeta',
  recentRecords: 'recentRecords',
})

export const IMPORTED_SCRIPT_FILE = 'imported/script.js'
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024
export const MAX_RECENT_RECORDS = 10

export const CALL_TIMEOUT_MS = 12000
export const RESOLVE_BUDGET_MS = 15000
export const INIT_TIMEOUT_MS = 5000
export const VALIDATE_INIT_TIMEOUT_MS = 8000

export const OFFICIAL_KUGOU_HOSTS = Object.freeze(['kugou.com'])

export const DEFAULT_SETTINGS = Object.freeze({
  allowThirdParty: true,
  activeSource: '',
})

const SUPPORTED_LX_QUALITIES = Object.freeze(['128k', '320k', 'flac', 'flac24bit'])

const isOfficialKugouHost = (hostname) => {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '')
  if (!host) return false
  return OFFICIAL_KUGOU_HOSTS.some((domain) => host === domain || host.endsWith('.' + domain))
}

// 脚本音质请求链（从低到高）：不论宿主请求何种音质，均优先从脚本声明的最低档 128k 开始请求以提高成功率，
// 某一档失败后再逐档向上重试（320k → flac → flac24bit）；脚本未声明或超出受支持集合的额外档位不参与请求。
export const LX_FALLBACK_CHAIN = Object.freeze(['128k', '320k', 'flac', 'flac24bit'])

const HOST_QUALITIES = new Set(['128', '320', 'flac', 'high', 'viper_tape', 'viper_clear', 'viper_atmos'])

export const LX_TO_HOST_QUALITY = Object.freeze({
  '128k': '128',
  '320k': '320',
  flac: 'flac',
  flac24bit: 'high',
})

const RELATE_QUALITY_TO_LX = {
  128: '128k',
  320: '320k',
  flac: 'flac',
  high: 'flac24bit',
}

const HASH_RE = /^[0-9a-f]{32}$/i

export const TEST_TRACK = Object.freeze({
  hash: '8A0794091A68D5281ABD1A1E52BFBD43',
  name: '抱歉',
  title: '抱歉',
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
})

// ==================== 纯函数工具 ====================

export const errorMessage = (err) => {
  if (!err) return '未知错误'
  if (typeof err === 'string') return err
  if (typeof err.message === 'string' && err.message) return err.message
  return String(err)
}

export const truncateText = (value, max) => {
  const text = String(value === undefined || value === null ? '' : value)
  const limit = Number.isFinite(max) && max > 0 ? max : 300
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text
}

export const formatBytes = (bytes) => {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n < 0) return '0 B'
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / (1024 * 1024)).toFixed(2) + ' MB'
}

export const parseScriptMeta = (source) => {
  const meta = { name: '', description: '', version: '', author: '', homepage: '' }
  const head = String(source || '').slice(0, 30000)
  const pattern = /^\s*(?:\/\*+|\*|\/\/)?\s*@(name|description|version|author|homepage)\s+(.+?)\s*$/gm
  let match
  while ((match = pattern.exec(head))) {
    const key = match[1]
    if (!meta[key]) {
      const value = match[2].replace(/\s*\*\/\s*$/, '').trim()
      if (value) meta[key] = value.slice(0, 300)
    }
  }
  return meta
}

export const normalizeHostQuality = (quality) => {
  const value = typeof quality === 'string' ? quality.trim() : ''
  return HOST_QUALITIES.has(value) ? value : '128'
}

export const isKugouFallbackTrack = (track) => {
  if (!track || typeof track !== 'object') return false
  const hash = typeof track.hash === 'string' ? track.hash.trim() : ''
  if (!HASH_RE.test(hash)) return false
  const source = typeof track.source === 'string' ? track.source.trim().toLowerCase() : ''
  if (source && source !== 'kg' && source !== 'kugou') return false
  return true
}

const normalizeHash = (value) => {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return HASH_RE.test(text) ? text : ''
}

const pickSinger = (track) => {
  if (typeof track.artist === 'string' && track.artist.trim()) return track.artist.trim()
  if (Array.isArray(track.artists)) {
    const names = track.artists
      .map((item) => (typeof item === 'string' ? item : item && typeof item.name === 'string' ? item.name : ''))
      .map((item) => item.trim())
      .filter(Boolean)
    if (names.length) return names.join(' / ')
  }
  if (Array.isArray(track.singers)) {
    const names = track.singers
      .map((item) => (typeof item === 'string' ? item : item && typeof item.name === 'string' ? item.name : ''))
      .map((item) => item.trim())
      .filter(Boolean)
    if (names.length) return names.join(' / ')
  }
  return ''
}

const formatInterval = (seconds) => {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return ''
  const rounded = Math.round(total)
  const mm = Math.floor(rounded / 60)
  const ss = rounded % 60
  return String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0')
}

/**
 * 将 EchoMusic 曲目转换为 LX Music(kg) 的 musicInfo 形状。
 * 同时提供 types / _types、扁平别名与一份浅拷贝 meta（不形成循环引用，可安全 postMessage）。
 */
export const buildLxMusicInfo = (track) => {
  const source = track && typeof track === 'object' ? track : {}
  const mainHash = normalizeHash(source.hash) || String(source.hash || '').trim().toLowerCase()
  const relateGoods = Array.isArray(source.relateGoods) ? source.relateGoods : []

  const available = {}
  for (const good of relateGoods) {
    if (!good || typeof good !== 'object') continue
    const lxKey = RELATE_QUALITY_TO_LX[String(good.quality || '').trim().toLowerCase()]
    if (!lxKey || available[lxKey]) continue
    const goodHash = normalizeHash(good.hash)
    if (!goodHash) continue
    available[lxKey] = {
      hash: goodHash,
      size: String(good.fileSize ?? good.size ?? good.filesize ?? '0'),
    }
  }
  if (!available['128k']) {
    available['128k'] = { hash: mainHash, size: String(source.fileSize ?? '0') }
  }

  const types = []
  const _types = {}
  for (const lxKey of ['128k', '320k', 'flac', 'flac24bit']) {
    const found = available[lxKey]
    const hash = found ? found.hash : mainHash
    _types[lxKey] = { size: found ? found.size : '0', hash }
    if (found) types.push({ type: lxKey, size: found.size, hash })
  }

  const name = String(source.name || source.title || '').trim()
  const singer = pickSinger(source)
  const albumName = String(source.albumName || source.album || '').trim()
  const albumId = source.albumId !== undefined && source.albumId !== null ? source.albumId : ''
  const albumAudioId = source.albumAudioId ?? source.mixSongId ?? ''
  const mixSongId = source.mixSongId ?? source.albumAudioId ?? ''
  const duration = Number.isFinite(Number(source.duration)) && Number(source.duration) > 0 ? Number(source.duration) : 0

  const base = {
    singer,
    name,
    title: name,
    artist: singer,
    albumName,
    album: albumName,
    albumId,
    album_id: albumId,
    albumAudioId,
    album_audio_id: albumAudioId,
    songmid: mainHash,
    mixSongId,
    songId: mixSongId || albumAudioId,
    hash: mainHash,
    hash_320: _types['320k'].hash,
    hash_flac: _types.flac.hash,
    hash_high: _types.flac24bit.hash,
    source: 'kg',
    interval: formatInterval(duration),
    duration,
    img: null,
    lrc: null,
    otherSource: null,
    types,
    _types,
    typeUrl: {},
    privilege: source.privilege ?? 0,
    payType: source.payType ?? 0,
  }

  return { ...base, meta: { ...base } }
}

const safeUrlHost = (url) => {
  try {
    return new URL(url).host
  } catch (err) {
    return ''
  }
}

const normalizeBuiltinQualities = (raw) => {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    const quality = typeof item === 'string' ? item.trim() : ''
    if (SUPPORTED_LX_QUALITIES.includes(quality) && !out.includes(quality)) out.push(quality)
  }
  return out
}

const normalizeBuiltin = (raw, index) => {
  const input = raw && typeof raw === 'object' ? raw : {}
  const source = typeof input.source === 'string' ? input.source : ''
  if (!source.trim()) throw new Error('内置脚本为空：' + (input.id || index))
  const id = typeof input.id === 'string' && input.id.trim()
    ? input.id.trim().slice(0, 64)
    : (index === 0 ? 'builtin' : 'builtin-' + index)
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) throw new Error('内置脚本 id 不合法：' + id)
  const parsed = parseScriptMeta(source)
  const fallbackMeta = input.meta && typeof input.meta === 'object' ? input.meta : {}
  const readField = (key) => {
    const candidates = [input[key], fallbackMeta[key], parsed[key]]
    for (const value of candidates) {
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return ''
  }
  const community = input.kind === 'community' || input.community === true
  const byteLength = new TextEncoder().encode(source).byteLength
  const info = {
    id,
    kind: community ? 'community' : 'own',
    community,
    name: truncateText(readField('name') || id, 80),
    version: truncateText(readField('version'), 40),
    description: truncateText(readField('description'), 500),
    author: truncateText(readField('author'), 200),
    homepage: truncateText(readField('homepage'), 300),
    sourceUrl: truncateText(readField('sourceUrl'), 300),
    license: truncateText(readField('license'), 40),
    licenseUrl: truncateText(readField('licenseUrl'), 300),
    qualities: normalizeBuiltinQualities(input.qualities),
    size: byteLength,
  }
  const key = 'builtin:' + id + ':' + info.version + ':' + byteLength
  return { id, source, byteLength, info, meta: info, key }
}

const normalizeSettings = (raw, builtinIds, defaultId) => {
  const input = raw && typeof raw === 'object' ? raw : {}
  const hasBuiltin = (id) => (builtinIds instanceof Map || builtinIds instanceof Set ? builtinIds.has(id) : false)
  const firstId = builtinIds instanceof Map || builtinIds instanceof Set ? (builtinIds.keys().next().value || '') : ''
  const fallback = typeof defaultId === 'string' && defaultId && hasBuiltin(defaultId) ? defaultId : firstId
  let active = typeof input.activeSource === 'string' && input.activeSource.trim() ? input.activeSource.trim() : fallback
  if (active !== 'imported' && !hasBuiltin(active)) active = fallback
  return {
    allowThirdParty: input.allowThirdParty !== false,
    activeSource: active,
  }
}

const sanitizeImportedMeta = (raw) => {
  if (!raw || typeof raw !== 'object') return null
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 200) : ''
  if (!name) return null
  return {
    name,
    version: typeof raw.version === 'string' ? raw.version.slice(0, 80) : '',
    author: typeof raw.author === 'string' ? raw.author.slice(0, 120) : '',
    description: typeof raw.description === 'string' ? raw.description.slice(0, 500) : '',
    homepage: typeof raw.homepage === 'string' ? raw.homepage.slice(0, 300) : '',
    fileName: typeof raw.fileName === 'string' ? raw.fileName.slice(0, 200) : 'script.js',
    size: Number.isFinite(Number(raw.size)) && Number(raw.size) >= 0 ? Number(raw.size) : 0,
    importedAt: Number.isFinite(Number(raw.importedAt)) ? Number(raw.importedAt) : 0,
  }
}

const sanitizeRecentRecords = (raw) => {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || typeof item.hash !== 'string') continue
    out.push({
      time: Number.isFinite(Number(item.time)) ? Number(item.time) : 0,
      hash: item.hash.slice(0, 64),
      title: truncateText(item.title || '', 80),
      artist: truncateText(item.artist || '', 80),
      source: item.source === 'imported' ? 'imported' : 'builtin',
      sourceId: typeof item.sourceId === 'string' ? truncateText(item.sourceId, 64) : (item.source === 'imported' ? 'imported' : 'builtin'),
      sourceName: typeof item.sourceName === 'string' ? truncateText(item.sourceName, 120) : '',
      requestedQuality: normalizeHostQuality(item.requestedQuality),
      requestedLxQuality: typeof item.requestedLxQuality === 'string' ? truncateText(item.requestedLxQuality, 20) : '',
      quality: typeof item.quality === 'string' ? truncateText(item.quality, 20) : '',
      ok: item.ok === true,
      elapsedMs: Number.isFinite(Number(item.elapsedMs)) ? Math.max(0, Math.round(Number(item.elapsedMs))) : 0,
      url: typeof item.url === 'string' ? truncateText(item.url, 500) : '',
      urlHost: typeof item.urlHost === 'string' ? truncateText(item.urlHost, 120) : '',
      error: typeof item.error === 'string' ? truncateText(item.error, 600) : '',
    })
    if (out.length >= MAX_RECENT_RECORDS) break
  }
  return out
}

const createNoCacheLogger = (base) => ({
  info: (...args) => base.info(...args),
  warn: (...args) => base.warn(...args),
  error: (...args) => base.error(...args),
  debug: () => {},
})

const silentLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

// ==================== 运行时 ====================

export class KgLxRuntime {
  /**
   * @param {object} options
   * @param {object} options.ctx   EchoMusic 插件上下文
   * @param {string} options.bridgeBase64  打包后的 bridge IIFE（base64）
   * @param {Array<{ id: string, source: string, name?: string, kind?: string }>} [options.builtins]  内置脚本列表
   * @param {{ source: string, meta?: object }} [options.builtin]  旧版单内置脚本参数（兼容）
   * @param {string} [options.defaultBuiltinId]  默认内置源 id
   * @param {object} [options.logger]
   */
  constructor(options) {
    const opts = options || {}
    if (!opts.ctx) throw new Error('KgLxRuntime 缺少 ctx')
    if (typeof opts.bridgeBase64 !== 'string' || !opts.bridgeBase64) throw new Error('KgLxRuntime 缺少 bridgeBase64')

    const rawBuiltins = Array.isArray(opts.builtins) && opts.builtins.length
      ? opts.builtins
      : opts.builtin && typeof opts.builtin === 'object'
        ? [{ id: 'builtin', ...opts.builtin }]
        : []
    if (!rawBuiltins.length) throw new Error('KgLxRuntime 缺少内置脚本')

    this.ctx = opts.ctx
    this.bridgeBase64 = opts.bridgeBase64
    this.builtins = rawBuiltins.map((item, index) => normalizeBuiltin(item, index))
    this._builtinMap = new Map()
    for (const item of this.builtins) {
      if (this._builtinMap.has(item.id)) throw new Error('内置脚本 id 重复：' + item.id)
      this._builtinMap.set(item.id, item)
    }
    const requestedDefault = typeof opts.defaultBuiltinId === 'string' ? opts.defaultBuiltinId.trim() : ''
    this.defaultBuiltinId = this._builtinMap.has(requestedDefault)
      ? requestedDefault
      : this.builtins[0].id
    this.defaultBuiltin = this._builtinMap.get(this.defaultBuiltinId)
    // 向后兼容属性（默认内置源）
    this.builtinSource = this.defaultBuiltin.source
    this.builtinMeta = { ...this.defaultBuiltin.info }
    this.builtinByteLength = this.defaultBuiltin.byteLength

    const baseLogger = opts.logger || console
    const prefix = '[echomusic-kg-lx-fallback]'
    this.logger = {
      info: (...args) => { try { (baseLogger.info || console.info).call(console, prefix, ...args) } catch (e) {} },
      warn: (...args) => { try { (baseLogger.warn || console.warn).call(console, prefix, ...args) } catch (e) {} },
      error: (...args) => { try { (baseLogger.error || console.error).call(console, prefix, ...args) } catch (e) {} },
      debug: () => {},
    }

    this.settings = { ...DEFAULT_SETTINGS, activeSource: this.defaultBuiltinId }
    this.importedMeta = null
    this.recentRecords = []
    this.lastError = ''
    this.disposed = false

    this.sandbox = null
    this.sandboxKey = ''
    this.sandboxSources = {}
    this.sandboxMeta = null
    this._scriptCache = null
    this._ensurePromise = null
    this._epoch = 0
    this._inflight = new Map()
    this._listeners = new Set()
    this._importedScriptPath = ''
  }

  /**
   * 订阅运行时快照变化（解析记录、设置、脚本来源等），返回取消订阅函数。
   * 设置面板用它实时刷新；通知失败不会影响解析流程。
   */
  subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    this._listeners.add(listener)
    return () => { this._listeners.delete(listener) }
  }

  _notify() {
    if (this.disposed || this._listeners.size === 0) return
    let snapshot = null
    for (const listener of Array.from(this._listeners)) {
      try {
        if (!snapshot) snapshot = this.getSnapshot()
        listener(snapshot)
      } catch (err) {
        this.logger.debug('设置页刷新失败', errorMessage(err))
      }
    }
  }

  // ---------- 基础状态 ----------

  get activeSource() {
    const active = this.settings.activeSource
    if (active === 'imported') return this.importedMeta ? 'imported' : this.defaultBuiltinId
    return this._builtinMap.has(active) ? active : this.defaultBuiltinId
  }

  get sandboxReady() {
    return !!(this.sandbox && this.sandbox.isReady)
  }

  _sourceName(sourceId) {
    if (sourceId === 'imported') {
      return this.importedMeta && this.importedMeta.name ? this.importedMeta.name : '导入脚本'
    }
    const builtin = this._builtinMap.get(sourceId)
    return builtin ? builtin.info.name : this.defaultBuiltin.info.name
  }

  async load() {
    const storage = this.ctx && this.ctx.storage
    const read = async (key) => {
      try {
        return storage && typeof storage.get === 'function' ? await storage.get(key) : null
      } catch (err) {
        this.logger.warn('读取存储失败：' + key, errorMessage(err))
        return null
      }
    }

    const [rawMeta, rawSettings, rawRecords] = await Promise.all([
      read(STORAGE_KEYS.importedMeta),
      read(STORAGE_KEYS.settings),
      read(STORAGE_KEYS.recentRecords),
    ])
    this.importedMeta = sanitizeImportedMeta(rawMeta)
    this.settings = normalizeSettings(rawSettings, this._builtinMap, this.defaultBuiltinId)
    if (this.settings.activeSource === 'imported' && !this.importedMeta) {
      this.settings.activeSource = this.defaultBuiltinId
    }
    // 旧版本或已移除来源（如旧自写源 builtin）落回默认源后，将迁移结果写回存储。
    if (
      rawSettings && typeof rawSettings === 'object' &&
      (rawSettings.allowThirdParty !== this.settings.allowThirdParty || rawSettings.activeSource !== this.settings.activeSource)
    ) {
      await this._persistSettings()
    }
    this.recentRecords = sanitizeRecentRecords(rawRecords)
    return this.getSnapshot()
  }

  getSnapshot() {
    const active = this.activeSource
    return {
      settings: { ...this.settings },
      activeSource: active,
      activeSourceName: this._sourceName(active),
      activeBuiltinId: active === 'imported' ? '' : active,
      defaultBuiltinId: this.defaultBuiltinId,
      importedMeta: this.importedMeta ? { ...this.importedMeta } : null,
      builtins: this.builtins.map((item) => ({
        ...item.info,
        current: active === item.id,
      })),
      // 向后兼容：默认内置脚本元数据
      builtinMeta: { ...this.defaultBuiltin.info },
      recentRecords: this.recentRecords.map((item) => ({ ...item })),
      sandboxReady: this.sandboxReady,
      lastError: this.lastError,
      limits: {
        maxImportBytes: MAX_IMPORT_BYTES,
        callTimeoutMs: CALL_TIMEOUT_MS,
      },
    }
  }

  _persistSettings() {
    try {
      const plain = { allowThirdParty: this.settings.allowThirdParty !== false, activeSource: this.settings.activeSource }
      const result = this.ctx.storage.set(STORAGE_KEYS.settings, plain)
      return Promise.resolve(result).catch((err) => { this.logger.warn('保存设置失败', errorMessage(err)) })
    } catch (err) {
      this.logger.warn('保存设置失败', errorMessage(err))
      return Promise.resolve()
    }
  }

  _persistImportedMeta() {
    try {
      const plain = this.importedMeta ? { ...this.importedMeta } : null
      const result = this.ctx.storage.set(STORAGE_KEYS.importedMeta, plain)
      return Promise.resolve(result).catch((err) => { this.logger.warn('保存导入脚本信息失败', errorMessage(err)) })
    } catch (err) {
      this.logger.warn('保存导入脚本信息失败', errorMessage(err))
      return Promise.resolve()
    }
  }

  _persistRecords() {
    if (this.disposed) return
    try {
      const result = this.ctx.storage.set(STORAGE_KEYS.recentRecords, this.recentRecords.map((item) => ({ ...item })))
      Promise.resolve(result).catch((err) => { this.logger.debug('保存解析记录失败', errorMessage(err)) })
    } catch (err) { /* 忽略 */ }
    this._notify()
  }

  // ---------- 设置操作 ----------

  async updateSettings(patch) {
    const snapshotBefore = this.getSnapshot()
    if (this.disposed) return snapshotBefore
    const next = { ...this.settings }
    const input = patch && typeof patch === 'object' ? patch : {}
    if (Object.prototype.hasOwnProperty.call(input, 'allowThirdParty')) {
      next.allowThirdParty = input.allowThirdParty !== false
    }
    if (Object.prototype.hasOwnProperty.call(input, 'activeSource')) {
      const requested = typeof input.activeSource === 'string' ? input.activeSource.trim() : ''
      if (requested === 'imported') {
        next.activeSource = this.importedMeta ? 'imported' : this.defaultBuiltinId
      } else if (this._builtinMap.has(requested)) {
        next.activeSource = requested
      }
    }
    const sourceChanged = next.activeSource !== this.settings.activeSource
    const thirdPartyDisabled = next.allowThirdParty === false && this.settings.allowThirdParty !== false
    this.settings = normalizeSettings(next, this._builtinMap, this.defaultBuiltinId)
    if (this.settings.activeSource === 'imported' && !this.importedMeta) this.settings.activeSource = this.defaultBuiltinId
    await this._persistSettings()
    if (sourceChanged) {
      this.resetSandbox('脚本来源已切换')
    } else if (thirdPartyDisabled) {
      // 脚本（如社区源）可能在闭包里缓存了第三方解析结果；关闭第三方时必须清掉旧沙箱，
      // 确保后续解析不能复用此前缓存的第三方播放地址，而是按新策略重建并拦截。
      this.resetSandbox('已关闭第三方换源，重建沙箱')
    }
    this._notify()
    return this.getSnapshot()
  }

  async resetDefaults() {
    if (this.disposed) return this.getSnapshot()
    this.settings = { ...DEFAULT_SETTINGS, activeSource: this.defaultBuiltinId }
    this.resetSandbox('已恢复默认设置')
    await this._persistSettings()
    this._notify()
    return this.getSnapshot()
  }

  async clearRecords() {
    this.recentRecords = []
    this._persistRecords()
    return this.getSnapshot()
  }

  // ---------- 脚本来源与读取 ----------

  /**
   * 解析导入脚本的绝对路径。
   * 注意：宿主 ctx.fs.writeFile / deleteFile 会把相对路径解析到插件目录，
   * 但 ctx.fs.readTextFile 对相对路径按进程工作目录解析（实测旧版宿主如此），
   * 因此读取导入脚本时必须使用插件目录内的绝对路径。
   */
  async _resolveImportedScriptPath() {
    if (this._importedScriptPath) return this._importedScriptPath
    try {
      const plugins = this.ctx && this.ctx.electron && this.ctx.electron.plugins
      const id = this.ctx && typeof this.ctx.id === 'string' && this.ctx.id ? this.ctx.id : ''
      if (plugins && typeof plugins.getDirectory === 'function' && id) {
        const root = await plugins.getDirectory()
        if (typeof root === 'string' && root) {
          const sep = root.includes('\\') ? '\\' : '/'
          const resolved = root.replace(/[\\/]+$/, '') + sep + id + sep + 'imported' + sep + 'script.js'
          this._importedScriptPath = resolved
          return resolved
        }
      }
    } catch (err) {
      this.logger.debug('获取插件目录失败，改用相对路径读取导入脚本：' + errorMessage(err))
    }
    return IMPORTED_SCRIPT_FILE
  }

  async _readImportedScript() {
    if (!this.importedMeta) return { ok: false, error: '尚未导入 LX 脚本' }
    const fs = this.ctx && this.ctx.fs
    if (!fs || typeof fs.readTextFile !== 'function') return { ok: false, error: '宿主未提供 ctx.fs.readTextFile' }
    const scriptPath = await this._resolveImportedScriptPath()
    let res
    try {
      res = await fs.readTextFile(scriptPath, { maxBytes: MAX_IMPORT_BYTES })
    } catch (err) {
      return { ok: false, error: '读取导入脚本失败：' + errorMessage(err) }
    }
    if (!res || typeof res !== 'object') return { ok: false, error: '读取导入脚本失败：宿主未返回结果' }
    if (res.ok === false) return { ok: false, error: res.error ? String(res.error) : '读取导入脚本失败' }
    if (res.truncated) return { ok: false, error: '导入脚本超过读取上限，可能已损坏' }
    const content = typeof res.content === 'string' ? res.content : ''
    if (!content.trim()) return { ok: false, error: '导入脚本内容为空' }
    return { ok: true, content, size: Number.isFinite(Number(res.size)) ? Number(res.size) : content.length }
  }

  async getActiveScript() {
    if (this.activeSource === 'imported') {
      const loaded = await this._readImportedScript()
      const meta = this.importedMeta
      if (loaded.ok) {
        const parsed = parseScriptMeta(loaded.content)
        const name = meta && meta.name ? meta.name : (parsed.name || '导入脚本')
        return {
          source: 'imported',
          sourceId: 'imported',
          name,
          text: loaded.content,
          key: 'imported:' + (meta ? meta.importedAt : 0) + ':' + loaded.size,
          meta: { ...parsed, name },
        }
      }
      this.lastError = '导入脚本读取失败，已回退内置脚本：' + loaded.error
      this.logger.warn(this.lastError)
      // 回退默认内置脚本，保证兜底能力
    }
    const activeId = this.activeSource === 'imported' ? this.defaultBuiltinId : this.activeSource
    const builtin = this._builtinMap.get(activeId) || this.defaultBuiltin
    return {
      source: 'builtin',
      sourceId: builtin.id,
      name: builtin.info.name,
      text: builtin.source,
      key: builtin.key,
      meta: { ...builtin.info },
    }
  }

  async validateScriptText(text, options) {
    if (this.disposed) return { ok: false, error: '插件已停用' }
    const opts = options || {}
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : VALIDATE_INIT_TIMEOUT_MS
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: '脚本内容为空' }
    const byteLength = new TextEncoder().encode(text).byteLength
    if (byteLength > MAX_IMPORT_BYTES) {
      return { ok: false, error: '脚本过大（' + formatBytes(byteLength) + '），最大支持 ' + formatBytes(MAX_IMPORT_BYTES) }
    }
    try {
      // 仅编译不执行：提前暴露语法错误
      // eslint-disable-next-line no-new-func
      new Function(text)
    } catch (err) {
      return { ok: false, error: '脚本存在语法错误：' + errorMessage(err) }
    }

    let sandbox = null
    try {
      sandbox = new LxSandbox({
        bridgeBase64: this.bridgeBase64,
        request: (requestOptions) => this._hostRequest(requestOptions),
        checkRequestAllowed: (url, parsed) => this._checkRequestAllowed(url, parsed),
        logger: createNoCacheLogger(silentLogger),
        initTimeoutMs: timeoutMs,
      })
      const info = await sandbox.init(text, { timeoutMs })
      const sources = info && info.sources && typeof info.sources === 'object' ? info.sources : {}
      if (!sources.kg) return { ok: false, error: '脚本未声明可用的酷狗（kg）音源' }
      return { ok: true, sources, meta: parseScriptMeta(text) }
    } catch (err) {
      return { ok: false, error: errorMessage(err) || '脚本初始化失败' }
    } finally {
      if (sandbox) {
        try { sandbox.dispose('校验结束') } catch (err) { /* 忽略 */ }
      }
    }
  }

  async importScriptText(rawText, fileName) {
    if (this.disposed) return { ok: false, error: '插件已停用' }
    const text = typeof rawText === 'string' ? rawText : ''
    if (!text.trim()) return { ok: false, error: '脚本内容为空' }
    const byteLength = new TextEncoder().encode(text).byteLength
    if (byteLength > MAX_IMPORT_BYTES) {
      return { ok: false, error: '脚本过大（' + formatBytes(byteLength) + '），最大支持 ' + formatBytes(MAX_IMPORT_BYTES) }
    }
    const validation = await this.validateScriptText(text)
    if (!validation.ok) return validation
    if (this.disposed) return { ok: false, error: '插件已停用' }

    const fs = this.ctx && this.ctx.fs
    if (!fs || typeof fs.writeFile !== 'function') return { ok: false, error: '宿主未提供 ctx.fs.writeFile' }
    let writeResult
    try {
      writeResult = await fs.writeFile(IMPORTED_SCRIPT_FILE, text, { overwrite: true })
    } catch (err) {
      return { ok: false, error: '保存脚本失败：' + errorMessage(err) }
    }
    if (!writeResult || writeResult.ok === false) {
      return { ok: false, error: '保存脚本失败：' + (writeResult && writeResult.error ? String(writeResult.error) : '未知错误') }
    }

    const parsed = parseScriptMeta(text)
    const baseName = String(fileName || IMPORTED_SCRIPT_FILE).split(/[\\/]/).pop() || 'script.js'
    const meta = {
      name: parsed.name || baseName,
      version: parsed.version || '',
      author: parsed.author || '',
      description: parsed.description || '',
      homepage: parsed.homepage || '',
      fileName: baseName,
      size: byteLength,
      importedAt: Date.now(),
    }
    this.importedMeta = meta
    this.settings = { ...this.settings, activeSource: 'imported' }
    this.lastError = ''
    this.resetSandbox('已导入新的 LX 脚本')
    await Promise.all([this._persistImportedMeta(), this._persistSettings()])
    this._notify()
    return { ok: true, meta: { ...meta }, sources: validation.sources }
  }

  async removeImportedScript() {
    if (this.disposed) return { ok: false, error: '插件已停用' }
    const fs = this.ctx && this.ctx.fs
    if (fs && typeof fs.deleteFile === 'function') {
      try {
        const res = await fs.deleteFile(IMPORTED_SCRIPT_FILE)
        if (res && res.ok === false) this.logger.warn('删除导入脚本文件失败：' + String(res.error || '未知错误'))
      } catch (err) {
        this.logger.warn('删除导入脚本文件失败：' + errorMessage(err))
      }
    }
    this.importedMeta = null
    this.settings = { ...this.settings, activeSource: this.defaultBuiltinId }
    this.lastError = ''
    this.resetSandbox('已移除导入脚本')
    await Promise.all([this._persistImportedMeta(), this._persistSettings()])
    this._notify()
    return { ok: true }
  }

  // ---------- 沙箱生命周期 ----------

  _sandboxError(message, code) {
    const error = new Error(message)
    if (code) error.code = code
    return error
  }

  _hostRequest(options) {
    const net = this.ctx && this.ctx.net
    if (!net || typeof net.request !== 'function') {
      return Promise.reject(new Error('宿主未提供 ctx.net.request，无法发起网络请求'))
    }
    return net.request(options)
  }

  _checkRequestAllowed(url, parsed) {
    const settings = this.settings || DEFAULT_SETTINGS
    if (settings.allowThirdParty !== false) return ''
    let hostname = parsed && typeof parsed.hostname === 'string' ? parsed.hostname : ''
    if (!hostname) {
      try { hostname = new URL(url).hostname } catch (err) { hostname = '' }
    }
    hostname = hostname.toLowerCase().replace(/\.$/, '')
    if (isOfficialKugouHost(hostname)) return ''
    return '已在插件设置中关闭“允许第三方换源兜底”，已拦截对 ' + (hostname || '未知主机') + ' 的请求（仅允许酷狗官方域名 *.kugou.com）'
  }

  _disposeSandboxOnly(reason) {
    const old = this.sandbox
    this.sandbox = null
    this.sandboxKey = ''
    this.sandboxSources = {}
    this.sandboxMeta = null
    if (old) {
      try { old.dispose(reason || '沙箱已关闭') } catch (err) { /* 忽略 */ }
    }
  }

  resetSandbox(reason) {
    this._epoch++
    this._scriptCache = null
    this._ensurePromise = null
    this._disposeSandboxOnly(reason || '沙箱已重置')
  }

  async ensureSandbox() {
    if (this.disposed) throw this._sandboxError('插件已停用，沙箱不可用', 'LX_PLUGIN_DISPOSED')
    if (this.sandbox && this.sandbox.isReady && this._scriptCache && this._scriptCache.key === this.sandboxKey) {
      return { sandbox: this.sandbox, sources: this.sandboxSources, script: this._scriptCache }
    }
    if (this._ensurePromise) return this._ensurePromise

    const epoch = this._epoch
    const promise = (async () => {
      const script = await this.getActiveScript()
      if (epoch !== this._epoch || this.disposed) throw this._sandboxError('沙箱已重置', 'LX_SANDBOX_DISPOSED')
      if (this.sandbox && this.sandbox.isReady && this.sandboxKey === script.key) {
        this._scriptCache = { ...script, text: script.text }
        this._scriptCache.key = script.key
        return { sandbox: this.sandbox, sources: this.sandboxSources, script }
      }
      this._disposeSandboxOnly('脚本来源已切换')

      const sandbox = new LxSandbox({
        bridgeBase64: this.bridgeBase64,
        request: (requestOptions) => this._hostRequest(requestOptions),
        checkRequestAllowed: (url, parsed) => this._checkRequestAllowed(url, parsed),
        logger: this.logger,
        initTimeoutMs: INIT_TIMEOUT_MS,
        callTimeoutMs: CALL_TIMEOUT_MS,
      })
      this.sandbox = sandbox
      this.sandboxKey = script.key
      this.sandboxSources = {}
      this.sandboxMeta = script.meta

      try {
        const info = await sandbox.init(script.text, { timeoutMs: INIT_TIMEOUT_MS })
        if (epoch !== this._epoch || this.disposed || this.sandbox !== sandbox) {
          try { sandbox.dispose('沙箱已失效') } catch (err) { /* 忽略 */ }
          throw this._sandboxError('沙箱已重置', 'LX_SANDBOX_DISPOSED')
        }
        this.sandboxSources = info && info.sources && typeof info.sources === 'object' ? info.sources : {}
        this._scriptCache = { ...script }
        this.lastError = ''
        this.logger.info('沙箱已就绪，脚本来源：' + script.sourceId + '（' + script.name + '），声明音质：' + JSON.stringify(this._getDeclaredQualities()))
        this._notify()
        return { sandbox, sources: this.sandboxSources, script }
      } catch (err) {
        if (this.sandbox === sandbox) {
          this.sandbox = null
          this.sandboxKey = ''
          this.sandboxSources = {}
          this.sandboxMeta = null
        }
        try { sandbox.dispose('初始化失败') } catch (e) { /* 忽略 */ }
        throw err
      }
    })()

    this._ensurePromise = promise
    const clear = () => { if (this._ensurePromise === promise) this._ensurePromise = null }
    promise.then(clear, clear)
    return promise
  }

  _getDeclaredQualities(sources) {
    const all = sources || this.sandboxSources
    const kg = all && all.kg && typeof all.kg === 'object' ? all.kg : null
    const qualitys = kg && Array.isArray(kg.qualitys) ? kg.qualitys : []
    return ['128k', '320k', 'flac', 'flac24bit'].filter((item) => qualitys.includes(item))
  }

  // ---------- 解析 ----------

  _recordResolve(record) {
    if (this.disposed) return
    const plain = { ...record }
    this.recentRecords.unshift(plain)
    if (this.recentRecords.length > MAX_RECENT_RECORDS) this.recentRecords.length = MAX_RECENT_RECORDS
    this._persistRecords()
  }

  async resolve(context) {
    if (this.disposed) return null
    const ctx = context && typeof context === 'object' ? context : {}
    const track = ctx.track
    if (!isKugouFallbackTrack(track)) return null
    const hash = String(track.hash).trim().toLowerCase()
    const hostQuality = normalizeHostQuality(ctx.quality)
    const key = hash + ':' + hostQuality + ':' + this._epoch
    const existing = this._inflight.get(key)
    if (existing) return existing

    const promise = this._resolveAndRecord(track, hash, hostQuality, ctx)
      .catch((err) => {
        this.logger.error('解析时出现未预期异常', err)
        return null
      })
      .finally(() => {
        if (this._inflight.get(key) === promise) this._inflight.delete(key)
      })
    this._inflight.set(key, promise)
    return promise
  }

  async _resolveAndRecord(track, hash, hostQuality, context) {
    const started = Date.now()
    const title = truncateText(String(track.name || track.title || '').trim(), 80)
    const artist = truncateText(pickSinger(track), 80)
    const activeId = this.activeSource
    const activeCategory = activeId === 'imported' ? 'imported' : 'builtin'
    const recordBase = {
      time: started,
      hash,
      title,
      artist,
      source: activeCategory,
      sourceId: activeId,
      sourceName: this._sourceName(activeId),
      requestedQuality: hostQuality,
      requestedLxQuality: '',
      quality: '',
      ok: false,
      elapsedMs: 0,
      url: '',
      urlHost: '',
      error: '',
    }

    let sourceUsed = activeCategory
    let sourceIdUsed = activeId
    let sourceNameUsed = recordBase.sourceName
    let requestedLxQuality = ''
    try {
      const ready = await this.ensureSandbox()
      sourceUsed = ready.script.source
      sourceIdUsed = ready.script.sourceId || activeId
      sourceNameUsed = ready.script.name || this._sourceName(sourceIdUsed)
      const declared = this._getDeclaredQualities(ready.sources)
      const chain = LX_FALLBACK_CHAIN.filter((item) => declared.includes(item))
      if (!chain.length) {
        throw new Error(
          '脚本未声明受支持的酷狗音质（支持 ' + LX_FALLBACK_CHAIN.join(' / ') + '，脚本声明：' + (declared.length ? declared.join(' / ') : '无') + '）',
        )
      }

      const musicInfo = buildLxMusicInfo(track)
      if (!musicInfo.hash || !hash) throw new Error('曲目缺少有效的酷狗 hash')

      const deadline = started + RESOLVE_BUDGET_MS
      const errors = []
      for (const lxQuality of chain) {
        const remaining = deadline - Date.now()
        if (remaining < 300) {
          errors.push(lxQuality + '：超出总时间预算')
          break
        }
        const perCallTimeout = Math.min(CALL_TIMEOUT_MS, remaining)
        requestedLxQuality = lxQuality
        try {
          const rawUrl = await ready.sandbox.call({
            source: 'kg',
            action: 'musicUrl',
            quality: lxQuality,
            musicInfo,
            timeoutMs: perCallTimeout,
          })
          const url = this._validateResultUrl(rawUrl)
          const mappedQuality = LX_TO_HOST_QUALITY[lxQuality] || '128'
          const elapsedMs = Date.now() - started
          this._recordResolve({
            ...recordBase,
            source: sourceUsed,
            sourceId: sourceIdUsed,
            sourceName: sourceNameUsed,
            requestedLxQuality: lxQuality,
            quality: mappedQuality,
            ok: true,
            elapsedMs,
            url: truncateText(url, 500),
            urlHost: safeUrlHost(url),
            error: '',
          })
          this.logger.info(
            '解析成功：' + (title || hash) + '，' + hostQuality + '→' + lxQuality + '（返回 ' + mappedQuality + '），' + elapsedMs + ' ms，来源 ' + sourceNameUsed + '（' + sourceIdUsed + '）',
          )
          return {
            url,
            quality: mappedQuality,
            effect: 'none',
            sourceKind: 'plugin',
          }
        } catch (err) {
          const message = errorMessage(err)
          errors.push(lxQuality + '：' + message)
          const isTimeout = !!(err && err.code === 'LX_CALL_TIMEOUT')
          const sandboxGone = !!(err && err.code === 'LX_SANDBOX_DISPOSED') || !this.sandbox || !this.sandbox.isReady
          if (isTimeout) this.resetSandbox('脚本取链超时（' + perCallTimeout + ' ms）')
          if (isTimeout || sandboxGone) break
        }
      }
      throw new Error(errors.join('；') || '脚本未返回可用地址')
    } catch (err) {
      const message = errorMessage(err)
      const elapsedMs = Date.now() - started
      this.lastError = truncateText(message, 600)
      this._recordResolve({
        ...recordBase,
        source: sourceUsed,
        sourceId: sourceIdUsed,
        sourceName: sourceNameUsed,
        requestedLxQuality,
        ok: false,
        elapsedMs,
        error: truncateText(message, 600),
      })
      this.logger.warn('解析失败：' + (title || hash) + '（' + hostQuality + '），' + elapsedMs + ' ms，' + truncateText(message, 300))
      return null
    }
  }

  _validateResultUrl(rawUrl) {
    if (typeof rawUrl !== 'string') throw new Error('脚本返回的 URL 不是字符串')
    const url = rawUrl.trim()
    if (!url) throw new Error('脚本返回了空 URL')
    if (url.length > 2048) throw new Error('脚本返回的 URL 过长（' + url.length + ' 字符）')
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('脚本返回的 URL 不是合法的 http/https 地址')
    return url
  }

  // ---------- 测试 ----------

  async testActiveScript(hostQuality) {
    const quality = normalizeHostQuality(hostQuality)
    const startedAt = Date.now()
    let result = null
    let unexpected = ''
    try {
      result = await this.resolve({ track: TEST_TRACK, quality, effect: 'none', forceReload: true, position: 'final-fallback' })
    } catch (err) {
      unexpected = errorMessage(err)
    }
    // resolve 内部已记录；按时间和 hash 找到对应记录
    let record = null
    for (const item of this.recentRecords) {
      if (item && item.hash === TEST_TRACK.hash.toLowerCase() && item.time >= startedAt) {
        record = { ...item }
        break
      }
    }
    if (!record) {
      const activeId = this.activeSource
      record = {
        time: startedAt,
        hash: TEST_TRACK.hash.toLowerCase(),
        title: TEST_TRACK.name,
        artist: TEST_TRACK.artist,
        source: activeId === 'imported' ? 'imported' : 'builtin',
        sourceId: activeId,
        sourceName: this._sourceName(activeId),
        requestedQuality: quality,
        requestedLxQuality: '',
        quality: '',
        ok: false,
        elapsedMs: Date.now() - startedAt,
        url: '',
        urlHost: '',
        error: truncateText(unexpected || this.lastError || '未得到解析结果', 600),
      }
    }
    return { ok: !!result, result: result || null, record }
  }

  // ---------- 清理 ----------

  dispose(reason) {
    if (this.disposed) return
    this.disposed = true
    this._epoch++
    this._scriptCache = null
    this._ensurePromise = null
    this._inflight.clear()
    this._disposeSandboxOnly(reason || '插件已停用')
    this._listeners.clear()
  }
}

export default KgLxRuntime
