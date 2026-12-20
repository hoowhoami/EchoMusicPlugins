import fs from 'node:fs'
import vm from 'node:vm'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scriptArg = process.argv.find((arg) => arg.startsWith('--script='))
const builtinArg = process.argv.find((arg) => arg.startsWith('--builtin='))
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src', 'builtin-sources.json'), 'utf8'))
const useBuiltin = (builtinId, label) => {
  const item = (manifest.sources || []).find((entry) => entry.id === builtinId || entry.file === builtinId)
  if (!item) {
    console.error('未知内置源：' + builtinId + '，可选：' + (manifest.sources || []).map((entry) => entry.id).join(', '))
    process.exit(2)
  }
  console.log('[live] ' + label + '：' + item.id + '（' + item.name + ' v' + item.version + '） -> ' + path.join(root, 'src', item.file))
  return path.join(root, 'src', item.file)
}
let scriptPath
if (builtinArg) {
  scriptPath = useBuiltin(builtinArg.slice('--builtin='.length), '内置源')
} else if (scriptArg) {
  scriptPath = path.resolve(scriptArg.slice('--script='.length))
} else {
  scriptPath = useBuiltin(String(manifest.defaultId || ''), '默认内置源')
}
const code = fs.readFileSync(scriptPath, 'utf8')

const listeners = {}
let initedInfo = null
const lx = {
  EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
  version: '2.0.0',
  env: 'desktop',
  currentScriptInfo: {},
  utils: {
    crypto: {
      md5: (value) => crypto.createHash('md5').update(Buffer.isBuffer(value) ? value : String(value)).digest('hex'),
      randomBytes: (n) => crypto.randomBytes(n),
      aesEncrypt: (buf, mode, key, iv) => {
        const m = /^aes-(128|192|256)-(cbc|ecb|ctr|cfb|ofb)$/i.exec(mode)
        const cipher = crypto.createCipheriv(m[2] + '-' + m[1], key, m[2] === 'ecb' ? null : iv)
        return Buffer.concat([cipher.update(buf), cipher.final()])
      },
      rsaEncrypt: (buf, key) => {
        const padded = Buffer.alloc(128)
        Buffer.from(buf).copy(padded, 128 - buf.length)
        return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, padded)
      },
    },
    buffer: { from: (...args) => Buffer.from(...args), bufToString: (buf, format) => Buffer.from(buf, 'binary').toString(format || 'utf8') },
    zlib: { inflate: async (b) => zlib.inflateSync(Buffer.from(b)), deflate: async (b) => zlib.deflateSync(Buffer.from(b)) },
  },
  on(event, handler) {
    if (event !== 'request') return Promise.reject(new Error('unsupported event ' + event))
    listeners.request = handler
    return Promise.resolve()
  },
  send(event, data) {
    if (event === 'inited') initedInfo = data
    return Promise.resolve()
  },
  request(url, options, callback) {
    const opts = typeof options === 'function' ? {} : options || {}
    const cb = typeof options === 'function' ? options : callback
    const controller = new AbortController()
    const timeout = opts.timeout || 60000
    const timer = setTimeout(() => controller.abort(), timeout)
    fetch(url, { method: (opts.method || 'GET').toUpperCase(), headers: opts.headers || {}, signal: controller.signal })
      .then(async (res) => {
        const raw = Buffer.from(await res.arrayBuffer())
        const text = raw.toString('utf8')
        let body
        try { body = JSON.parse(text) } catch { body = text }
        clearTimeout(timer)
        cb(null, { statusCode: res.status, statusMessage: res.statusText, headers: Object.fromEntries(res.headers), bytes: raw.length, raw, body }, body)
      })
      .catch((err) => { clearTimeout(timer); cb(err) })
    return () => { clearTimeout(timer); controller.abort() }
  },
}

const sandbox = {
  lx,
  console,
  setTimeout,
  clearTimeout,
  TextEncoder,
  TextDecoder,
  URL,
  URLSearchParams,
  AbortController,
  Buffer,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(code, sandbox, { filename: path.basename(scriptPath) })
console.log('inited:', JSON.stringify(initedInfo))

const freeInfo = {
  singer: '李圣杰', name: '抱歉', albumName: '原谅我没有说', albumId: '972698', albumAudioId: '32152640', mixSongId: '32152640',
  source: 'kg', hash: '8a0794091a68d5281abd1a1e52bfbd43', songmid: '8a0794091a68d5281abd1a1e52bfbd43',
  _types: {
    '128k': { size: '0', hash: '8a0794091a68d5281abd1a1e52bfbd43' },
    '320k': { size: '0', hash: '5e072f473766f5face663e13156885aa' },
    flac: { size: '0', hash: '11b9d652cd13177b8c42169e7b74b6a4' },
    flac24bit: { size: '0', hash: '8a0794091a68d5281abd1a1e52bfbd43' },
  },
  types: [
    { type: '128k', size: '0', hash: '8a0794091a68d5281abd1a1e52bfbd43' },
    { type: '320k', size: '0', hash: '5e072f473766f5face663e13156885aa' },
    { type: 'flac', size: '0', hash: '11b9d652cd13177b8c42169e7b74b6a4' },
  ],
  typeUrl: {},
}

const paidInfo = {
  singer: 'Dance Flow', name: '迷人的危险', albumName: '', albumId: '551560', albumAudioId: '64568847', mixSongId: '64568847',
  source: 'kg', hash: '0f666ef632db9404308219be5aae43b4', songmid: '0f666ef632db9404308219be5aae43b4',
  _types: {
    '128k': { size: '0', hash: '0f666ef632db9404308219be5aae43b4' },
    '320k': { size: '0', hash: '0f666ef632db9404308219be5aae43b4' },
    flac: { size: '0', hash: '0f666ef632db9404308219be5aae43b4' },
    flac24bit: { size: '0', hash: '0f666ef632db9404308219be5aae43b4' },
  },
  types: [{ type: '128k', size: '0', hash: '0f666ef632db9404308219be5aae43b4' }],
  typeUrl: {},
}

const probe = async (url) => {
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-15' }, redirect: 'follow', signal: AbortSignal.timeout(8000) })
    const buf = Buffer.from(await res.arrayBuffer())
    return { status: res.status, type: res.headers.get('content-type'), len: res.headers.get('content-range') || res.headers.get('content-length'), magic: buf.subarray(0, 8).toString('hex'), text: buf.subarray(0, 4).toString('latin1').replace(/[^\x20-\x7e]/g, '.') }
  } catch (e) { return { error: e.message } }
}

const run = async (label, info, type) => {
  const started = Date.now()
  try {
    const url = await listeners.request({ source: 'kg', action: 'musicUrl', info: { type, musicInfo: info } })
    const p = await probe(url)
    console.log(`\n[${label}] ${type} OK ${Date.now() - started}ms -> ${String(url).slice(0, 130)}\n   probe=${JSON.stringify(p)}`)
  } catch (err) {
    console.log(`\n[${label}] ${type} FAIL ${Date.now() - started}ms -> ${err.message}`)
  }
}

const which = process.argv.slice(2).find((arg) => !arg.startsWith('--')) || 'free'
if (which === 'free') {
  for (const t of ['128k', '320k', 'flac', 'flac24bit']) await run('free', freeInfo, t)
} else if (which === 'paid') {
  for (const t of ['128k', '320k', 'flac', 'flac24bit']) await run('paid', paidInfo, t)
}
