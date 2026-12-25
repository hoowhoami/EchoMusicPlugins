/**
 * EchoMusic 酷狗 LX 音源兜底插件入口。
 *
 * 仅在宿主内置解析全部失败后（final-fallback）触发：
 *   - 匹配带 32 位 hex 酷狗 hash 的曲目（未标记 source，或 source 为 kg / kugou）；
 *   - 通过隐藏 iframe 沙箱运行内置的公开 LX Music 音源脚本（pdone/lx-music-source 等）或用户导入的 LX Music 脚本；
 *   - 返回 { url, quality, effect: 'none', sourceKind: 'plugin' }，失败返回 null 不抛错。
 */
import {
  KgLxRuntime,
  isKugouFallbackTrack,
  errorMessage,
  formatBytes,
  truncateText,
  MAX_IMPORT_BYTES,
  TEST_TRACK,
} from './runtime.js'
import BRIDGE_BASE64 from 'virtual:kg-lx/bridge'
import BUILTINS_PAYLOAD from 'virtual:kg-lx/builtins'

const LOG_PREFIX = '[echomusic-kg-lx-fallback]'

let activeInstance = null

// ==================== 工具 ====================

const pad2 = (value) => String(value).padStart(2, '0')

const formatClock = (ts) => {
  const date = new Date(Number(ts) || 0)
  if (!Number.isFinite(date.getTime())) return '--:--:--'
  return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds())
}

const formatDateTime = (ts) => {
  const date = new Date(Number(ts) || 0)
  if (!Number.isFinite(date.getTime()) || !ts) return '未知时间'
  return (
    date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
    ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes())
  )
}

const sourceLabel = (source, sourceName) => {
  if (sourceName) return sourceName
  return source === 'imported' ? '导入脚本' : '内置脚本'
}

const safeToast = (ctx, type, message) => {
  try {
    const fn = ctx && ctx.toast && (ctx.toast[type] || ctx.toast.info)
    if (typeof fn === 'function') fn.call(ctx.toast, message)
  } catch (err) { /* 忽略提示失败 */ }
}

// ==================== 设置面板 ====================

const S = {
  root: 'display:grid;gap:16px;max-width:880px;padding:2px 0 18px;font-size:13px;line-height:1.65;',
  card: 'display:grid;gap:10px;padding:14px 16px;border:1px solid rgba(128,128,128,0.22);border-radius:12px;background:rgba(128,128,128,0.045);',
  box: 'display:grid;gap:7px;padding:10px 12px;border:1px solid rgba(128,128,128,0.2);border-radius:10px;background:rgba(128,128,128,0.03);',
  sectionTitle: 'display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;letter-spacing:0.02em;opacity:0.92;',
  hint: 'font-size:12px;line-height:1.6;opacity:0.64;word-break:break-word;',
  row: 'display:flex;align-items:center;justify-content:space-between;gap:14px;',
  rowWrap: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;',
  badges: 'display:flex;align-items:center;gap:7px;flex-wrap:wrap;',
  badgeActive: 'display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;line-height:1.6;background:rgba(34,197,94,0.16);color:rgb(22,163,74);border:1px solid rgba(34,197,94,0.3);',
  badgeMuted: 'display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:11px;line-height:1.6;opacity:0.72;border:1px solid rgba(128,128,128,0.3);',
  badgeError: 'display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;line-height:1.6;background:rgba(239,68,68,0.14);color:rgb(220,38,38);border:1px solid rgba(239,68,68,0.3);',
  pre: 'margin:0;padding:10px 12px;border-radius:8px;background:rgba(128,128,128,0.1);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-all;max-height:180px;overflow:auto;',
  notice: 'padding:8px 12px;border-radius:8px;font-size:12px;line-height:1.55;background:rgba(59,130,246,0.12);border:1px solid rgba(59,130,246,0.28);word-break:break-word;',
  listItem: 'display:grid;gap:3px;padding:8px 10px;border-radius:8px;background:rgba(128,128,128,0.07);font-size:12px;',
  mono: 'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;',
  kvLabel: 'font-size:12px;font-weight:500;',
}

const TEST_QUALITY_OPTIONS = [
  { label: '128k（标准）', value: '128' },
  { label: '320k（高品）', value: '320' },
  { label: 'flac（无损）', value: 'flac' },
  { label: 'high（Hi-Res / 蝰蛇）', value: 'high' },
]

const BUSY_TEXT = {
  import: '正在隔离沙箱中校验脚本并保存…',
  remove: '正在移除导入脚本…',
  switch: '正在切换脚本来源…',
  test: '正在测试当前脚本（最长约 15 秒）…',
  defaults: '正在恢复默认设置…',
  toggle: '正在保存设置…',
  clear: '正在清空记录…',
}

const createSettingsComponent = (ctx, runtime) => {
  const { h, reactive, defineAsyncComponent } = ctx.vue
  const Button = defineAsyncComponent(ctx.ui.components.Button)
  const Switch = defineAsyncComponent(ctx.ui.components.Switch)
  const Select = defineAsyncComponent(ctx.ui.components.Select)

  return ctx.vue.defineComponent({
    name: 'KgLxFallbackSettings',
    setup() {
      const initial = runtime.getSnapshot()
      const state = reactive({
        settings: initial.settings,
        activeSource: initial.activeSource,
        activeSourceName: initial.activeSourceName,
        defaultBuiltinId: initial.defaultBuiltinId,
        builtins: Array.isArray(initial.builtins) ? initial.builtins : [],
        importedMeta: initial.importedMeta,
        builtinMeta: initial.builtinMeta,
        recentRecords: initial.recentRecords,
        sandboxReady: initial.sandboxReady,
        limits: initial.limits,
        busy: '',
        testQuality: '128',
        testResult: null,
        notice: '',
      })

      const sync = (snapshot) => {
        const snap = snapshot && typeof snapshot === 'object' ? snapshot : runtime.getSnapshot()
        state.settings = snap.settings
        state.activeSource = snap.activeSource
        state.activeSourceName = snap.activeSourceName
        state.defaultBuiltinId = snap.defaultBuiltinId
        state.builtins = Array.isArray(snap.builtins) ? snap.builtins : []
        state.importedMeta = snap.importedMeta
        state.builtinMeta = snap.builtinMeta
        state.recentRecords = snap.recentRecords
        state.sandboxReady = snap.sandboxReady
        state.limits = snap.limits
      }

      let unsubscribe = null
      const subscribeRuntime = () => {
        if (unsubscribe || typeof runtime.subscribe !== 'function') return
        unsubscribe = runtime.subscribe((snap) => sync(snap))
      }
      const unsubscribeRuntime = () => {
        if (!unsubscribe) return
        try { unsubscribe() } catch (err) { /* 忽略 */ }
        unsubscribe = null
      }

      if (ctx.vue.onMounted) {
        ctx.vue.onMounted(() => {
          subscribeRuntime()
          sync()
        })
      } else {
        subscribeRuntime()
      }
      if (ctx.vue.onUnmounted) {
        ctx.vue.onUnmounted(unsubscribeRuntime)
      }

      // ---------- 操作 ----------

      const toggleThirdParty = async (value) => {
        if (state.busy) return
        const enabled = Boolean(value)
        state.busy = 'toggle'
        state.notice = ''
        state.settings.allowThirdParty = enabled
        try {
          const snap = await runtime.updateSettings({ allowThirdParty: enabled })
          sync(snap)
          state.notice = enabled
            ? '已开启第三方换源兜底：脚本可通过宿主代发访问第三方域名解析接口。'
            : '已关闭第三方换源兜底：沙箱层仅允许访问酷狗官方域名（*.kugou.com），其余请求一律拦截，并已重置当前沙箱以清除脚本内部缓存。'
          safeToast(ctx, 'success', enabled ? '已开启第三方换源兜底' : '已关闭第三方换源兜底')
        } catch (err) {
          state.notice = '保存设置失败：' + errorMessage(err)
          sync()
        } finally {
          state.busy = ''
        }
      }

      const selectSource = async (source) => {
        if (state.busy) return
        if (source === state.activeSource) return
        state.busy = 'switch'
        state.notice = ''
        try {
          const snap = await runtime.updateSettings({ activeSource: source })
          sync(snap)
          state.notice = '已切换为「' + snap.activeSourceName + '」，旧沙箱已销毁，下次解析时按新脚本重建。'
          safeToast(ctx, 'success', state.notice)
        } catch (err) {
          state.notice = '切换失败：' + errorMessage(err)
          safeToast(ctx, 'danger', '切换失败')
          sync()
        } finally {
          state.busy = ''
        }
      }

      const importScript = async () => {
        if (state.busy) return
        state.busy = 'import'
        state.notice = '请选择 LX Music 音源脚本文件（.js）…'
        try {
          const picked = await ctx.dialog.selectFiles({
            title: '选择 LX Music 音源脚本（须支持酷狗 kg）',
            filters: [{ name: 'LX 音源脚本', extensions: ['js', 'cjs', 'txt'] }],
            multiple: false,
          })
          const filePath = picked && !picked.canceled && Array.isArray(picked.paths) ? picked.paths[0] : ''
          if (!filePath) {
            state.notice = '已取消导入'
            return
          }
          const read = await ctx.fs.readTextFile(filePath, { maxBytes: MAX_IMPORT_BYTES })
          if (!read || read.ok === false) {
            throw new Error('读取脚本失败：' + ((read && read.error) || '未知错误'))
          }
          if (read.truncated) {
            throw new Error('脚本文件过大，最大支持 ' + formatBytes(MAX_IMPORT_BYTES))
          }
          const content = typeof read.content === 'string' ? read.content : ''
          const fileName = read.name || String(filePath).split(/[\\/]/).pop() || 'script.js'
          state.notice = '正在隔离沙箱中校验脚本能否初始化…'
          const result = await runtime.importScriptText(content, fileName)
          if (!result.ok) {
            state.notice = '导入失败：' + (result.error || '未知错误')
            safeToast(ctx, 'danger', '导入失败：' + truncateText(result.error || '未知错误', 120))
            return
          }
          const meta = result.meta || {}
          state.notice = '已导入并启用：' + meta.name + (meta.version ? ' v' + meta.version : '') + '（已通过沙箱初始化校验）'
          safeToast(ctx, 'success', '脚本已导入并设为当前音源')
        } catch (err) {
          state.notice = '导入失败：' + errorMessage(err)
          safeToast(ctx, 'danger', truncateText(state.notice, 140))
        } finally {
          state.busy = ''
          sync()
        }
      }

      const removeImported = async () => {
        if (state.busy) return
        state.busy = 'remove'
        state.notice = ''
        try {
          const result = await runtime.removeImportedScript()
          if (!result.ok) {
            state.notice = '移除失败：' + (result.error || '未知错误')
            safeToast(ctx, 'danger', state.notice)
            return
          }
          state.notice = '已移除导入脚本并恢复使用默认内置脚本。'
          safeToast(ctx, 'success', '已移除导入脚本')
        } catch (err) {
          state.notice = '移除失败：' + errorMessage(err)
          safeToast(ctx, 'danger', state.notice)
        } finally {
          state.busy = ''
          sync()
        }
      }

      const resetDefaults = async () => {
        if (state.busy) return
        state.busy = 'defaults'
        state.notice = ''
        try {
          const snap = await runtime.resetDefaults()
          sync(snap)
          state.notice = '已恢复默认设置：允许第三方换源兜底、使用默认内置脚本“' + snap.activeSourceName + '”（已导入的脚本仍保留）。'
          safeToast(ctx, 'success', '已恢复默认设置')
        } catch (err) {
          state.notice = '恢复默认失败：' + errorMessage(err)
          safeToast(ctx, 'danger', state.notice)
          sync()
        } finally {
          state.busy = ''
        }
      }

      const testScript = async () => {
        if (state.busy) return
        state.busy = 'test'
        state.notice = ''
        state.testResult = null
        try {
          const hostQuality = state.testQuality || '128'
          const outcome = await runtime.testActiveScript(hostQuality)
          state.testResult = outcome
          sync()
          if (outcome.ok) {
            safeToast(ctx, 'success', '脚本测试通过：' + (outcome.record && outcome.record.quality ? '返回 ' + outcome.record.quality + ' 音质' : '已返回播放地址'))
          } else {
            safeToast(ctx, 'warning', '脚本测试失败：' + truncateText((outcome.record && outcome.record.error) || '未返回可用地址', 120))
          }
        } catch (err) {
          state.testResult = {
            ok: false,
            record: {
              requestedQuality: state.testQuality,
              elapsedMs: 0,
              source: state.activeSource === 'imported' ? 'imported' : 'builtin',
              sourceName: state.activeSourceName,
              error: errorMessage(err),
            },
          }
          sync()
          safeToast(ctx, 'danger', '脚本测试异常：' + truncateText(errorMessage(err), 120))
        } finally {
          state.busy = ''
        }
      }

      const clearRecords = async () => {
        if (state.busy) return
        state.busy = 'clear'
        try {
          const snap = await runtime.clearRecords()
          sync(snap)
          state.testResult = null
        } catch (err) {
          state.notice = '清空失败：' + errorMessage(err)
        } finally {
          state.busy = ''
        }
      }

      // ---------- 渲染片段 ----------

      const renderNotice = () => {
        const busyText = state.busy ? BUSY_TEXT[state.busy] || '处理中…' : ''
        const text = state.notice && busyText ? state.notice + ' · ' + busyText : state.notice || busyText
        if (!text) return null
        return h('div', { style: S.notice }, text)
      }

      const renderBuiltinCard = (item) => {
        const meta = item || {}
        const id = String(meta.id || '')
        const activeNow = state.activeSource === id
        const isCommunity = meta.community === true || meta.kind === 'community'
        const infoParts = []
        if (meta.author) infoParts.push('作者：' + meta.author)
        if (Array.isArray(meta.qualities) && meta.qualities.length) infoParts.push('声明音质：' + meta.qualities.join(' / '))
        if (meta.license) infoParts.push('许可：' + meta.license + (isCommunity ? '（保留原版权声明）' : ''))
        return h(
          'div',
          { key: id, style: S.box, 'data-builtin-id': id, 'data-source-id': id },
          [
            h('div', { style: S.row }, [
              h('div', { style: S.badges }, [
                h('strong', { style: 'font-size:13px;' }, meta.name || id),
                meta.version ? h('span', { style: S.badgeMuted }, 'v' + meta.version) : null,
                isCommunity
                  ? h('span', { style: S.badgeMuted }, '社区第三方脚本')
                  : h('span', { style: S.badgeMuted }, '第三方脚本'),
                meta.license ? h('span', { style: S.badgeMuted }, meta.license) : null,
                activeNow ? h('span', { style: S.badgeActive }, '当前使用') : null,
                h('span', { style: S.badgeMuted }, formatBytes(meta.size || 0)),
              ]),
              activeNow
                ? null
                : h(
                    Button,
                    { variant: 'outline', size: 'xs', disabled: !!state.busy, onClick: () => selectSource(id) },
                    { default: () => (state.busy === 'switch' ? '切换中…' : '使用此脚本') },
                  ),
            ]),
            meta.description ? h('div', { style: S.hint }, meta.description) : null,
            infoParts.length ? h('div', { style: S.hint }, infoParts.join(' · ')) : null,
            meta.sourceUrl || meta.homepage
              ? h('div', { style: S.hint + S.mono }, '来源：' + (meta.sourceUrl || meta.homepage))
              : null,
            meta.licenseUrl
              ? h('div', { style: S.hint + S.mono }, '许可全文：' + meta.licenseUrl)
              : null,
            isCommunity
              ? h(
                  'div',
                  { style: S.hint },
                  '第三方社区脚本按原仓库/原作者声明随插件内置分发，版权归原作者所有；脚本内的解析接口由第三方社区维护，随时可能变更或失效，可用性、稳定性与音质不保证。',
                )
              : null,
          ],
        )
      }

      const renderBuiltinsBox = () => {
        const list = Array.isArray(state.builtins) ? state.builtins : []
        return h('div', { style: 'display:grid;gap:8px;' }, [
          h(
            'div',
            { style: S.hint },
            '以下脚本已随插件内置，无需导入，可直接点选切换（同一时间仅启用一个）：',
          ),
          ...list.map(renderBuiltinCard),
        ])
      }

      const renderImportedBox = () => {
        const meta = state.importedMeta
        if (!meta) {
          return h('div', { style: S.box, 'data-source-id': 'imported' }, [
            h('div', { style: S.row }, [
              h('div', { style: 'display:grid;gap:2px;min-width:0;' }, [
                h('strong', { style: 'font-size:13px;' }, '导入脚本（未导入）'),
                h(
                  'div',
                  { style: S.hint },
                  '单槽位：可导入任意 LX Music v2 兼容音源脚本（需声明 kg 音源与 musicUrl 动作），导入时会在隔离沙箱中校验能否初始化，并保存到插件目录 imported/script.js。',
                ),
              ]),
              h(
                Button,
                { variant: 'outline', size: 'xs', disabled: !!state.busy, onClick: importScript },
                { default: () => (state.busy === 'import' ? '校验中…' : '导入 LX 脚本…') },
              ),
            ]),
          ])
        }
        const activeNow = state.activeSource === 'imported'
        const detailParts = []
        if (meta.author) detailParts.push('作者：' + meta.author)
        if (meta.fileName) detailParts.push('文件：' + meta.fileName)
        if (meta.importedAt) detailParts.push('导入于 ' + formatDateTime(meta.importedAt))
        return h('div', { style: S.box, 'data-source-id': 'imported' }, [
          h('div', { style: S.row }, [
            h('div', { style: S.badges }, [
              h('strong', { style: 'font-size:13px;' }, meta.name || '导入脚本'),
              meta.version ? h('span', { style: S.badgeMuted }, 'v' + meta.version) : null,
              activeNow ? h('span', { style: S.badgeActive }, '当前使用') : null,
              h('span', { style: S.badgeMuted }, formatBytes(meta.size || 0)),
            ]),
            h('div', { style: S.rowWrap }, [
              activeNow
                ? null
                : h(
                    Button,
                    { size: 'xs', disabled: !!state.busy, onClick: () => selectSource('imported') },
                    { default: () => (state.busy === 'switch' ? '切换中…' : '使用此脚本') },
                  ),
              h(
                Button,
                { variant: 'outline', size: 'xs', disabled: !!state.busy, onClick: removeImported },
                { default: () => (state.busy === 'remove' ? '移除中…' : '移除') },
              ),
              h(
                Button,
                { variant: 'outline', size: 'xs', disabled: !!state.busy, onClick: importScript },
                { default: () => (state.busy === 'import' ? '校验中…' : '更换脚本…') },
              ),
            ]),
          ]),
          detailParts.length ? h('div', { style: S.hint }, detailParts.join(' · ')) : null,
          meta.description ? h('div', { style: S.hint }, meta.description) : null,
          meta.homepage ? h('div', { style: S.hint + S.mono }, meta.homepage) : null,
        ])
      }

      const renderSourceCard = () => {
        return h('div', { style: S.card }, [
          h('div', { style: S.sectionTitle }, ['音源来源']),
          h(
            'div',
            { style: S.hint },
            '仅当宿主内置解析全部失败后才触发（final-fallback），且只处理带 32 位酷狗 hash 的曲目。' +
              '音质请求优先从脚本声明的最低档位（128k → 320k → flac → flac24bit）开始，失败后逐档向上重试。' +
              '脚本运行在隐藏 iframe 中：sandbox="allow-scripts"（不透明源，无法访问宿主页面）并内嵌 CSP 禁止脚本直接联网，网络请求只能经宿主校验后代发。只导入你信任的脚本。',
          ),
          renderBuiltinsBox(),
          renderImportedBox(),
        ])
      }

      const renderOptionsCard = () => {
        return h('div', { style: S.card }, [
          h('div', { style: S.sectionTitle }, ['解析选项']),
          h('div', { style: S.row }, [
            h('div', { style: 'display:grid;gap:2px;min-width:0;' }, [
              h('span', { style: S.kvLabel }, '允许第三方换源兜底'),
              h(
                'div',
                { style: S.hint },
                '默认开启。开启时脚本可通过宿主代发访问公开第三方换源接口；内置脚本初始化时也可能请求上游版本检测地址。关闭后，沙箱层仅允许访问酷狗官方域名（*.kugou.com），所有非酷狗请求（含版本检测、内置社区脚本使用的聚合接口与用户导入脚本）一律拦截，且会重置当前沙箱以清除脚本内部缓存；付费/受限歌曲可能无法解析。',
              ),
            ]),
            h(Switch, {
              modelValue: state.settings.allowThirdParty,
              disabled: !!state.busy,
              'onUpdate:modelValue': (value) => toggleThirdParty(value),
            }),
          ]),
          h('div', { style: S.row }, [
            h('div', { style: 'display:grid;gap:2px;min-width:0;' }, [
              h('span', { style: S.kvLabel }, '恢复默认设置'),
              h('div', { style: S.hint }, '恢复为“允许第三方换源兜底 + 使用默认内置脚本”。不会删除已导入的脚本；如需删除请使用上方“移除”。'),
            ]),
            h(
              Button,
              { variant: 'outline', size: 'xs', disabled: !!state.busy, onClick: resetDefaults },
              { default: () => '恢复默认' },
            ),
          ]),
        ])
      }

      const renderTestResult = () => {
        const outcome = state.testResult
        if (!outcome) return null
        const rec = outcome.record || {}
        if (outcome.ok) {
          const line =
            '✓ 解析成功 · ' +
            sourceLabel(rec.source, rec.sourceName) +
            ' · 请求 ' + (rec.requestedQuality || '') + (rec.requestedLxQuality ? ' → 脚本档位 ' + rec.requestedLxQuality : '') +
            ' · 返回音质 ' + (rec.quality || '?') +
            ' · ' + (rec.elapsedMs || 0) + ' ms\n' + (rec.url || '')
          return h('pre', { style: S.pre + 'border:1px solid rgba(34,197,94,0.32);' }, line)
        }
        const detail = rec.requestedLxQuality ? ' · 最后尝试档位 ' + rec.requestedLxQuality : ''
        const line =
          '✗ 解析失败 · ' +
          sourceLabel(rec.source, rec.sourceName) +
          ' · 请求 ' + (rec.requestedQuality || '') + detail +
          ' · ' + (rec.elapsedMs || 0) + ' ms\n' + (rec.error || '未返回可用地址')
        return h('pre', { style: S.pre + 'border:1px solid rgba(239,68,68,0.32);' }, line)
      }

      const renderTestCard = () => {
        return h('div', { style: S.card }, [
          h('div', { style: S.sectionTitle }, ['脚本测试']),
          h(
            'div',
            { style: S.hint },
            '用当前启用的脚本解析测试曲目“' + TEST_TRACK.name + ' - ' + TEST_TRACK.artist + '”（免费曲目），验证脚本能否正常初始化并返回直链；请求会优先从脚本声明的最低档位开始逐档向上重试，结果同时写入下方最近记录。单次调用硬超时为 12 秒，总预算约 15 秒。',
          ),
          h('div', { style: S.rowWrap }, [
            h('span', { style: 'font-size:12px;opacity:0.75;' }, '测试音质'),
            h(
              'div',
              { style: 'width:190px;' },
              h(Select, {
                modelValue: state.testQuality,
                disabled: !!state.busy,
                options: TEST_QUALITY_OPTIONS,
                'onUpdate:modelValue': (value) => {
                  state.testQuality = String(value || '128')
                },
              }),
            ),
            h(
              Button,
              { variant: 'outline', size: 'xs', disabled: !!state.busy, onClick: testScript },
              { default: () => (state.busy === 'test' ? '测试中…' : '测试当前脚本') },
            ),
          ]),
          renderTestResult(),
        ])
      }

      const renderRecord = (record, index) => {
        const rec = record || {}
        const qualityLine = rec.ok
          ? (rec.requestedQuality || '') + (rec.quality ? ' → ' + rec.quality : '') + (rec.requestedLxQuality ? '（' + rec.requestedLxQuality + '）' : '')
          : (rec.requestedQuality || '') + (rec.requestedLxQuality ? '（最后尝试 ' + rec.requestedLxQuality + '）' : '')
        return h(
          'div',
          { key: String(rec.time || 0) + ':' + String(rec.hash || '') + ':' + index, style: S.listItem },
          [
            h('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
              h('span', { style: rec.ok ? S.badgeActive : S.badgeError }, rec.ok ? '成功' : '失败'),
              h('strong', { style: 'font-size:12.5px;font-weight:600;' }, (rec.title || '未知曲目') + (rec.artist ? ' - ' + rec.artist : '')),
              h(
                'span',
                { style: S.hint },
                formatClock(rec.time) + ' · ' + sourceLabel(rec.source, rec.sourceName) + ' · ' + qualityLine + ' · ' + (rec.elapsedMs || 0) + ' ms',
              ),
            ]),
            rec.ok && rec.url ? h('div', { style: S.hint + S.mono }, rec.url) : null,
            !rec.ok && rec.error
              ? h('div', { style: 'font-size:12px;line-height:1.55;color:rgb(220,38,38);word-break:break-word;white-space:pre-wrap;' }, rec.error)
              : null,
            h('div', { style: S.hint + 'opacity:0.45;' + S.mono }, 'hash: ' + (rec.hash || '')),
          ],
        )
      }

      const renderRecordsCard = () => {
        const records = Array.isArray(state.recentRecords) ? state.recentRecords : []
        return h('div', { style: S.card }, [
          h('div', { style: S.row }, [
            h('div', { style: S.sectionTitle }, ['最近解析记录（最多保留 10 条）']),
            records.length
              ? h(
                  Button,
                  { variant: 'outline', size: 'xs', disabled: !!state.busy, onClick: clearRecords },
                  { default: () => '清空记录' },
                )
              : null,
          ]),
          records.length === 0
            ? h('div', { style: S.hint }, '暂无记录。播放需要兜底的酷狗歌曲，或点击上方“测试当前脚本”后会出现在这里。')
            : h('div', { style: 'display:grid;gap:6px;' }, records.map(renderRecord)),
        ])
      }

      return () =>
        h('div', { style: S.root }, [
          renderNotice(),
          renderSourceCard(),
          renderOptionsCard(),
          renderTestCard(),
          renderRecordsCard(),
          h(
            'div',
            { style: S.hint },
            '触发位置：final-fallback（曲库与云盘均失败后）· 音源范围：仅酷狗 kg · 播放地址来自公开接口或第三方换源，可用性与音质不保证。',
          ),
        ])
    },
  })
}

// ==================== 插件生命周期 ====================

export async function activate(ctx) {
  // 防御性清理：极端情况下（热重载）旧实例仍存在
  if (activeInstance) {
    try { deactivate() } catch (err) { console.warn(LOG_PREFIX, '清理旧实例失败', err) }
  }

  const builtinPayload = BUILTINS_PAYLOAD && typeof BUILTINS_PAYLOAD === 'object' ? BUILTINS_PAYLOAD : {}
  const runtime = new KgLxRuntime({
    ctx,
    bridgeBase64: BRIDGE_BASE64,
    builtins: Array.isArray(builtinPayload.builtins) ? builtinPayload.builtins : [],
    defaultBuiltinId: builtinPayload.defaultId,
  })
  await runtime.load()

  const instance = {
    runtime,
    disposers: [],
    disposed: false,
  }
  activeInstance = instance

  // 1) 注册 final-fallback 音源解析器
  let disposeAudio = null
  try {
    disposeAudio = ctx.player.audioSource.register({
      id: 'kg-lx-fallback',
      position: 'final-fallback',
      order: 100,
      match({ track }) {
        return isKugouFallbackTrack(track)
      },
      async resolve(context) {
        try {
          return await runtime.resolve(context)
        } catch (err) {
          console.warn(LOG_PREFIX, 'resolve 异常', err)
          return null
        }
      },
    })
  } catch (err) {
    console.error(LOG_PREFIX, '注册音源解析器失败：', err)
    runtime.dispose('注册失败')
    activeInstance = null
    throw err
  }
  if (typeof disposeAudio === 'function') instance.disposers.push(disposeAudio)

  // 2) 注册设置页
  try {
    const SettingsPanel = createSettingsComponent(ctx, runtime)
    const disposeSettings = ctx.ui.settings.define({
      title: '酷狗 LX 音源兜底',
      description: '内置 pdone/lx-music-source 的酷狗 LX 音源脚本（经 gh-proxy.org 加速链接获取，可直接切换，无需导入）及导入的 LX 脚本；仅在宿主取源失败时兜底，可关闭第三方换源。',
      component: SettingsPanel,
    })
    if (typeof disposeSettings === 'function') instance.disposers.push(disposeSettings)
  } catch (err) {
    console.error(LOG_PREFIX, '注册设置页失败：', err)
    // 设置页失败不影响兜底解析能力
  }

  console.info(LOG_PREFIX, '已启用：position=final-fallback，来源=' + runtime.activeSource)
}

export function deactivate() {
  const instance = activeInstance
  activeInstance = null
  if (!instance || instance.disposed) return
  instance.disposed = true
  for (const dispose of instance.disposers.splice(0).reverse()) {
    try {
      if (typeof dispose === 'function') dispose()
    } catch (err) {
      console.warn(LOG_PREFIX, '清理资源失败', err)
    }
  }
  try {
    instance.runtime.dispose('插件已停用或卸载')
  } catch (err) {
    console.warn(LOG_PREFIX, '销毁运行时失败', err)
  }
}

export default { activate, deactivate }
