#!/usr/bin/env node
/**
 * 构建脚本：
 *   1. 用 esbuild 把 src/bridge.js 打包成浏览器 IIFE（内联 buffer / crypto-js / pako / node-forge）并转 base64；
 *   2. 读取 src/builtin-sources.json，打包内置的公开 LX Music 音源脚本（pdone/lx-music-source 等）并解析元数据；
 *   3. 通过虚拟模块把 bridge base64 与内置源清单注入 src/index.js，打包为单文件 ESM dist/index.js；
 *   4. 复制 manifest.json / icon.svg / README.md / THIRD_PARTY_NOTICES.md 到 dist；
 *   5. 默认同步安装到 %APPDATA%\echo-music\plugins\echomusic-kg-lx-fallback（仅覆盖插件自身文件，
 *      不会删除用户导入脚本目录 imported/）。
 *
 * 用法：
 *   node scripts/build.mjs                构建并安装
 *   node scripts/build.mjs --no-install   只构建，不安装
 *   node scripts/build.mjs --watch        监听源码变化并自动重新构建（含安装）
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const SRC_DIR = path.join(ROOT, 'src')
const DIST_DIR = path.join(ROOT, 'dist')
const PLUGIN_ID = 'echomusic-kg-lx-fallback'

const argv = process.argv.slice(2)
const NO_INSTALL = argv.includes('--no-install')
const WATCH = argv.includes('--watch')
const outdirArg = argv.find((arg) => arg.startsWith('--outdir='))
const OUT_DIR = outdirArg ? path.resolve(ROOT, outdirArg.slice('--outdir='.length)) : DIST_DIR

const readText = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')

const parseScriptMeta = (source) => {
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

const resolveInstallDir = () => {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'echo-music', 'plugins', PLUGIN_ID)
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'echo-music', 'plugins', PLUGIN_ID)
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(configHome, 'echo-music', 'plugins', PLUGIN_ID)
}

const ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true })

const buildBridge = async () => {
  const result = await esbuild.build({
    entryPoints: [path.join(SRC_DIR, 'bridge.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome100'],
    minify: true,
    write: false,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': '"production"',
      global: 'globalThis',
    },
  })
  if (!result.outputFiles || !result.outputFiles.length) throw new Error('bridge 打包结果为空')
  const code = result.outputFiles[0].text
  return { code, base64: Buffer.from(code, 'utf8').toString('base64') }
}

const staticFileNames = ['manifest.json', 'icon.svg', 'README.md', 'THIRD_PARTY_NOTICES.md']

const virtualModulesPlugin = ({ bridgeBase64, builtinPayload }) => ({
  name: 'kg-lx-virtual-modules',
  setup(build) {
    build.onResolve({ filter: /^virtual:kg-lx\/(bridge|builtins|builtin)$/ }, (args) => ({
      path: args.path,
      namespace: 'kg-lx-virtual',
    }))
    build.onLoad({ filter: /.*/, namespace: 'kg-lx-virtual' }, (args) => {
      if (args.path === 'virtual:kg-lx/bridge') {
        return { contents: 'export default ' + JSON.stringify(bridgeBase64) + ';', loader: 'js' }
      }
      if (args.path === 'virtual:kg-lx/builtins') {
        return { contents: 'export default ' + JSON.stringify(builtinPayload) + ';', loader: 'js' }
      }
      if (args.path === 'virtual:kg-lx/builtin') {
        // 向后兼容：旧的单内置脚本虚拟模块导出默认内置源
        return { contents: 'export default ' + JSON.stringify(builtinPayload.builtins[0]) + ';', loader: 'js' }
      }
      return null
    })
  },
})

const loadBuiltinSources = () => {
  const configFile = path.join(SRC_DIR, 'builtin-sources.json')
  const config = JSON.parse(readText(configFile))
  const list = Array.isArray(config.sources) ? config.sources : []
  if (!list.length) throw new Error('内置源清单为空：' + configFile)
  const seen = new Set()
  const builtins = list.map((item, index) => {
    const cfg = item && typeof item === 'object' ? item : {}
    const id = String(cfg.id || '').trim()
    if (!id) throw new Error('内置源缺少 id（第 ' + (index + 1) + ' 项）')
    if (seen.has(id)) throw new Error('内置源 id 重复：' + id)
    seen.add(id)
    const file = String(cfg.file || '').trim()
    if (!file) throw new Error('内置源缺少 file：' + id)
    const source = readText(path.join(SRC_DIR, file))
    if (!source.trim()) throw new Error('内置脚本为空：' + file)
    const parsed = parseScriptMeta(source)
    const community = cfg.kind === 'community' || cfg.community === true
    return {
      id,
      kind: community ? 'community' : 'own',
      community,
      name: String(cfg.name || parsed.name || id).slice(0, 80),
      version: String(cfg.version || parsed.version || '').slice(0, 40),
      description: String(cfg.description || parsed.description || '').slice(0, 500),
      author: String(cfg.author || parsed.author || '').slice(0, 200),
      homepage: String(cfg.homepage || parsed.homepage || '').slice(0, 300),
      sourceUrl: String(cfg.sourceUrl || '').slice(0, 300),
      license: String(cfg.license || '').slice(0, 40),
      licenseUrl: String(cfg.licenseUrl || '').slice(0, 300),
      qualities: Array.isArray(cfg.qualities) ? cfg.qualities.map((q) => String(q)) : [],
      size: Buffer.byteLength(source, 'utf8'),
      parsedMeta: parsed,
      source,
    }
  })
  const requestedDefault = typeof config.defaultId === 'string' ? config.defaultId.trim() : ''
  const defaultId = seen.has(requestedDefault) ? requestedDefault : builtins[0].id
  return { defaultId, builtins }
}

const copyStaticFiles = (targetDir) => {
  const copied = []
  for (const name of staticFileNames) {
    const src = path.join(ROOT, name)
    if (!fs.existsSync(src)) {
      throw new Error('缺少静态文件：' + name)
    }
    fs.copyFileSync(src, path.join(targetDir, name))
    copied.push(name)
  }
  return copied
}

const installToPluginDir = (installDir) => {
  ensureDir(installDir)
  // 仅写入插件自身文件，绝不删除 imported/ 等用户数据目录
  for (const name of ['index.js', ...staticFileNames]) {
    const src = path.join(OUT_DIR, name)
    if (!fs.existsSync(src)) continue
    fs.copyFileSync(src, path.join(installDir, name))
  }
}

const formatSize = (bytes) => {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}

const buildOnce = async () => {
  const started = Date.now()
  ensureDir(OUT_DIR)

  // 1) bridge
  const bridge = await buildBridge()

  // 2) 内置脚本（公开 LX Music 音源）
  const builtinPayload = loadBuiltinSources()
  const defaultBuiltin = builtinPayload.builtins.find((item) => item.id === builtinPayload.defaultId)
  if (!defaultBuiltin) throw new Error('找不到默认内置源：' + builtinPayload.defaultId)

  // 3) 主入口（单文件 ESM）
  const pkg = JSON.parse(readText(path.join(ROOT, 'package.json')))
  const outfile = path.join(OUT_DIR, 'index.js')
  await esbuild.build({
    entryPoints: [path.join(SRC_DIR, 'index.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome100'],
    outfile,
    minify: false,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'silent',
    plugins: [virtualModulesPlugin({ bridgeBase64: bridge.base64, builtinPayload })],
    banner: { js: '/* ' + PLUGIN_ID + ' v' + pkg.version + ' | MIT License | built ' + new Date().toISOString() + ' */' },
  })

  // 4) 静态文件
  const copied = copyStaticFiles(OUT_DIR)

  const indexSize = fs.statSync(outfile).size
  const builtinSummary = builtinPayload.builtins
    .map((item) => item.id + '(' + formatSize(item.size) + (item.id === builtinPayload.defaultId ? ', 默认' : '') + ')')
    .join('、')
  console.log(
    '[build] 完成：dist/index.js ' + formatSize(indexSize) +
      '（bridge IIFE ' + formatSize(Buffer.byteLength(bridge.code, 'utf8')) + '，base64 ' + formatSize(bridge.base64.length) + '）' +
      '，内置源 ' + builtinPayload.builtins.length + ' 个：' + builtinSummary +
      '，静态文件 ' + copied.join('/') +
      '，耗时 ' + (Date.now() - started) + ' ms',
  )

  // 5) 安装
  if (!NO_INSTALL) {
    const installDir = resolveInstallDir()
    try {
      installToPluginDir(installDir)
      console.log('[build] 已安装到 ' + installDir + '（保留 imported/ 等用户数据）')
    } catch (err) {
      console.error('[build] 安装失败：' + (err && err.message ? err.message : String(err)))
      console.error('[build] 如果 EchoMusic 正在运行并占用文件，请关闭应用后重新执行 npm run build')
      process.exitCode = 1
    }
  }
}

const main = async () => {
  if (!WATCH) {
    await buildOnce()
    return
  }
  // watch 模式
  let timer = null
  let running = false
  let queued = false
  const trigger = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(async () => {
      if (running) {
        queued = true
        return
      }
      running = true
      try {
        await buildOnce()
      } catch (err) {
        console.error('[build] 构建失败：' + (err && err.stack ? err.stack : String(err)))
      } finally {
        running = false
        if (queued) {
          queued = false
          trigger()
        }
      }
    }, 120)
  }
  const dirs = [SRC_DIR, ROOT]
  for (const dir of dirs) {
    fs.watch(dir, { persistent: true }, (_event, filename) => {
      if (!filename) return
      if (dir === ROOT && !staticFileNames.includes(String(filename))) return
      trigger()
    })
  }
  trigger()
  console.log('[build] watch 模式已启动（监听 src/、manifest.json、icon.svg、README.md、THIRD_PARTY_NOTICES.md）')
}

main().catch((err) => {
  console.error('[build] 构建失败：' + (err && err.stack ? err.stack : String(err)))
  process.exit(1)
})
