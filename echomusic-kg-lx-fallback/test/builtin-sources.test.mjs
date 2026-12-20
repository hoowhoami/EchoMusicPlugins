import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = path.join(root, 'src')
const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'builtin-sources.json'), 'utf8'))
const sourceById = new Map(manifest.sources.map((item) => [item.id, item]))
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

// 来自 pdone/lx-music-source 活跃清单、声明酷狗 kg、且在 2026-12-20 实测中可解析免费曲与付费曲的 7 个源
// （均通过 gh-proxy.org 加速链接下载；jiexiang 仅含 1 行 kg 后端域名修正）
const PDONE_HASHES = {
  doubao: 'c630fa29c6f7f1b7edd6b7a17b0e122cae475161d1e055d5082a8a250197f1c2',
  fish: '33c2a263934bf915f091f5c8d0ec5439e3a40b6274727f41f76bb5b806ec271b',
  helloworld: '12d7a289647b4f4ff8b94d4b27d06a55b7ca9b9be6ac89c602cac2052eced723',
  hyw: 'aed5c0cf66239f76781a68c03958bb940ba0c73b896f52c1a1b80b5c27b3a8ba',
  jiexiang: '004d46ec92f141fa81964877755755a41f8eddede72f1131d2a1eb7633dd06d6',
  xinghai: '32354bd9c539e15c96cf3c3bbeff862ea446b17097eb40730ed0a14b3f400cee',
  xinglan: 'd186346cec8f813dc447bebcc4d5a29a5ad41f62c90102edb196d67cc870eaf2',
}

const EXPECTED_IDS = ['doubao', 'fish', 'helloworld', 'hyw', 'jiexiang', 'xinghai', 'xinglan', 'wangqi']
const REMOVED_INVALID_IDS = [
  'changqing', 'feichangdao', 'flower', 'huibq', 'juhe', 'qdy', 'qingliang', 'yuningxi',
]
const REMOVED_INVALID_HASHES = {
  changqing: '6a942987c1e111a113376fbf8ff9fb677c487058f16ce792779c72f69c4ed6de',
  feichangdao: '49486cab064e64d5ad63723e670c44ee55eadadcc790ccf493351fbde64284d7',
  flower: '15c166987edde41cf5917b3160c0ab253ff17e5e6bc6765c9eaa11a822c4aa97',
  huibq: 'a9adeb456690b523008038224091cee31977606302d79082eb06adb3c75c9146',
  juhe: 'f7a661f01af7ea23035d5fac3b89d7c756372fc8a64bbfd649918f8a101cbf33',
  qdy: 'ee8470a3752be598b1215209b6f4ffd7fd53af67d54a8b458cebe110e5610911',
  qingliang: 'f5d589c4ebe583800b25fe12e35dfd4f807f1758bfbea83054df4b9a4f95aa29',
  yuningxi: '5dd4752c16c17f7bab45dccf87dcd3f3c2a6e251e62bad68bde9554bfd275f79',
}

test('内置源清单：默认 jiexiang，仅保留实测有效的 7 个 pdone 源 + 忘欺，共 8 个社区脚本', () => {
  assert.equal(manifest.defaultId, 'jiexiang')
  assert.deepEqual(manifest.sources.map((item) => item.id), EXPECTED_IDS)
  assert.ok(!manifest.sources.some((item) => item.id === 'official'), '官方音源应已移除')
  assert.equal(fs.existsSync(path.join(srcDir, 'community', 'official-lx-music-source.lx.js')), false)
  assert.equal(fs.existsSync(path.join(srcDir, 'community', 'LICENSE-official.txt')), false)
  assert.equal(fs.existsSync(path.join(srcDir, 'community', 'README-official.md')), false)
  const supported = ['128k', '320k', 'flac', 'flac24bit']
  for (const item of manifest.sources) {
    assert.equal(item.kind, 'community', item.id + ' 应为社区第三方脚本')
    assert.equal(item.community, true, item.id + ' community 应为 true')
    assert.ok(item.name && item.version && item.author && item.description, item.id + ' 元数据不完整')
    assert.ok(item.license, item.id + ' 缺少许可/声明字段')
    assert.ok(item.sourceUrl && item.homepage, item.id + ' 缺少来源链接')
    assert.ok(Array.isArray(item.qualities) && item.qualities.length > 0, item.id + ' 缺少声明音质')
    assert.ok(item.qualities.includes('128k'), item.id + ' 至少应声明 128k')
    assert.deepEqual(item.qualities, supported.filter((q) => item.qualities.includes(q)), item.id + ' 音质应归一化为受支持档位')
    const file = path.join(srcDir, item.file)
    assert.ok(fs.existsSync(file) && fs.statSync(file).size > 500, item.id + ' 脚本文件缺失或过小：' + file)
  }
  // 2026-12-20 实测无效的 8 个源必须已从清单与目录中移除
  for (const id of REMOVED_INVALID_IDS) {
    assert.ok(!sourceById.has(id), id + ' 实测无效，不应保留在内置清单')
    assert.equal(fs.existsSync(path.join(srcDir, 'community', id + '.lx.js')), false, id + '.lx.js 应从 src/community 删除')
    assert.equal(fs.existsSync(path.join(srcDir, 'community', 'LICENSE-' + id + '.txt')), false, id + ' 配套 LICENSE 应已删除')
    assert.equal(fs.existsSync(path.join(srcDir, 'community', 'README-' + id + '.md')), false, id + ' 配套 README 应已删除')
  }
  // pdone 清单中不声明 kg 的源（grass / huanyin / suyin）与 archive/ 归档源不应内置
  for (const id of ['grass', 'huanyin', 'suyin', 'ikun', 'sixyin']) {
    assert.ok(!sourceById.has(id), id + ' 不应作为内置 kg 源')
    assert.equal(fs.existsSync(path.join(srcDir, 'community', id + '.lx.js')), false)
  }
})

test('pdone 内置源：加速链接为 gh-proxy.org，脚本哈希与固定值一致（jiexiang 仅 1 行域名修正）', () => {
  for (const [id, expectedSha] of Object.entries(PDONE_HASHES)) {
    const item = sourceById.get(id)
    assert.ok(item, '缺少内置源：' + id)
    assert.equal(item.sourceUrl, 'https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/' + id + '/latest.js')
    assert.ok(item.homepage.startsWith('https://'), id + ' homepage 应为 https 链接')
    const file = path.join(srcDir, item.file)
    assert.equal(sha256(file), expectedSha, id + ' 脚本哈希与内置版本固定值不一致' + (id === 'jiexiang' ? '（jiexiang 含 1 行 kg 后端域名修正）' : '（应原样内置未修改）'))
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(!/raw\.githubusercontent\.com|gh-proxy\.org/.test(text), id + ' 脚本内部不应包含 GitHub raw / 加速代理引用')
    if (id === 'jiexiang') {
      // 唯一本地差异：kg 后端 yy.zddyr.top → yy.kxwa.top（避开系统代理下的 TLS 握手失败），其余平台仍为上游原值
      assert.ok(text.includes("https://yy.kxwa.top/lx/api/?source=kg&quality="), 'jiexiang kg 后端应使用 yy.kxwa.top')
      assert.ok(!text.includes("https://yy.zddyr.top/lx/api/?source=kg&quality="), 'jiexiang kg 后端不应再使用 yy.zddyr.top')
      assert.equal((text.match(/yy\.zddyr\.top/g) || []).length, 2, 'jiexiang 其余平台应保持上游 yy.zddyr.top 共 2 处')
    }
  }
  // 允许保留的许可声明原文
  assert.match(fs.readFileSync(path.join(srcDir, 'community', 'hyw.lx.js'), 'utf8'), /@license\s+MIT/)
  assert.match(fs.readFileSync(path.join(srcDir, 'community', 'xinghai.lx.js'), 'utf8'), /@license\s+仅供学习交流，请支持正版/)
  assert.match(fs.readFileSync(path.join(srcDir, 'community', 'xinglan.lx.js'), 'utf8'), /@license\s+MIT/)
  assert.match(fs.readFileSync(path.join(srcDir, 'community', 'jiexiang.lx.js'), 'utf8'), /@license\s+MIT/)
})

test('忘欺音乐库音源保持原样，第三方声明与来源标注在文档中', () => {
  const wangqi = sourceById.get('wangqi')
  assert.equal(sha256(path.join(srcDir, wangqi.file)), 'e83c78c624377484fedd2e107f16adac24dded996befe1bf2802aa3cf7481634')
  assert.equal(wangqi.license, 'MIT')
  assert.equal(wangqi.sourceUrl, 'https://github.com/AyanamiRei-lu/wangqi-lx-source')

  const notices = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8')
  for (const sha of [...Object.values(PDONE_HASHES), 'e83c78c624377484fedd2e107f16adac24dded996befe1bf2802aa3cf7481634']) {
    assert.ok(notices.includes(sha), 'THIRD_PARTY_NOTICES 缺少哈希：' + sha)
  }
  for (const sha of Object.values(REMOVED_INVALID_HASHES)) {
    assert.ok(!notices.includes(sha), 'THIRD_PARTY_NOTICES 不应再含已移除脚本哈希：' + sha)
  }
  assert.match(notices, /gh-proxy\.org\/raw\.githubusercontent\.com\/pdone\/lx-music-source\/main\//)
  assert.match(readme, /gh-proxy\.org\/raw\.githubusercontent\.com\/pdone\/lx-music-source\/main\//)
  assert.match(notices, /实测无效|已移除/)
  for (const id of REMOVED_INVALID_IDS) {
    assert.ok(notices.includes('`' + id + '`'), 'THIRD_PARTY_NOTICES 应记录已移除源及原因：' + id)
    assert.ok(readme.includes('`' + id + '`'), 'README 应记录已移除源及原因：' + id)
  }
  assert.ok(!/\bofficial\b/i.test(fs.readFileSync(path.join(srcDir, 'builtin-sources.json'), 'utf8')), '内置源清单不应再包含 official')
})
