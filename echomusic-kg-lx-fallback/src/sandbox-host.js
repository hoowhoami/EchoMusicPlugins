/**
 * 隐藏 iframe 沙箱宿主：负责创建隔离的执行环境，并通过 postMessage 与沙箱内的
 * LX 兼容层（src/bridge.js）通信。
 *
 * 安全边界：
 *   - iframe 使用 sandbox="allow-scripts"（无 allow-same-origin），脚本运行在不透明源中，
 *     无法访问宿主 DOM、Cookie、localStorage；
 *   - 文档内嵌 CSP：default-src 'none' + connect-src 'none'，禁止脚本直接 fetch/XHR/WebSocket，
 *     所有网络请求都必须通过 postMessage RPC 交给宿主，由宿主校验后使用 ctx.net.request 发出；
 *   - 宿主侧维护每次初始化生成的随机 token，并校验消息来源必须是本 iframe 的 contentWindow。
 */

const BLOCKED_REQUEST_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK'])
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'PATCH', 'OPTIONS'])
const MAX_REQUEST_HEADER_COUNT = 64
const MAX_REQUEST_HEADER_LENGTH = 4096
const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024

const CSP_META = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'none'",
  "img-src 'none'",
  "media-src 'none'",
  "font-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const noopLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

const randomToken = () => {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += (bytes[i] + 0x100).toString(16).slice(1)
  return out
}

const randomId = () => randomToken().slice(0, 12)

const errorInfo = (err) => {
  if (!err) return { name: 'Error', message: '未知错误' }
  if (typeof err === 'string') return { name: 'Error', message: err }
  return {
    name: typeof err.name === 'string' && err.name ? err.name : 'Error',
    message: typeof err.message === 'string' && err.message ? err.message : String(err),
    code: err.code !== undefined && err.code !== null ? String(err.code) : undefined,
  }
}

const normalizeHostHeader = (headers, fallbackValue) => {
  if (!headers || typeof headers !== 'object') return fallbackValue
  if (Array.isArray(headers)) {
    const out = Array.isArray(fallbackValue) ? [] : {}
    for (const pair of headers) {
      if (!Array.isArray(pair) || pair.length < 2) continue
      const key = String(pair[0] || '').trim()
      if (!key) continue
      if (Array.isArray(out)) out.push([key, String(pair[1])])
      else out[key] = String(pair[1])
    }
    return out
  }
  return headers
}

const toArrayBuffer = (data) => {
  if (data === undefined || data === null) return new ArrayBuffer(0)
  if (data instanceof ArrayBuffer) return data
  if (typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer) {
    const copy = new Uint8Array(data.byteLength)
    copy.set(new Uint8Array(data))
    return copy.buffer
  }
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    const copy = new Uint8Array(view.byteLength)
    copy.set(view)
    return copy.buffer
  }
  if (typeof data === 'string') {
    const encoded = new TextEncoder().encode(data)
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength)
  }
  // 极少数情况下（例如 JSON 解析回退）把对象按 JSON 文本返回
  try {
    const encoded = new TextEncoder().encode(JSON.stringify(data))
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength)
  } catch (e) {
    return new ArrayBuffer(0)
  }
}

export class LxSandbox {
  /**
   * @param {object} options
   * @param {string} options.bridgeBase64  打包后的 bridge IIFE（base64 编码的 UTF-8 字节）
   * @param {(options: object) => Promise<any>} options.request  宿主 ctx.net.request 适配函数
   * @param {(url: string) => string} [options.checkRequestAllowed]  返回非空字符串表示拦截原因
   * @param {object} [options.logger]
   * @param {number} [options.initTimeoutMs]
   * @param {number} [options.callTimeoutMs]
   * @param {number} [options.maxResponseBytes]
   * @param {number} [options.maxPendingRequests]
   */
  constructor(options) {
    const opts = options || {}
    if (typeof opts.bridgeBase64 !== 'string' || !opts.bridgeBase64) {
      throw new Error('LxSandbox 缺少 bridgeBase64')
    }
    if (typeof opts.request !== 'function') {
      throw new Error('LxSandbox 缺少 request 适配函数')
    }
    this.bridgeBase64 = opts.bridgeBase64
    this.request = opts.request
    this.checkRequestAllowed = typeof opts.checkRequestAllowed === 'function' ? opts.checkRequestAllowed : () => ''
    this.logger = opts.logger || noopLogger
    this.initTimeoutMs = Number.isFinite(opts.initTimeoutMs) ? opts.initTimeoutMs : 5000
    this.callTimeoutMs = Number.isFinite(opts.callTimeoutMs) ? opts.callTimeoutMs : 12000
    this.maxResponseBytes = Number.isFinite(opts.maxResponseBytes) ? opts.maxResponseBytes : 8 * 1024 * 1024
    this.maxPendingRequests = Number.isFinite(opts.maxPendingRequests) ? opts.maxPendingRequests : 24

    this.state = 'idle' // idle | booting | initializing | ready | disposed
    this.sources = {}
    this.lastScriptError = ''
    this.iframe = null
    this.token = ''

    this._initPromise = null
    this._initSettle = null
    this._initTimer = 0
    this._initRetryTimer = 0
    this._scriptText = ''

    this._callSeq = 0
    this._pendingCalls = new Map()
    this._pendingRequests = new Map() // requestId -> { controller }
    this._frameRef = null

    this._onMessage = (event) => {
      try {
        this._handleMessage(event)
      } catch (err) {
        this._log('warn', '处理沙箱消息失败：' + (err && err.message ? err.message : String(err)))
      }
    }
  }

  get isReady() {
    return this.state === 'ready'
  }

  _log(level, ...args) {
    try {
      const fn = this.logger && typeof this.logger[level] === 'function' ? this.logger[level] : null
      if (fn) fn(...args)
    } catch (e) { /* 忽略日志错误 */ }
  }

  _buildSrcdoc() {
    // 只包含固定引导脚本与 base64 数据，不直接内嵌任何未经编码的脚本文本
    return [
      '<!doctype html><html><head><meta charset="utf-8">',
      '<meta http-equiv="Content-Security-Policy" content="' + CSP_META + '">',
      '</head><body><script>',
      '(function(){try{',
      'var b=atob("' + this.bridgeBase64 + '");',
      'var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);',
      '(0,eval)(new TextDecoder("utf-8").decode(u));',
      '}catch(e){try{window.parent.postMessage({__kgLx:true,type:"boot-error",token:"",message:String(e&&e.message||e)},"*")}catch(_){}}',
      '})();',
      '</script></body></html>',
    ].join('')
  }

  _postToFrame(message) {
    const frame = this.iframe
    if (!frame || this.state === 'disposed') return false
    const win = frame.contentWindow
    if (!win) return false
    try {
      const payload = { __kgLx: true, token: this.token || '', ...message }
      win.postMessage(payload, '*')
      return true
    } catch (err) {
      this._log('debug', '向沙箱发送消息失败：' + (err && err.message ? err.message : String(err)))
      return false
    }
  }

  /**
   * 启动沙箱并运行脚本，等待脚本发送 inited。
   * @param {string} scriptText
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<{ sources: Record<string, any> }>}
   */
  init(scriptText, options) {
    if (this.state !== 'idle') {
      return Promise.reject(new Error('沙箱已经初始化过或已销毁'))
    }
    const opts = options || {}
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : this.initTimeoutMs
    this.state = 'booting'
    this._scriptText = typeof scriptText === 'string' ? scriptText : ''
    this.token = randomToken()

    this._initPromise = new Promise((resolve, reject) => {
      this._initSettle = { resolve, reject }
    })

    window.addEventListener('message', this._onMessage)

    let frame
    try {
      frame = document.createElement('iframe')
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.setAttribute('aria-hidden', 'true')
      frame.setAttribute('tabindex', '-1')
      frame.style.cssText = 'display:none !important;width:0;height:0;border:0;position:fixed;left:-9999px;top:-9999px;visibility:hidden;'
      frame.srcdoc = this._buildSrcdoc()
      this.iframe = frame
      this._frameRef = frame
      const host = document.body || document.documentElement
      host.appendChild(frame)
    } catch (err) {
      this._failInit('无法创建沙箱 iframe：' + (err && err.message ? err.message : String(err)))
      return this._initPromise
    }

    this._initTimer = setTimeout(() => {
      this._failInit('脚本初始化超时（' + timeoutMs + ' ms 内未发送 inited）')
    }, timeoutMs)

    // 兜底：如果 ready 消息因为极端时序丢失，定时重发 init；bridge 会忽略重复 init
    this._initRetryTimer = setInterval(() => {
      if (this.state !== 'booting' && this.state !== 'initializing') return
      this._sendInit()
    }, 400)

    return this._initPromise
  }

  _sendInit() {
    if (!this._scriptText && !this.iframe) return
    this._postToFrame({ type: 'init', token: this.token, script: this._scriptText })
  }

  _clearInitTimers() {
    if (this._initTimer) {
      clearTimeout(this._initTimer)
      this._initTimer = 0
    }
    if (this._initRetryTimer) {
      clearInterval(this._initRetryTimer)
      this._initRetryTimer = 0
    }
  }

  _failInit(message, code) {
    if (this.state === 'disposed') return
    const error = new Error(message || '脚本初始化失败')
    if (code) error.code = code
    this.state = 'disposed'
    const settle = this._initSettle
    this._initSettle = null
    this._initPromise = null
    this._releaseFrame()
    if (settle) {
      try { settle.reject(error) } catch (e) { /* 忽略 */ }
    }
  }

  _releaseFrame() {
    this._clearInitTimers()
    // 拒绝所有未完成的取链调用
    for (const [id, entry] of Array.from(this._pendingCalls.entries())) {
      this._pendingCalls.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      const error = new Error(this._disposeReason || '沙箱已关闭')
      error.code = 'LX_SANDBOX_DISPOSED'
      try { entry.reject(error) } catch (e) { /* 忽略 */ }
    }
    // 中止所有未完成的网络请求
    for (const [id, pending] of Array.from(this._pendingRequests.entries())) {
      this._pendingRequests.delete(id)
      try { pending.controller.abort() } catch (e) { /* 忽略 */ }
    }
    try { window.removeEventListener('message', this._onMessage) } catch (e) { /* 忽略 */ }
    const frame = this.iframe
    this.iframe = null
    if (frame) {
      try { frame.srcdoc = '' } catch (e) { /* 忽略 */ }
      try { frame.remove() } catch (e) { /* 忽略 */ }
    }
  }

  /**
   * 调用脚本的 musicUrl 处理器。
   * @param {{ quality: string, musicInfo: object, source?: string, action?: string, timeoutMs?: number }} params
   * @returns {Promise<string>} 可播放的 http(s) URL
   */
  call(params) {
    if (this.state !== 'ready') {
      const error = new Error('沙箱尚未就绪或已关闭')
      error.code = 'LX_SANDBOX_NOT_READY'
      return Promise.reject(error)
    }
    const opts = params || {}
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : this.callTimeoutMs
    const id = 'call_' + (++this._callSeq) + '_' + randomId()
    const request = {
      source: typeof opts.source === 'string' ? opts.source : 'kg',
      action: typeof opts.action === 'string' ? opts.action : 'musicUrl',
      info: {
        type: opts.quality,
        musicInfo: opts.musicInfo,
      },
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this._pendingCalls.get(id)
        if (!entry) return
        this._pendingCalls.delete(id)
        const error = new Error('脚本取链超时（' + timeoutMs + ' ms）')
        error.code = 'LX_CALL_TIMEOUT'
        reject(error)
      }, timeoutMs)
      this._pendingCalls.set(id, { resolve, reject, timer, timeoutMs })
      const sent = this._postToFrame({ type: 'call', id, request })
      if (!sent) {
        this._pendingCalls.delete(id)
        clearTimeout(timer)
        const error = new Error('无法向沙箱发送取链请求')
        error.code = 'LX_SANDBOX_NOT_READY'
        reject(error)
      }
    })
  }

  /**
   * 立即销毁沙箱（移除 iframe、清理定时器、中止网络请求、拒绝所有等待中的 Promise）。
   */
  dispose(reason) {
    if (this.state === 'disposed') return
    this._disposeReason = typeof reason === 'string' && reason ? reason : '沙箱已关闭'
    const wasReady = this.state === 'ready'
    if (wasReady) {
      try { this._postToFrame({ type: 'dispose' }) } catch (e) { /* 忽略 */ }
    }
    this.state = 'disposed'
    const settle = this._initSettle
    this._initSettle = null
    this._initPromise = null
    this._releaseFrame()
    if (settle) {
      const error = new Error(this._disposeReason)
      error.code = 'LX_SANDBOX_DISPOSED'
      try { settle.reject(error) } catch (e) { /* 忽略 */ }
    }
  }

  _handleMessage(event) {
    if (!this.iframe || event.source !== this.iframe.contentWindow) return
    const data = event.data
    if (!data || typeof data !== 'object' || data.__kgLx !== true) return
    const type = data.type

    if (type === 'ready' || type === 'boot-error') {
      // 这两类消息可能早于 init 发出，此时 bridge 端 token 为空
      if (type === 'boot-error') {
        this._failInit('沙箱引导失败：' + String(data.message || '未知错误'), 'LX_BOOT_ERROR')
        return
      }
      if (this.state === 'booting') {
        this.state = 'initializing'
        this._sendInit()
      }
      return
    }

    if (!this.token || data.token !== this.token) return

    switch (type) {
      case 'log': {
        const level = ['log', 'info', 'warn', 'error', 'debug'].includes(data.level) ? data.level : 'log'
        const args = Array.isArray(data.args) ? data.args.map((item) => String(item)) : []
        const mapped = level === 'log' ? 'info' : level
        this._log(mapped === 'debug' ? 'debug' : mapped, '[脚本]', ...args)
        break
      }
      case 'inited': {
        if (this.state !== 'booting' && this.state !== 'initializing') break
        const payload = data.data && typeof data.data === 'object' ? data.data : null
        if (!data.status || !payload || typeof payload.sources !== 'object' || payload.sources === null) {
          this._failInit('脚本发送的 inited 数据无效', 'LX_INIT_INVALID')
          break
        }
        this.state = 'ready'
        this.sources = payload.sources
        this._clearInitTimers()
        const settle = this._initSettle
        this._initSettle = null
        if (settle) {
          try { settle.resolve({ sources: payload.sources }) } catch (e) { /* 忽略 */ }
        }
        break
      }
      case 'init-error': {
        if (this.state === 'booting' || this.state === 'initializing') {
          this._failInit(typeof data.message === 'string' && data.message ? data.message : '脚本初始化失败', 'LX_INIT_ERROR')
        }
        break
      }
      case 'script-error': {
        this.lastScriptError = typeof data.message === 'string' ? data.message : '脚本运行异常'
        this._log('warn', '[脚本异常]', this.lastScriptError)
        break
      }
      case 'update-alert': {
        const payload = data.data && typeof data.data === 'object' ? data.data : {}
        this._log('info', '[脚本更新提示]', String(payload.log || '').slice(0, 300))
        break
      }
      case 'result': {
        const entry = this._pendingCalls.get(data.id)
        if (!entry) break
        this._pendingCalls.delete(data.id)
        if (entry.timer) clearTimeout(entry.timer)
        if (data.ok && typeof data.url === 'string') {
          entry.resolve(data.url)
        } else {
          const error = new Error(typeof data.error === 'string' && data.error ? data.error : '脚本取链失败')
          error.code = 'LX_CALL_FAILED'
          entry.reject(error)
        }
        break
      }
      case 'net': {
        this._handleNetRequest(data)
        break
      }
      case 'net-abort': {
        const pending = this._pendingRequests.get(data.id)
        if (pending) {
          this._pendingRequests.delete(data.id)
          try { pending.controller.abort() } catch (e) { /* 忽略 */ }
        }
        break
      }
      case 'pong': {
        break
      }
      default:
        break
    }
  }

  _sendNetError(id, err) {
    this._postToFrame({ type: 'net-result', id, ok: false, error: errorInfo(err) })
  }

  async _handleNetRequest(message) {
    const id = typeof message.id === 'string' ? message.id : ''
    if (!id) return
    if (this._pendingRequests.has(id)) return
    if (this._pendingRequests.size >= this.maxPendingRequests) {
      this._sendNetError(id, new Error('沙箱内并发网络请求过多，请稍后重试'))
      return
    }

    const rawOptions = message.options && typeof message.options === 'object' ? message.options : {}
    const url = typeof message.url === 'string' ? message.url.trim() : ''

    // ---- 校验 URL 与请求方法 ----
    let parsed
    try {
      parsed = new URL(url)
    } catch (err) {
      this._sendNetError(id, new Error('请求 URL 无效'))
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      this._sendNetError(id, new Error('仅支持 http/https 协议'))
      return
    }
    if (parsed.username || parsed.password) {
      this._sendNetError(id, new Error('请求 URL 不能包含用户名或密码'))
      return
    }

    let blockedReason = ''
    try {
      blockedReason = this.checkRequestAllowed(url, parsed) || ''
    } catch (err) {
      blockedReason = err && err.message ? err.message : '请求被拦截'
    }
    if (blockedReason) {
      this._log('info', '[已拦截]', parsed.hostname, '-', blockedReason)
      this._sendNetError(id, new Error(blockedReason))
      return
    }

    const method = String(rawOptions.method || 'GET').toUpperCase()
    if (!ALLOWED_METHODS.has(method) || BLOCKED_REQUEST_METHODS.has(method)) {
      this._sendNetError(id, new Error('不支持的请求方法：' + method))
      return
    }

    // ---- 请求头 ----
    const headers = {}
    if (rawOptions.headers && typeof rawOptions.headers === 'object' && !Array.isArray(rawOptions.headers)) {
      let count = 0
      for (const key of Object.keys(rawOptions.headers)) {
        if (count >= MAX_REQUEST_HEADER_COUNT) break
        if (!key || /[\r\n]/.test(key)) continue
        let value = rawOptions.headers[key]
        if (value === undefined || value === null) continue
        value = Array.isArray(value) ? value.map((item) => String(item)).join(', ') : String(value)
        if (/[\r\n]/.test(value)) {
          this._sendNetError(id, new Error('请求头包含非法换行符'))
          return
        }
        if (value.length > MAX_REQUEST_HEADER_LENGTH) value = value.slice(0, MAX_REQUEST_HEADER_LENGTH)
        headers[key] = value
        count++
      }
    }

    // ---- 请求体 ----
    let body
    if (method !== 'GET' && method !== 'HEAD') {
      const bodyType = rawOptions.bodyType
      if (bodyType === 'string' && typeof rawOptions.body === 'string') {
        body = rawOptions.body
      } else if (bodyType === 'bytes' && rawOptions.body !== undefined && rawOptions.body !== null) {
        try {
          const view = rawOptions.body instanceof Uint8Array
            ? rawOptions.body
            : ArrayBuffer.isView(rawOptions.body)
              ? new Uint8Array(rawOptions.body.buffer, rawOptions.body.byteOffset, rawOptions.body.byteLength)
              : rawOptions.body instanceof ArrayBuffer
                ? new Uint8Array(rawOptions.body)
                : null
          if (!view) throw new Error('请求体格式无效')
          if (view.byteLength > MAX_REQUEST_BODY_BYTES) throw new Error('请求体过大')
          body = view
        } catch (err) {
          this._sendNetError(id, err)
          return
        }
      }
    }

    const timeoutMs = Math.max(100, Math.min(Number(rawOptions.timeoutMs) || 30000, 60000))
    const controller = new AbortController()
    this._pendingRequests.set(id, { controller })

    const requestOptions = {
      url,
      method,
      headers,
      responseType: 'arrayBuffer',
      timeoutMs,
      maxResponseBytes: this.maxResponseBytes,
      maxRedirects: 5,
      decompress: true,
      signal: controller.signal,
    }
    if (body !== undefined) requestOptions.body = body

    let response
    try {
      response = await this.request(requestOptions)
    } catch (err) {
      if (this._pendingRequests.delete(id)) {
        this._sendNetError(id, err)
      }
      return
    }
    if (!this._pendingRequests.delete(id)) return // 已被 abort 或沙箱销毁

    try {
      const status = Number(response && response.status) || 0
      const statusText = response && typeof response.statusText === 'string' ? response.statusText : ''
      const responseHeaders = normalizeHostHeader(response && response.headers, {})
      const buffer = toArrayBuffer(response && response.data)
      this._postToFrame({
        type: 'net-result',
        id,
        ok: true,
        status,
        statusText,
        headers: responseHeaders,
        body: buffer,
      })
    } catch (err) {
      this._sendNetError(id, err)
    }
  }
}

export default LxSandbox
