/**
 * 浏览器端 E2E 运行器：启动本地 HTTP 服务（静态文件 + /proxy 代发网络请求 + /stats），
 * 用无头 Edge/Chrome（CDP）加载 dist/index.js 与 test/e2e-harness.mjs，等待并输出测试结果。
 *
 * 用法：node test/e2e-run.mjs [--headed] [--keep] [--browser=<path>]
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const args = process.argv.slice(2)
const headed = args.includes('--headed')
const keepProfile = args.includes('--keep')
const browserArg = args.find((item) => item.startsWith('--browser='))
const explicitBrowser = browserArg ? browserArg.slice('--browser='.length) : ''

const findBrowser = () => {
  if (explicitBrowser) {
    if (!fs.existsSync(explicitBrowser)) throw new Error('指定的浏览器不存在：' + explicitBrowser)
    return explicitBrowser
  }
  const env = process.env
  const candidates = [
    env.ECHO_E2E_BROWSER,
    path.join(env['ProgramFiles'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(env['LOCALAPPDATA'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(env['ProgramFiles'] || '', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(env['LOCALAPPDATA'] || '', 'Microsoft/Edge/Application/msedge.exe'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('找不到 Chrome/Edge，可通过 --browser=<路径> 或 ECHO_E2E_BROWSER 指定')
}

const browserPath = findBrowser()
console.log('[e2e] 浏览器：' + browserPath)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}
const FILES = {
  '/': () => ({
    type: 'text/html; charset=utf-8',
    body:
      '<!doctype html><html><head><meta charset="utf-8"><title>kg-lx e2e</title>' +
      '<script>window.__pageErrors=[];window.addEventListener("error",function(e){window.__pageErrors.push("error: " + String((e && (e.message || e.error)) || e))});' +
      'window.addEventListener("unhandledrejection",function(e){window.__pageErrors.push("unhandledrejection: " + String((e && e.reason) || e))});</script>' +
      '</head><body><div id="app"></div><script type="module" src="/harness.js"></script></body></html>',
  }),
  '/plugin.js': () => ({ type: MIME['.js'], body: fs.readFileSync(path.join(ROOT, 'dist', 'index.js')) }),
  '/harness.js': () => ({ type: MIME['.js'], body: fs.readFileSync(path.join(__dirname, 'e2e-harness.mjs')) }),
}

const stats = { total: 0, byHost: {}, byPath: {}, blocked: 0, aborted: 0, errors: 0 }
const recordHost = (host) => {
  stats.byHost[host] = (stats.byHost[host] || 0) + 1
}

const readBody = (req, limit) =>
  new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

const handleProxy = async (req, res) => {
  const json = (status, payload) => {
    const text = JSON.stringify(payload)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }
  let payload
  try {
    const raw = await readBody(req, 16 * 1024 * 1024)
    payload = JSON.parse(raw.toString('utf8'))
  } catch (err) {
    json(400, { ok: false, error: { name: 'BadRequest', message: String(err && err.message ? err.message : err) } })
    return
  }
  let target
  try {
    target = new URL(String(payload.url || ''))
  } catch (err) {
    json(200, { ok: false, error: { name: 'TypeError', message: '无效 URL' } })
    return
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    stats.blocked++
    json(200, { ok: false, error: { name: 'TypeError', message: '仅支持 http/https' } })
    return
  }
  stats.total++
  recordHost(target.hostname)

  const method = String(payload.method || 'GET').toUpperCase()
  const headers = payload.headers && typeof payload.headers === 'object' ? payload.headers : {}
  const timeoutMs = Math.max(1000, Math.min(Number(payload.timeoutMs) || 30000, 60000))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('代理请求超时（' + timeoutMs + ' ms）')), timeoutMs)
  // 客户端断开时同步中止上游请求
  res.on('close', () => {
    if (!res.writableEnded) controller.abort(new Error('客户端已取消'))
  })

  try {
    const init = { method, headers, redirect: 'follow', signal: controller.signal }
    if (method !== 'GET' && method !== 'HEAD' && payload.bodyBase64) {
      init.body = Buffer.from(String(payload.bodyBase64), 'base64')
    }
    // 测试用挂起地址：直到客户端中止请求（或被 timeout 中止）才结束
    if (target.hostname === 'hang.test') {
      await new Promise((resolve, reject) => {
        const onAbort = () => reject(controller.signal.reason || new Error('请求已中止'))
        if (controller.signal.aborted) onAbort()
        else controller.signal.addEventListener('abort', onAbort, { once: true })
      })
    }
    const response = await fetch(target.toString(), init)
    const ab = await response.arrayBuffer()
    const maxBytes = Number(payload.maxResponseBytes) || 16 * 1024 * 1024
    const body = Buffer.from(ab.byteLength > maxBytes ? ab.slice(0, maxBytes) : ab)
    const outHeaders = {}
    response.headers.forEach((value, key) => {
      outHeaders[key] = value
    })
    json(200, {
      ok: true,
      url: response.url,
      status: response.status,
      statusText: response.statusText,
      headers: outHeaders,
      bodyBase64: body.toString('base64'),
    })
  } catch (err) {
    const aborted = controller.signal.aborted
    if (aborted) stats.aborted++
    else stats.errors++
    const cause = err && err.cause ? err.cause : null
    json(200, {
      ok: false,
      error: {
        name: (err && err.name) || 'Error',
        message: (err && err.message) || String(err),
        code: (cause && (cause.code || cause.errno)) || (err && err.code) || undefined,
        aborted,
      },
    })
  } finally {
    clearTimeout(timer)
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'POST' && url.pathname === '/proxy') {
      await handleProxy(req, res)
      return
    }
    if (req.method === 'GET' && url.pathname === '/stats') {
      const text = JSON.stringify(stats)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(text)
      return
    }
    if (req.method === 'POST' && url.pathname === '/stats/reset') {
      stats.total = 0
      stats.byHost = {}
      stats.blocked = 0
      stats.aborted = 0
      stats.errors = 0
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
      return
    }
    const factory = FILES[url.pathname]
    if (!factory) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const file = factory()
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' })
    res.end(file.body)
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(String(err && err.stack ? err.stack : err))
  }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const waitForDevtools = async (userDataDir, timeoutMs) => {
  const portFile = path.join(userDataDir, 'DevToolsActivePort')
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
      const port = Number(lines[0])
      if (Number.isFinite(port) && port > 0) return port
    }
    await sleep(100)
  }
  throw new Error('浏览器未在 ' + timeoutMs + ' ms 内打开调试端口')
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.seq = 0
    this.pending = new Map()
    this.ws = null
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl)
      this.ws = ws
      ws.addEventListener('open', () => resolve())
      ws.addEventListener('error', (event) => reject(new Error('CDP WebSocket 连接失败：' + (event && event.message ? event.message : ''))))
      ws.addEventListener('message', (event) => {
        let message
        try {
          message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'))
        } catch (err) {
          return
        }
        if (message.id && this.pending.has(message.id)) {
          const entry = this.pending.get(message.id)
          this.pending.delete(message.id)
          if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)))
          else entry.resolve(message.result)
        }
      })
    })
  }
  send(method, params) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params: params || {} }))
    })
  }
  close() {
    try { this.ws && this.ws.close() } catch (err) { /* 忽略 */ }
  }
}

const listTargets = async (port) => {
  const response = await fetch('http://127.0.0.1:' + port + '/json/list')
  return response.json()
}

const main = async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = 'http://127.0.0.1:' + port + '/'
  console.log('[e2e] 本地服务：' + baseUrl)

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-lx-e2e-'))
  const argsBrowser = [
    headed ? '--headless=false' : '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--metrics-recording-only',
    '--mute-audio',
    '--remote-debugging-port=0',
    '--user-data-dir=' + userDataDir,
    '--window-size=1280,960',
    'about:blank',
  ].filter(Boolean)
  const child = spawn(browserPath, argsBrowser, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let stderrText = ''
  child.stderr.on('data', (chunk) => { stderrText += chunk.toString('utf8') })

  let cdp = null
  let exitCode = 1
  try {
    const debugPort = await waitForDevtools(userDataDir, 30000)
    console.log('[e2e] DevTools 端口：' + debugPort)

    // 新建标签页打开测试页
    let created = null
    try {
      const response = await fetch('http://127.0.0.1:' + debugPort + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' })
      created = await response.json()
    } catch (err) {
      created = null
    }
    let wsUrl = created && created.webSocketDebuggerUrl ? created.webSocketDebuggerUrl : ''
    if (!wsUrl) {
      const targets = await listTargets(debugPort)
      const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
      if (!page) throw new Error('找不到可用的页面 target')
      wsUrl = page.webSocketDebuggerUrl
    }
    cdp = new Cdp(wsUrl)
    await cdp.connect()
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Page.navigate', { url: baseUrl })

    const started = Date.now()
    const deadline = started + 240000
    let state = null
    while (Date.now() < deadline) {
      await sleep(400)
      let evaluated
      try {
        evaluated = await cdp.send('Runtime.evaluate', {
          expression:
            '(function(){var e=window.__e2e;if(!e)return JSON.stringify({ready:false});' +
            'return JSON.stringify({ready:true,done:!!e.done,fatal:e.fatal||"",results:e.results||[],pageErrors:e.pageErrors||[]})})()',
          returnByValue: true,
        })
      } catch (err) {
        continue
      }
      const text = evaluated && evaluated.result && evaluated.result.value
      if (!text) continue
      try {
        state = JSON.parse(text)
      } catch (err) {
        continue
      }
      if (state.ready && state.done) break
    }

    if (!state || !state.done) {
      console.error('[e2e] 等待测试结束超时')
      if (state && state.results) {
        for (const item of state.results) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.name)
      }
    } else if (state.fatal) {
      console.error('[e2e] 测试主流程异常：\n' + state.fatal)
    } else {
      let passed = 0
      let failed = 0
      for (const item of state.results) {
        if (item.ok) {
          passed++
          console.log('PASS  ' + item.name + '  [' + item.ms + ' ms]' + (item.detail ? '  → ' + item.detail : ''))
        } else {
          failed++
          console.log('FAIL  ' + item.name + '  [' + item.ms + ' ms]\n      ' + String(item.error || '').split('\n').join('\n      '))
        }
      }
      console.log('\n[e2e] 共 ' + state.results.length + ' 项：通过 ' + passed + '，失败 ' + failed)
      if (state.pageErrors && state.pageErrors.length) {
        console.log('[e2e] 页面错误（' + state.pageErrors.length + '）：')
        for (const item of state.pageErrors.slice(0, 20)) console.log('  - ' + String(item).slice(0, 300))
      }
      console.log('[e2e] 网络统计：total=' + stats.total + ' errors=' + stats.errors + ' byHost=' + JSON.stringify(stats.byHost))
      exitCode = failed === 0 ? 0 : 1
    }
  } catch (err) {
    console.error('[e2e] 运行失败：' + (err && err.stack ? err.stack : err))
    if (stderrText) console.error('[browser stderr]\n' + stderrText.slice(-3000))
  } finally {
    if (cdp) cdp.close()
    try { child.kill() } catch (err) { /* 忽略 */ }
    server.close()
    if (!keepProfile) {
      await sleep(300)
      try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch (err) { /* 忽略 */ }
    } else {
      console.log('[e2e] 已保留浏览器配置目录：' + userDataDir)
    }
  }
  process.exit(exitCode)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
