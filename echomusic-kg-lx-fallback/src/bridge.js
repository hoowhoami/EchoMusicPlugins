/**
 * 沙箱内运行的 LX Music v2 兼容层。
 *
 * 该文件由 scripts/build.mjs 打包为 IIFE 并内联进隐藏 iframe 的 srcdoc，
 * 与主窗口之间只通过 postMessage RPC 通信：
 *   - 网络请求：lx.request(...) -> postMessage(net) -> 主窗口 ctx.net.request
 *   - 取链请求：主窗口 postMessage(call) -> lx.on('request') 处理器 -> postMessage(result)
 * iframe 使用 sandbox="allow-scripts"（无 same-origin）与内嵌 CSP 禁止脚本直接联网。
 */
import { Buffer } from 'buffer'
import CryptoJS from 'crypto-js'
import pako from 'pako'
import forge from 'node-forge'

const LX_VERSION = '2.0.0'
const LX_ENV = 'desktop'
const EVENT_NAMES = {
  request: 'request',
  inited: 'inited',
  updateAlert: 'updateAlert',
}
const EVENT_NAME_LIST = Object.values(EVENT_NAMES)
const SUPPORTED_SOURCES = ['kg']
const SUPPORT_QUALITIES = {
  kg: ['128k', '320k', 'flac', 'flac24bit'],
}
const SUPPORT_ACTIONS = {
  kg: ['musicUrl'],
}
const MAX_URL_LENGTH = 2048
const MAX_NET_TIMEOUT_MS = 60000
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

let TOKEN = ''
let started = false
let destroyed = false
let activeCallId = null

const state = {
  initedSent: false,
  initSettled: false,
  failed: false,
  updateAlertSent: false,
}

const events = {
  request: null,
}

const pendingNet = new Map()
let netSeq = 0

// 暴露 Buffer 给部分脚本作为便利（标准 LX 主世界中并无全局 Buffer，脚本应使用 lx.utils.buffer）
try {
  globalThis.Buffer = Buffer
} catch (e) { /* 忽略 */ }

// ==================== 与宿主通信 ====================
const post = (message) => {
  try {
    const payload = { __kgLx: true, token: TOKEN, ...message }
    window.parent.postMessage(payload, '*')
  } catch (e) { /* 忽略序列化失败 */ }
}

const formatLogArg = (value) => {
  if (typeof value === 'string') return value.length > 500 ? value.slice(0, 500) + '…' : value
  if (value === null || value === undefined) return String(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Error) return (value.name || 'Error') + ': ' + (value.message || '')
  if (value instanceof Uint8Array) return '[Uint8Array ' + value.length + ']'
  try {
    const text = JSON.stringify(value)
    return text && text.length > 500 ? text.slice(0, 500) + '…' : String(text)
  } catch (e) {
    return '[object]'
  }
}

// 转发脚本的 console 输出到宿主日志
const consoleLevels = ['log', 'info', 'warn', 'error', 'debug']
for (const level of consoleLevels) {
  const original = typeof console[level] === 'function' ? console[level].bind(console) : null
  console[level] = (...args) => {
    try {
      post({ type: 'log', level, args: args.slice(0, 8).map(formatLogArg) })
    } catch (e) { /* 忽略 */ }
    if (original) {
      try { original(...args) } catch (e) { /* 忽略 */ }
    }
  }
}

// ==================== 元数据解析 ====================
const parseScriptMeta = (script) => {
  const meta = { name: '', description: '', version: '', author: '', homepage: '' }
  const head = String(script || '').slice(0, 30000)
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

// ==================== 字节 / 编码工具 ====================
const isArrayBufferLike = (value) => value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)

const toBuffer = (value, encoding) => {
  if (value === undefined || value === null) return Buffer.alloc(0)
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    return Buffer.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
  }
  if (isArrayBufferLike(value)) return Buffer.from(new Uint8Array(value))
  if (typeof value === 'string') return Buffer.from(value, encoding || 'utf8')
  if (Array.isArray(value)) return Buffer.from(value)
  if (typeof value === 'object' && typeof value.type === 'string' && typeof value.data === 'string') {
    return Buffer.from(value.data, value.type)
  }
  return Buffer.from(String(value), encoding || 'utf8')
}

const bytesToWordArray = (bytes) => {
  const words = []
  for (let i = 0; i < bytes.length; i++) {
    words[i >>> 2] |= (bytes[i] & 0xff) << (24 - (i % 4) * 8)
  }
  return CryptoJS.lib.WordArray.create(words, bytes.length)
}

const wordArrayToBuffer = (wordArray) => {
  const length = wordArray.sigBytes
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (wordArray.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff
  }
  return Buffer.from(bytes)
}

// ==================== lx.utils 实现 ====================
const cryptoUtils = {
  md5(value) {
    const bytes = toBuffer(value)
    return CryptoJS.MD5(bytesToWordArray(bytes)).toString(CryptoJS.enc.Hex)
  },
  randomBytes(size) {
    const length = Number(size)
    if (!Number.isInteger(length) || length < 0) throw new RangeError('randomBytes 的 size 必须是非负整数')
    const out = new Uint8Array(length)
    for (let offset = 0; offset < length; offset += 65536) {
      globalThis.crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + 65536)))
    }
    return Buffer.from(out)
  },
  aesEncrypt(buffer, mode, key, iv) {
    const match = /^aes-(128|192|256)-(cbc|ecb|ctr|cfb|ofb)$/i.exec(String(mode || ''))
    if (!match) throw new Error('不支持的 AES 模式: ' + String(mode))
    const keyBits = Number(match[1])
    const modeName = match[2].toLowerCase()
    const keyBytes = toBuffer(key)
    const expectedKeyBytes = keyBits / 8
    if (keyBytes.length !== expectedKeyBytes) {
      throw new RangeError('无效的 AES 密钥长度: ' + keyBytes.length + ' 字节，需要 ' + expectedKeyBytes + ' 字节')
    }
    const modes = {
      cbc: CryptoJS.mode.CBC,
      ecb: CryptoJS.mode.ECB,
      ctr: CryptoJS.mode.CTR,
      cfb: CryptoJS.mode.CFB,
      ofb: CryptoJS.mode.OFB,
    }
    const config = {
      mode: modes[modeName],
      padding: CryptoJS.pad.Pkcs7,
    }
    if (modeName !== 'ecb') {
      const ivBytes = toBuffer(iv)
      if (ivBytes.length !== 16) {
        throw new RangeError('无效的 AES IV 长度: ' + ivBytes.length + ' 字节，需要 16 字节')
      }
      config.iv = bytesToWordArray(ivBytes)
    }
    const encrypted = CryptoJS.AES.encrypt(
      bytesToWordArray(toBuffer(buffer)),
      bytesToWordArray(keyBytes),
      config,
    )
    return wordArrayToBuffer(encrypted.ciphertext)
  },
  rsaEncrypt(buffer, key) {
    // 对应 LX preload：RSA_NO_PADDING，明文左侧补零到 128 字节后做裸 RSA 模幂运算
    const data = toBuffer(buffer)
    if (data.length > 128) throw new RangeError('RSA 输入不能超过 128 字节')
    const pem = String(key || '')
    if (!pem) throw new Error('RSA 公钥不能为空')
    let publicKey
    if (/BEGIN CERTIFICATE/.test(pem)) {
      publicKey = forge.pki.certificateFromPem(pem).publicKey
    } else {
      publicKey = forge.pki.publicKeyFromPem(pem)
    }
    const modulus = BigInt('0x' + publicKey.n.toString(16))
    const exponent = BigInt('0x' + publicKey.e.toString(16))
    const padded = new Uint8Array(128)
    padded.set(data, 128 - data.length)
    let message = 0n
    for (let i = 0; i < padded.length; i++) message = (message << 8n) | BigInt(padded[i])
    let result = 1n
    let base = message % modulus
    let power = exponent
    while (power > 0n) {
      if (power & 1n) result = (result * base) % modulus
      base = (base * base) % modulus
      power >>= 1n
    }
    const output = new Uint8Array(128)
    for (let i = 127; i >= 0; i--) {
      output[i] = Number(result & 0xffn)
      result >>= 8n
    }
    return Buffer.from(output)
  },
}

const bufferUtils = {
  from(...args) {
    return Buffer.from(...args)
  },
  bufToString(buf, format) {
    // 与 LX preload 保持一致：Buffer.from(buf, 'binary').toString(format)
    const encoding = format === undefined || format === null ? 'utf8' : String(format)
    return Buffer.from(buf, 'binary').toString(encoding)
  },
}

const zlibUtils = {
  inflate(buf) {
    return Promise.resolve().then(() => {
      const input = new Uint8Array(toBuffer(buf))
      return Buffer.from(pako.inflate(input))
    })
  },
  deflate(data) {
    return Promise.resolve().then(() => {
      const input = new Uint8Array(toBuffer(data))
      return Buffer.from(pako.deflate(input))
    })
  },
}

// ==================== 网络请求 ====================
const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'PATCH', 'OPTIONS']
const DROP_REQUEST_HEADERS = new Set(['content-length', 'transfer-encoding', 'connection', 'upgrade', 'keep-alive', 'te', 'trailer', 'proxy-connection'])

const sanitizeHeaders = (headers) => {
  const out = {}
  if (!headers || typeof headers !== 'object') return out
  const entries = Array.isArray(headers) ? headers : Object.entries(headers)
  for (const pair of entries) {
    if (!Array.isArray(pair) && (!pair || typeof pair !== 'object')) continue
    const key = String(Array.isArray(pair) ? pair[0] : pair[0] ?? '').trim()
    if (!key) continue
    if (DROP_REQUEST_HEADERS.has(key.toLowerCase())) continue
    let value = Array.isArray(pair) ? pair[1] : pair[1]
    if (value === undefined || value === null) continue
    value = Array.isArray(value) ? value.map((item) => String(item)).join(', ') : String(value)
    if (value.length > 4096) value = value.slice(0, 4096)
    out[key] = value
  }
  return out
}

const hasHeader = (headers, name) => {
  const lower = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === lower)
}

const setHeaderIfAbsent = (headers, name, value) => {
  if (!hasHeader(headers, name)) headers[name] = value
}

const encodeUrlEncoded = (form) => {
  if (typeof form === 'string') return form
  if (!form || typeof form !== 'object') return ''
  return Object.keys(form)
    .filter((key) => form[key] !== undefined && form[key] !== null)
    .map((key) => encodeURIComponent(key) + '=' + encodeURIComponent(typeof form[key] === 'object' ? JSON.stringify(form[key]) : String(form[key])))
    .join('&')
}

const concatBytes = (chunks) => {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const textBytes = (text) => new TextEncoder().encode(String(text))

const buildMultipart = (formData) => {
  const boundary = '----KgLxBoundary' + Math.random().toString(16).slice(2) + Date.now().toString(16)
  const chunks = []
  const appendField = (key, rawValue) => {
    let value = rawValue
    let filename = null
    let contentType = null
    if (value && typeof value === 'object' && !(value instanceof Uint8Array) && !Buffer.isBuffer(value) && !isArrayBufferLike(value) && !ArrayBuffer.isView(value)) {
      filename = value.filename || value.fileName || null
      contentType = value.contentType || value.content_type || null
      if (value.buffer !== undefined) value = value.buffer
      else if (value.value !== undefined) value = value.value
    }
    let data
    let isBinary = false
    if (typeof value === 'string') {
      data = textBytes(value)
    } else if (Buffer.isBuffer(value) || value instanceof Uint8Array || ArrayBuffer.isView(value) || isArrayBufferLike(value)) {
      data = new Uint8Array(toBuffer(value))
      isBinary = true
    } else if (value === undefined || value === null) {
      data = textBytes('')
    } else {
      data = textBytes(String(value))
    }
    if (isBinary && !filename && !contentType) {
      filename = key
      contentType = 'application/octet-stream'
    }
    let header = '--' + boundary + '\r\nContent-Disposition: form-data; name="' + String(key).replace(/"/g, '%22') + '"'
    if (filename) header += '; filename="' + String(filename).replace(/"/g, '%22') + '"'
    header += '\r\n'
    if (contentType) header += 'Content-Type: ' + contentType + '\r\n'
    header += '\r\n'
    chunks.push(textBytes(header), data, textBytes('\r\n'))
  }
  if (formData && typeof formData === 'object') {
    for (const key of Object.keys(formData)) {
      const value = formData[key]
      if (Array.isArray(value)) {
        for (const item of value) appendField(key, item)
      } else {
        appendField(key, value)
      }
    }
  }
  chunks.push(textBytes('--' + boundary + '--\r\n'))
  return {
    body: concatBytes(chunks),
    contentType: 'multipart/form-data; boundary=' + boundary,
  }
}

const finishNet = (entry, error, payload) => {
  if (!entry || entry.done) return
  entry.done = true
  try {
    if (error) {
      entry.callback(error, null, null)
      return
    }
    const raw = payload.body ? Buffer.from(payload.body) : Buffer.alloc(0)
    const text = raw.toString('utf8')
    let body = text
    try {
      body = JSON.parse(text)
    } catch (e) { /* 保留字符串 */ }
    const resp = {
      statusCode: payload.status,
      statusMessage: payload.statusText || '',
      headers: payload.headers || {},
      bytes: raw.length,
      raw,
      body,
    }
    entry.callback(null, resp, body)
  } catch (err) {
    try { entry.callback(err instanceof Error ? err : new Error(String(err)), null, null) } catch (e) { /* 忽略 */ }
  }
}

const handleNetResult = (message) => {
  const entry = pendingNet.get(message.id)
  if (!entry) return
  pendingNet.delete(message.id)
  if (message.ok) {
    finishNet(entry, null, {
      status: message.status,
      statusText: message.statusText,
      headers: message.headers,
      body: message.body,
    })
  } else {
    const info = message.error && typeof message.error === 'object' ? message.error : { message: String(message.error || '网络请求失败') }
    const error = new Error(info.message || '网络请求失败')
    if (info.name) error.name = info.name
    if (info.code) error.code = info.code
    finishNet(entry, error)
  }
}

/**
 * 对应 LX preload 的 lx.request(url, { method = 'get', timeout, headers, body, form, formData }, callback)
 * 返回 abort 函数。
 */
const lxRequest = (url, options, callback) => {
  if (typeof options === 'function') {
    callback = options
    options = {}
  }
  const opts = options && typeof options === 'object' ? options : {}
  const cb = typeof callback === 'function' ? callback : () => {}
  const requestUrl = typeof url === 'string' ? url.trim() : ''
  if (!/^https?:\/\//i.test(requestUrl) || /\s/.test(requestUrl)) {
    Promise.resolve().then(() => { try { cb(new Error('请求 URL 必须是以 http:// 或 https:// 开头的合法地址')) } catch (e) { /* 忽略 */ } })
    return () => {}
  }
  const method = String(opts.method || 'get').toUpperCase()
  if (!ALLOWED_METHODS.includes(method)) {
    Promise.resolve().then(() => { try { cb(new Error('不支持的请求方法: ' + method)) } catch (e) { /* 忽略 */ } })
    return () => {}
  }
  const headers = sanitizeHeaders(opts.headers)
  let bodyValue
  let bodyType = 'none'
  try {
    if (method !== 'GET' && method !== 'HEAD') {
      if (opts.body !== undefined && opts.body !== null) {
        const rawBody = opts.body
        if (typeof rawBody === 'string') {
          bodyValue = rawBody
          bodyType = 'string'
        } else if (Buffer.isBuffer(rawBody) || rawBody instanceof Uint8Array || ArrayBuffer.isView(rawBody) || isArrayBufferLike(rawBody)) {
          bodyValue = new Uint8Array(toBuffer(rawBody))
          bodyType = 'bytes'
        } else if (typeof rawBody === 'object') {
          bodyValue = JSON.stringify(rawBody)
          bodyType = 'string'
          setHeaderIfAbsent(headers, 'Content-Type', 'application/json')
        } else {
          bodyValue = String(rawBody)
          bodyType = 'string'
        }
      } else if (opts.form !== undefined && opts.form !== null) {
        bodyValue = encodeUrlEncoded(opts.form)
        bodyType = 'string'
        setHeaderIfAbsent(headers, 'Content-Type', 'application/x-www-form-urlencoded')
      } else if (opts.formData !== undefined && opts.formData !== null) {
        const multipart = buildMultipart(opts.formData)
        bodyValue = multipart.body
        bodyType = 'bytes'
        setHeaderIfAbsent(headers, 'Content-Type', multipart.contentType)
      }
    }
  } catch (err) {
    Promise.resolve().then(() => { try { cb(err instanceof Error ? err : new Error(String(err))) } catch (e) { /* 忽略 */ } })
    return () => {}
  }

  let timeoutMs = MAX_NET_TIMEOUT_MS
  if (typeof opts.timeout === 'number' && Number.isFinite(opts.timeout) && opts.timeout > 0) {
    timeoutMs = Math.max(100, Math.min(Math.floor(opts.timeout), MAX_NET_TIMEOUT_MS))
  }

  const id = 'net_' + (++netSeq) + '_' + Math.random().toString(36).slice(2, 10)
  const entry = {
    id,
    callback: cb,
    done: false,
    callId: activeCallId,
  }
  pendingNet.set(id, entry)

  if (pendingNet.size > 48) {
    pendingNet.delete(id)
    Promise.resolve().then(() => { try { cb(new Error('并发网络请求过多')) } catch (e) { /* 忽略 */ } })
    return () => {}
  }

  post({
    type: 'net',
    id,
    callId: entry.callId,
    url: requestUrl,
    options: {
      method,
      headers,
      body: bodyValue,
      bodyType,
      timeoutMs,
    },
  })

  return () => {
    const current = pendingNet.get(id)
    if (!current) return
    pendingNet.delete(id)
    post({ type: 'net-abort', id })
    finishNet(current, new Error('请求已取消 (aborted)'))
  }
}

// ==================== lx.on / lx.send ====================
const lxOn = (eventName, handler) => {
  if (!EVENT_NAME_LIST.includes(eventName)) return Promise.reject(new Error('The event is not supported: ' + String(eventName)))
  if (eventName !== EVENT_NAMES.request) return Promise.reject(new Error('The event is not supported: ' + String(eventName)))
  if (typeof handler !== 'function') return Promise.reject(new Error('The request handler must be a function'))
  events.request = handler
  return Promise.resolve()
}

const failInit = (message) => {
  if (state.initSettled) return
  state.initSettled = true
  state.failed = true
  post({ type: 'init-error', message: String(message || '脚本初始化失败').slice(0, 1000) })
}

const normalizeSources = (sourcesInput) => {
  const sources = {}
  const input = sourcesInput && typeof sourcesInput === 'object' ? sourcesInput : {}
  for (const source of SUPPORTED_SOURCES) {
    const userSource = input[source]
    if (!userSource || typeof userSource !== 'object' || userSource.type !== 'music') continue
    const userActions = Array.isArray(userSource.actions) ? userSource.actions : []
    const userQualities = Array.isArray(userSource.qualitys) ? userSource.qualitys : Array.isArray(userSource.qualities) ? userSource.qualities : []
    const actions = SUPPORT_ACTIONS[source].filter((action) => userActions.includes(action))
    const qualitys = SUPPORT_QUALITIES[source].filter((quality) => userQualities.includes(quality))
    if (actions.length === 0 || qualitys.length === 0) continue
    sources[source] = {
      type: 'music',
      name: typeof userSource.name === 'string' && userSource.name.trim() ? userSource.name.trim().slice(0, 60) : '酷狗音乐',
      actions,
      qualitys,
    }
  }
  return sources
}

const lxSend = (eventName, data) => {
  return new Promise((resolve, reject) => {
    if (!EVENT_NAME_LIST.includes(eventName)) {
      reject(new Error('The event is not supported: ' + String(eventName) + '（仅支持 LX Music v2 脚本的 send(EVENT_NAMES.inited, info) 形式）'))
      return
    }
    if (eventName === EVENT_NAMES.inited) {
      if (state.initedSent) {
        reject(new Error('Script is inited'))
        return
      }
      state.initedSent = true
      if (!data || typeof data !== 'object') {
        failInit('Missing required parameter init info')
        reject(new Error('Missing required parameter init info'))
        return
      }
      let sources
      try {
        sources = normalizeSources(data.sources)
      } catch (err) {
        failInit('解析 inited.sources 失败: ' + (err && err.message ? err.message : String(err)))
        reject(err instanceof Error ? err : new Error(String(err)))
        return
      }
      if (!sources.kg) {
        failInit('脚本未声明可用的酷狗（kg）音源：需要 type 为 "music"、actions 包含 "musicUrl" 且 qualitys 包含 128k/320k/flac/flac24bit 之一')
        reject(new Error('脚本未声明可用的酷狗（kg）音源'))
        return
      }
      state.initSettled = true
      post({ type: 'inited', status: true, data: { sources, openDevTools: data.openDevTools === true } })
      resolve()
      return
    }
    // updateAlert
    if (state.updateAlertSent) {
      reject(new Error('The update alert can only be called once.'))
      return
    }
    state.updateAlertSent = true
    if (!data || typeof data !== 'object') {
      reject(new Error('parameter format error.'))
      return
    }
    if (!data.log || typeof data.log !== 'string') {
      reject(new Error('log is required.'))
      return
    }
    let log = data.log
    if (log.length > 1024) log = log.slice(0, 1024) + '...'
    let updateUrl
    if (typeof data.updateUrl === 'string' && data.updateUrl.length <= 1024 && /^https?:\/\/[^\s$.?#].[^\s]*$/.test(data.updateUrl)) {
      updateUrl = data.updateUrl
    }
    post({ type: 'update-alert', data: { log, updateUrl } })
    resolve()
  })
}

// ==================== 取链调用 ====================
const handleCall = (message) => {
  const callId = message.id
  const request = message.request && typeof message.request === 'object' ? message.request : {}
  activeCallId = callId
  const respond = (payload) => {
    if (activeCallId === callId) activeCallId = null
    for (const [netId, entry] of Array.from(pendingNet.entries())) {
      if (entry.callId === callId) pendingNet.delete(netId)
    }
    post({ type: 'result', id: callId, ...payload })
  }
  if (typeof events.request !== 'function') {
    respond({ ok: false, error: 'Request event is not defined（脚本未通过 lx.on(lx.EVENT_NAMES.request, handler) 注册取链处理器）' })
    return
  }
  let result
  try {
    result = events.request({
      source: request.source,
      action: request.action,
      info: request.info,
    })
  } catch (err) {
    respond({ ok: false, error: (err && err.message ? err.message : String(err)) || '脚本处理器异常' })
    return
  }
  Promise.resolve(result).then((response) => {
    let url = ''
    if (typeof response === 'string') url = response
    else if (response && typeof response === 'object' && typeof response.url === 'string') url = response.url
    else throw new Error('failed: musicUrl 处理器必须返回 URL 字符串')
    url = url.trim()
    if (!url || url.length > MAX_URL_LENGTH || !/^https?:\/\/[^\s]+$/i.test(url)) {
      throw new Error('failed: 返回的 URL 无效（需为 http/https 地址且不超过 2048 字符）')
    }
    respond({ ok: true, url })
  }).catch((err) => {
    const message = err && err.message ? err.message : String(err)
    respond({ ok: false, error: message || '脚本取链失败' })
  })
}

// ==================== 初始化 ====================
const lx = {
  EVENT_NAMES,
  request: lxRequest,
  send: lxSend,
  on: lxOn,
  utils: {
    crypto: cryptoUtils,
    buffer: bufferUtils,
    zlib: zlibUtils,
  },
  currentScriptInfo: {
    name: '',
    description: '',
    version: '',
    author: '',
    homepage: '',
    rawScript: '',
  },
  version: LX_VERSION,
  env: LX_ENV,
}

const handleWindowError = (message) => {
  const text = 'Uncaught ' + String(message || '脚本异常').replace(/^Uncaught\s+(Error:\s+)?/, '')
  if (!state.initSettled && !state.initedSent) {
    failInit(text)
    return
  }
  if (state.failed) return
  post({ type: 'script-error', message: text.slice(0, 800) })
}

const installErrorHandlers = () => {
  window.addEventListener('error', (event) => {
    try {
      const message = event && event.message ? event.message : 'Script error'
      handleWindowError(message)
    } catch (e) { /* 忽略 */ }
  })
  window.addEventListener('unhandledrejection', (event) => {
    try {
      const reason = event ? event.reason : ''
      const message = typeof reason === 'string' ? reason : (reason && reason.message) || String(reason)
      handleWindowError(message)
    } catch (e) { /* 忽略 */ }
  })
}

const handleInit = (message) => {
  if (started || destroyed) return
  started = true
  TOKEN = typeof message.token === 'string' ? message.token : ''
  const rawScript = typeof message.script === 'string' ? message.script : ''
  const meta = parseScriptMeta(rawScript)
  lx.currentScriptInfo = {
    name: meta.name,
    description: meta.description,
    version: meta.version,
    author: meta.author,
    homepage: meta.homepage,
    rawScript,
  }
  try {
    globalThis.lx = lx
    window.lx = lx
  } catch (e) { /* 忽略 */ }
  installErrorHandlers()
  if (!rawScript.trim()) {
    failInit('脚本内容为空')
    return
  }
  try {
    // eslint-disable-next-line no-new-func
    const runner = new Function(rawScript + '\n//# sourceURL=echomusic-kg-lx-fallback-user-script.js')
    runner.call(window)
  } catch (err) {
    failInit('脚本执行异常：' + (err && err.message ? err.message : String(err)))
  }
}

window.addEventListener('message', (event) => {
  if (destroyed) return
  if (event.source !== window.parent) return
  const data = event.data
  if (!data || typeof data !== 'object' || data.__kgLx !== true) return
  if (data.type === 'init') {
    if (TOKEN && data.token !== TOKEN) return
    handleInit(data)
    return
  }
  if (!TOKEN || data.token !== TOKEN) return
  switch (data.type) {
    case 'call':
      handleCall(data)
      break
    case 'net-result':
      handleNetResult(data)
      break
    case 'dispose':
      destroyed = true
      for (const entry of pendingNet.values()) finishNet(entry, new Error('沙箱已关闭'))
      pendingNet.clear()
      break
    case 'ping':
      post({ type: 'pong', id: data.id })
      break
    default:
      break
  }
})

// 通知宿主：桥接层已就绪，可以发送 init
post({ type: 'ready' })
