import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CSV_MAX_COLS,
  CSV_MAX_ROWS,
  HEX_PEEK_BYTES,
  HIGHLIGHT_MAX_BYTES,
  absolutePathForReveal,
  pathForCopy,
  defaultFace,
  faceForOpening,
  fillsViewerBody,
  showsFaceSwitch,
  extOf,
  fileBrowserUrl,
  fileTabUrl,
  runMarkdownHrefUrl,
  fileKindOf,
  fileUrl,
  mediaFailureReason,
  mediaKindOf,
  previewMode,
  hasFace,
  hexDump,
  languageOf,
  highlightDecision,
  looksBinaryBytes,
  parseCsv,
  rawFaceIsHex,
  refineKind,
  resolveRelativePath,
  isHomePath,
  splitPath,
  standaloneFileViewerUrl,
  parseStandaloneFileViewerSearch,
} from './file-view.ts'
import { HIGHLIGHT_LANGUAGE_EXTENSIONS } from './highlight-languages.ts'

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

/**
 * 查看器的判据。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这组测试要挡住的是"看起来正常"的错
 * ══════════════════════════════════════════════════════════════════
 *
 * 把 Markdown 当纯文本显示、把一个二进制当文本显示、给一个认不出来的后缀配一套
 * 像模像样的语法配色——这三件事**都不报错**，界面上也"有东西"，只是它讲的不是
 * 事实。而这一栏存在的全部意义就是让使用者相信"我看到的就是磁盘上那个文件"。
 */
describe('文件查看器：按什么看', () => {
  test('服务端给的类型优先：图片 / PDF / HTML 直接就是它们自己', () => {
    assert.equal(fileKindOf('image/png', 'a.png'), 'image')
    assert.equal(fileKindOf('image/svg+xml', 'a.svg'), 'image')
    assert.equal(fileKindOf('application/pdf', 'a.pdf'), 'pdf')
    assert.equal(fileKindOf('text/html; charset=utf-8', 'a.html'), 'html')
  })

  test('★ octet-stream 是服务端的明确表态（"这不是我认识的文本"）⇒ 二进制', () => {
    // 扩展名会说谎：一个叫 .py 的二进制文件，按二进制处理才对
    assert.equal(fileKindOf('application/octet-stream', 'a.py'), 'binary')
    assert.equal(fileKindOf('application/octet-stream', 'a.bin'), 'binary')
  })

  test('★ 文本要再按扩展名细分——服务端把 .md / .json / .py 都发成 text/plain', () => {
    const t = 'text/plain; charset=utf-8'
    assert.equal(fileKindOf(t, 'README.md'), 'markdown')
    assert.equal(fileKindOf(t, 'notes.markdown'), 'markdown')
    assert.equal(fileKindOf(t, 'data.json'), 'json')
    assert.equal(fileKindOf(t, 'table.csv'), 'csv')
    assert.equal(fileKindOf(t, 'sort.py'), 'code')
    assert.equal(fileKindOf(t, 'Makefile'), 'code')
    assert.equal(fileKindOf(t, 'tools/GNUmakefile'), 'code')
    assert.equal(fileKindOf(t, 'Dockerfile'), 'code')
    assert.equal(fileKindOf(t, 'CMakeLists.txt'), 'code')
    assert.equal(fileKindOf(t, 'main.c'), 'code')
    assert.equal(fileKindOf(t, 'main.cpp'), 'code')
    assert.equal(fileKindOf(t, 'include/main.hpp'), 'code')
    assert.equal(fileKindOf(t, 'x.ts'), 'code')
    assert.equal(fileKindOf(t, 'app.swift'), 'code')
    assert.equal(fileKindOf(t, 'schema.proto'), 'code')
    assert.equal(fileKindOf(t, 'run.sh'), 'code')
    assert.equal(fileKindOf(t, 'a.yml'), 'code')
    assert.equal(fileKindOf(t, 'notes.txt'), 'text')
    // 没有扩展名的纯文本
    assert.equal(fileKindOf(t, 'LICENSE'), 'text')
  })

  test('application/json 也归 JSON（服务端对 .json 两条路都可能走）', () => {
    assert.equal(fileKindOf('application/json; charset=utf-8', 'a.json'), 'json')
  })

  test('★ 扩展名解析：点开头的隐藏文件不算扩展名', () => {
    assert.equal(extOf('a/b/c.py'), '.py')
    assert.equal(extOf('.gitignore'), '', '点开头是隐藏文件名，不是扩展名')
    assert.equal(extOf('noext'), '')
    assert.equal(extOf('UPPER.MD'), '.md', '大小写不影响判定')
  })

  test('★ 字节判据：NUL 或非法 UTF-8 ⇒ 二进制（扩展名骗不了人）', () => {
    assert.equal(looksBinaryBytes(utf8('普通的文本\n第二行')), false)
    assert.equal(looksBinaryBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])), true)
    // GBK「中文」：不含 NUL，但按 UTF-8 解码非法，不能静默显示成乱码
    assert.equal(looksBinaryBytes(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])), true)
  })

  test('★ refineKind：字节降级只对文本类生效，image/pdf 是服务端的明确表态', () => {
    // 回归：PNG 按 UTF-8 解出来必然带 NUL，绝不能把 image 降级成 binary——
    //   那正是"PNG 显示成原文、不能看图"这个 bug 的来源。
    assert.equal(refineKind('image', utf8('PNG\u0000\u0000\u0000IHDR')), 'image')
    assert.equal(refineKind('image', new Uint8Array()), 'image')
    assert.equal(refineKind('pdf', utf8('%PDF\u0000\u0000')), 'pdf')
    // 文本类照旧：叫 .txt 实为 zip 的，还是会被识破
    assert.equal(refineKind('text', utf8('PK\u0003\u0004\u0000\u0000')), 'binary')
    assert.equal(refineKind('code', utf8('PK\u0003\u0004\u0000\u0000')), 'binary')
    assert.equal(refineKind('markdown', new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])), 'binary')
    assert.equal(refineKind('markdown', utf8('干净的文本\n第二行')), 'markdown')
    // 已经是 binary 的不动
    assert.equal(refineKind('binary', utf8('任何内容')), 'binary')
  })
})

describe('文件查看器：音视频（2026-10）', () => {
  test('服务端给 video/*、audio/* ⇒ 就是它们', () => {
    assert.equal(fileKindOf('video/mp4', 'a.mp4'), 'video')
    assert.equal(fileKindOf('video/webm', 'a.webm'), 'video')
    assert.equal(fileKindOf('audio/mpeg', 'a.mp3'), 'audio')
    assert.equal(fileKindOf('audio/ogg', 'a.opus'), 'audio')
    // 带参数也要认得出
    assert.equal(fileKindOf('video/mp4; charset=binary', 'a.mp4'), 'video')
  })

  test('★ 老 daemon 回 octet-stream 时按后缀补上：那正是"视频显示成十六进制"的根因', () => {
    // 没有这一层，`.mp4` 会被当二进制给一屏 hex —— 使用者报的就是这个
    assert.equal(fileKindOf('application/octet-stream', 'clip.mp4'), 'video')
    assert.equal(fileKindOf('application/octet-stream', '资料/录音.m4a'), 'audio')
    // ⚠️ 但这条**只对媒体**：内容是二进制的 .py 仍然必须是二进制
    assert.equal(fileKindOf('application/octet-stream', 'a.py'), 'binary')
    assert.equal(fileKindOf('application/octet-stream', 'noext'), 'binary')
  })

  test('★ `.ts` 是 TypeScript，不是 MPEG-TS 视频', () => {
    // 把 .ts 当视频会让一堆源码文件变成播放器——这个后缀在本项目里最常见
    assert.equal(mediaKindOf('a.ts'), null)
    assert.equal(previewMode('a.ts'), 'bytes')
    assert.equal(fileKindOf('text/plain; charset=utf-8', 'a.ts'), 'code')
  })

  test('★ 取字节还是交给播放器：音视频一律"不下载"', () => {
    // 这条是"页面会不会被几百 MB 卡死"的分界线
    assert.equal(previewMode('clip.mp4'), 'stream')
    assert.equal(previewMode('dir/clip.webm'), 'stream')
    assert.equal(previewMode('song.mp3'), 'stream')
    assert.equal(previewMode('录音.WAV'), 'stream', '大小写不该改变结论')
    // 其余照旧自己取（文本 / hex / 图片）
    assert.equal(previewMode('note.md'), 'bytes')
    assert.equal(previewMode('photo.png'), 'bytes')
    assert.equal(previewMode('blob.bin'), 'bytes')
  })

  test('★ 放不出来时"是谁的事"：老 daemon 与浏览器不支持要分开说', () => {
    // 老 daemon：不认 Range（回 200）或类型还是 octet-stream——"只重建前端、刷新
    // 页面"是这个仓库的日常做法，所以这一档会经常撞上，该说的是"重启 daemon"
    assert.equal(
      mediaFailureReason({ status: 200, contentType: 'application/octet-stream' }),
      'unsupportedByDaemon',
    )
    assert.equal(mediaFailureReason({ status: 400, contentType: 'application/json' }), 'unsupportedByDaemon')
    // 206 但类型不对（老 daemon 的表里没有这个容器）
    assert.equal(
      mediaFailureReason({ status: 206, contentType: 'application/octet-stream' }),
      'unsupportedByDaemon',
    )
    // 接口是对的 ⇒ 那就是浏览器不认这个容器/编码（.mkv / .avi / HEVC…）
    assert.equal(
      mediaFailureReason({ status: 206, contentType: 'video/x-matroska' }),
      'unsupportedByBrowser',
    )
    assert.equal(mediaFailureReason({ status: 206, contentType: 'audio/ogg' }), 'unsupportedByBrowser')
  })

  test('后缀 → 类别：认不出给 null（不猜）', () => {
    assert.equal(mediaKindOf('a.mp4'), 'video')
    assert.equal(mediaKindOf('dir/a.MKV'), 'video')
    assert.equal(mediaKindOf('a.opus'), 'audio')
    assert.equal(mediaKindOf('a.wav'), 'audio')
    assert.equal(mediaKindOf('a.xyz'), null)
    assert.equal(mediaKindOf('noext'), null)
    assert.equal(mediaKindOf('archive.tar.gz'), null)
  })
})

describe('文件查看器：两面', () => {
  test('二进制只有「原文」；PDF 只有「渲染」；图片两面都有', () => {
    assert.equal(hasFace('binary', 'rendered'), false)
    assert.equal(hasFace('binary', 'raw'), true)
    // 图片两面都有：位图的原文是 hex，SVG 的原文是源码
    assert.equal(hasFace('image', 'rendered'), true)
    assert.equal(hasFace('image', 'raw'), true)
    assert.equal(hasFace('pdf', 'rendered'), true)
    assert.equal(hasFace('pdf', 'raw'), false)
    // 文本两侧都有
    for (const k of ['markdown', 'html', 'json', 'csv', 'code', 'text'] as const) {
      assert.equal(hasFace(k, 'rendered'), true, `${k} 应该有渲染面`)
      assert.equal(hasFace(k, 'raw'), true, `${k} 应该有原文面`)
    }
  })

  test('★★ 纯文本不画两面切换器：它两面的字一模一样（D309）', () => {
    /*
     * 使用者的原话："把没有支持渲染的格式上面的渲染模式选项去掉"。
     * 纯文本（`text`）没有着色 ⇒ 渲染面既没有行号也没有重排 ⇒ 与原文面**逐字相同**，
     * 那个切换器切了等于没切。
     *
     * ⚠️ `code` 必须留着：它的渲染面有行号 + 着色，原文面可编辑、不加任何加工，
     *    那是两件真不一样的东西。把这条判据写成"有高亮才画"会在加载时闪一下
     *    （高亮是异步算的）。
     */
    assert.equal(showsFaceSwitch('text'), false)
    for (const k of ['markdown', 'html', 'json', 'csv', 'code'] as const) {
      assert.equal(showsFaceSwitch(k), true, `${k} 两面真有差别，切换器要有`)
    }
    // 只有一面的那几档本来就不画（binary 只有原文、pdf/音视频只有渲染）
    for (const k of ['binary', 'pdf', 'video', 'audio'] as const) {
      assert.equal(showsFaceSwitch(k), false, `${k} 只有一面，不该有切换器`)
    }
  })

  test('★ 纯文本默认落到「原文」面——那是唯一能编辑的那一面（D309）', () => {
    // 切换器不画了，要是默认还落在"渲染"面，纯文本就再也改不了（`canEdit &&
    // face === 'raw'` 才给编辑框）。删界面元素 ≠ 删功能。
    assert.equal(defaultFace('text'), 'raw')
    assert.equal(defaultFace('code'), 'rendered')
  })

  test('默认看哪一面：能渲染的给渲染，二进制给原文', () => {
    assert.equal(defaultFace('markdown'), 'rendered')
    assert.equal(defaultFace('html'), 'rendered')
    assert.equal(defaultFace('json'), 'rendered')
    assert.equal(defaultFace('csv'), 'rendered')
    assert.equal(defaultFace('image'), 'rendered')
    assert.equal(defaultFace('binary'), 'raw')
    // 音视频默认就是**播放**那一面
    assert.equal(defaultFace('video'), 'rendered')
    assert.equal(defaultFace('audio'), 'rendered')
  })

  test('带行号打开时：会改变行结构的渲染面切原文，代码仍在渲染面跳行', () => {
    for (const kind of ['markdown', 'html', 'csv'] as const) {
      assert.equal(faceForOpening(kind, true), 'raw', `${kind} 带行号应能定位到源码行`)
      assert.equal(faceForOpening(kind, false), 'rendered', `${kind} 不带行号仍走默认渲染面`)
    }
    assert.equal(faceForOpening('code', true), 'rendered', '代码高亮保留源码行号')
    assert.equal(faceForOpening('json', true), 'rendered', 'JSON 按原文高亮，保留源码行号')
    assert.equal(faceForOpening('text', true), 'raw', '纯文本本来就在原文面')
    assert.equal(faceForOpening('pdf', true), 'rendered', 'PDF 只有渲染面')
  })

  test('★ 音视频只有「渲染」这一面（播放），没有可读的「原文」', () => {
    // 把几百 MB 拉进页面来 hex dump 前 512 字节是荒谬的；要看字节有「新标签页打开」
    for (const k of ['video', 'audio'] as const) {
      assert.equal(hasFace(k, 'rendered'), true, `${k} 应该有播放面`)
      assert.equal(hasFace(k, 'raw'), false, `${k} 不该有原文面`)
    }
  })

  test('★ 音视频不参与"字节像不像二进制"（与 image / pdf 同一个理由）', () => {
    // 一段 mp4 按 UTF-8 解出来必然带 NUL；拿这个去判断会把它误伤成二进制
    assert.equal(refineKind('video', new Uint8Array([0, 0])), 'video')
    assert.equal(refineKind('audio', new Uint8Array([0, 0])), 'audio')
    // 文本那一档照旧
    assert.equal(refineKind('text', utf8('a\u0000b')), 'binary')
  })

  test('原文面是 hex 还是文本：二进制与位图是 hex，SVG 是文本', () => {
    // 二进制：hex（老语义）
    assert.equal(rawFaceIsHex('binary'), true)
    // 位图：按字节看就是十六进制，与二进制共用 hex 显示
    assert.equal(rawFaceIsHex('image', 'a.png'), true)
    assert.equal(rawFaceIsHex('image', 'drawing/photo.jpg'), true)
    // SVG 是文本（XML）：原文给源码，不是 hex
    assert.equal(rawFaceIsHex('image', 'a.svg'), false)
    assert.equal(rawFaceIsHex('image', 'dir/a.svg'), false)
    // 不带路径时按位图处理（默认面不受影响）
    assert.equal(rawFaceIsHex('image'), true)
    // 音视频没有原文面（见 hasFace），这条只是把"它不是 hex"钉住：真要看字节
    // 该走「新标签页打开」，界面不该为此去下载整份文件
    assert.equal(rawFaceIsHex('video', 'a.mp4'), false)
    assert.equal(rawFaceIsHex('audio', 'a.mp3'), false)
    // 文本类都不是 hex
    assert.equal(rawFaceIsHex('text'), false)
    assert.equal(rawFaceIsHex('code'), false)
    assert.equal(rawFaceIsHex('markdown', 'a.md'), false)
  })

  test('★ 有独立承载面的预览都撑满正文，Markdown 正文与音频控制条不占 flex 余量', () => {
    assert.equal(fillsViewerBody('code', 'rendered', false), true)
    assert.equal(fillsViewerBody('code', 'raw', false), true)
    assert.equal(fillsViewerBody('json', 'rendered', false), true)
    assert.equal(fillsViewerBody('json', 'raw', false), true)
    assert.equal(fillsViewerBody('html', 'rendered', false), true)
    assert.equal(fillsViewerBody('html', 'raw', false), true)
    assert.equal(fillsViewerBody('pdf', 'rendered', false), true)
    assert.equal(fillsViewerBody('image', 'rendered', false), true)
    assert.equal(fillsViewerBody('video', 'rendered', false), true)
    assert.equal(fillsViewerBody('csv', 'rendered', false), true)
    assert.equal(fillsViewerBody('markdown', 'rendered', false), false)
    assert.equal(fillsViewerBody('audio', 'rendered', false), false)
    assert.equal(fillsViewerBody('binary', 'raw', false), true)
    assert.equal(fillsViewerBody('image', 'raw', false), true)
    assert.equal(fillsViewerBody('text', 'raw', true), true)
  })
})

describe('文件查看器：着色', () => {
  test('只有认得出的代码才着色', () => {
    assert.equal(highlightDecision('code', 1000), 'highlight')
    assert.equal(highlightDecision('text', 1000), 'plain', '纯文本没有语法可着')
    assert.equal(highlightDecision('json', 1000), 'highlight', 'JSON 与代码一样按原文高亮')
    assert.equal(highlightDecision('markdown', 1000), 'plain', 'Markdown 走渲染那一面')
  })

  test('★ 空文件不叫“文件太大”，只有真的超过阈值才禁止着色', () => {
    assert.equal(highlightDecision('code', 0), 'empty')
    assert.equal(highlightDecision('json', 0), 'empty')
    assert.equal(highlightDecision('code', HIGHLIGHT_MAX_BYTES), 'highlight', '正好等于阈值 ⇒ 还着')
    assert.equal(highlightDecision('code', HIGHLIGHT_MAX_BYTES + 1), 'too-large')
    assert.equal(highlightDecision('code', 8 * 1024 * 1024), 'too-large')
  })

  test('★ 语言映射：认不出来给 null（绝不 highlightAuto 猜一套错的配色）', () => {
    assert.equal(languageOf('a/b/sort.py'), 'python')
    assert.equal(languageOf('Makefile'), 'makefile')
    assert.equal(languageOf('tools/GNUmakefile'), 'makefile')
    assert.equal(languageOf('deps/rule.mk'), 'makefile')
    assert.equal(languageOf('Dockerfile'), 'dockerfile')
    assert.equal(languageOf('CMakeLists.txt'), 'cmake')
    assert.equal(languageOf('src/main.c'), 'c')
    assert.equal(languageOf('src/main.cpp'), 'cpp')
    assert.equal(languageOf('include/main.hpp'), 'cpp')
    assert.equal(languageOf('scripts/run.sh'), 'bash')
    assert.equal(languageOf('x.tsx'), 'typescript')
    assert.equal(languageOf('app.swift'), 'swift')
    assert.equal(languageOf('Program.cs'), 'csharp')
    assert.equal(languageOf('main.kt'), 'kotlin')
    assert.equal(languageOf('schema.proto'), 'protobuf')
    assert.equal(languageOf('script.ls'), 'livescript', '官方别名里 Lasso 也登记了 ls，但 .ls 文件归 LiveScript')
    assert.equal(languageOf('module.ml'), 'ocaml', '官方别名里 SML 也登记了 ml，但 .ml 文件归 OCaml')
    assert.equal(languageOf('notes.txt'), null)
    assert.equal(languageOf('weird.xyz'), null)
    assert.equal(languageOf('noext'), null)
  })

  test('★ highlight.js 的每种语言都有可识别的扩展名', () => {
    for (const language of Object.keys(HIGHLIGHT_LANGUAGE_EXTENSIONS)) {
      assert.equal(languageOf(`sample.${language}`), language)
    }
  })
})

describe('文件查看器：原文的呈现', () => {
  test('十六进制：每行 16 字节，右边配可打印字符（不可打印打点）', () => {
    const dump = hexDump(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x41, 0x00]))
    assert.match(dump, /^00000000 {2}50 4b 03 04 41 00/)
    assert.match(dump, /PK\.\.A\.$/, '可打印的原样，不可打印的是点')
  })

  test('★ 十六进制只取前一段（大文件不把整屏撑爆）', () => {
    const big = new Uint8Array(HEX_PEEK_BYTES * 4).fill(0x41)
    const lines = hexDump(big).split('\n')
    assert.equal(lines.length, HEX_PEEK_BYTES / 16, `只该有 ${HEX_PEEK_BYTES / 16} 行`)
  })

  test('路径拆成目录与文件名（标题栏里目录要弱化）', () => {
    assert.deepEqual(splitPath('a/b/c.md'), { dir: 'a/b/', name: 'c.md' })
    assert.deepEqual(splitPath('c.md'), { dir: '', name: 'c.md' })
    // ⚠️ Windows 的绝对路径：整条不能被当成"文件名"（2026-10 Windows 兼容性审计）
    assert.deepEqual(splitPath('C:\\Users\\ling\\wd\\clip.webm'), {
      dir: 'C:/Users/ling/wd/',
      name: 'clip.webm',
    })
    // 混用两种分隔符（Windows 上真会出现：daemon 给的相对路径是 `/`，使用者给的可能是 `\`）
    assert.deepEqual(splitPath('C:\\wd/sub\\clip.webm'), {
      dir: 'C:/wd/sub/',
      name: 'clip.webm',
    })
  })

  test('「新标签页打开」的地址与那一栏用的是同一套', () => {
    assert.equal(
      fileUrl('/api/conversations/c1', { path: 'out/我的 文件.md' }),
      '/api/conversations/c1/file?path=out%2F%E6%88%91%E7%9A%84%20%E6%96%87%E4%BB%B6.md',
    )
  })

  test('浏览器渲染的地址保留目录层级，HTML 的相对资源才能落在同一目录下', () => {
    assert.equal(
      fileBrowserUrl('/api/conversations/c1', { path: 'doc/我的 页面.html' }),
      '/api/conversations/c1/file/doc/%E6%88%91%E7%9A%84%20%E9%A1%B5%E9%9D%A2.html',
    )
    assert.equal(
      fileBrowserUrl('/api/runs/r1', { path: '/Users/ling/doc/page.html' }),
      '/api/runs/r1/file//Users/ling/doc/page.html',
    )
    assert.equal(
      fileBrowserUrl('/api/fs/skill:demo', { path: 'doc/page.html' }),
      '/api/fs/skill:demo/file?path=doc%2Fpage.html',
      '还没有目录路由的 scope 继续走原来的查询参数地址',
    )
  })

  test('Markdown 的新标签页进入应用查看器，HTML 仍交给浏览器直接打开', () => {
    const slash = String.fromCharCode(47)
    const base = ['', 'api', 'runs', 'r1'].join(slash)
    assert.equal(
      fileTabUrl(base, 'doc/readme.md'),
      standaloneFileViewerUrl(base, 'doc/readme.md'),
    )
    assert.equal(fileTabUrl(base, 'doc/page.html'), fileBrowserUrl(base, { path: 'doc/page.html' }))
    assert.equal(runMarkdownHrefUrl('r1', 'doc/readme.md'), standaloneFileViewerUrl(base, 'doc/readme.md'))
    assert.equal(runMarkdownHrefUrl('r1', 'mailto:a@example.com'), 'mailto:a@example.com')
  })

  test('独立查看器地址能还原文件范围，并拒绝不属于文件 API 的基址', () => {
    const slash = String.fromCharCode(47)
    const base = ['', 'api', 'conversations', 'c1'].join(slash)
    const url = standaloneFileViewerUrl(base, 'doc/说明.md')
    const search = url.slice(url.indexOf('?'))
    assert.deepEqual(parseStandaloneFileViewerSearch(search), {
      base,
      path: 'doc/说明.md',
    })
    assert.equal(
      parseStandaloneFileViewerSearch(
        `?fileBase=${encodeURIComponent(['', 'api', 'runs', 'r1', 'delete'].join(slash))}&filePath=a.md`,
      ),
      null,
    )
  })
})

/**
 * CSV 的「渲染」面。
 *
 * ⚠️ 这一面**不解释数据**：不做类型推断、不把空串显示成 `null`。它只做一件事——
 *    把"用逗号分隔、引号里可以有逗号"这件事拆对。
 */
describe('文件查看器：CSV 那一面', () => {
  test('基本拆分，末尾空行不算一行', () => {
    assert.deepEqual(parseCsv('a,b\n1,2\n').rows, [
      ['a', 'b'],
      ['1', '2'],
    ])
  })

  test('★ 引号里的逗号不算分隔符，两个引号是一个引号', () => {
    assert.deepEqual(parseCsv('name,note\n"张,三","他说""好"""\n').rows, [
      ['name', 'note'],
      ['张,三', '他说"好"'],
    ])
  })

  test('★ 引号里的换行不算换行', () => {
    assert.deepEqual(parseCsv('a\n"第一行\n第二行"\n').rows, [['a'], ['第一行\n第二行']])
  })

  test('★ 行/列超上限要明说截断了（不假装全在）', () => {
    const many = Array.from({ length: CSV_MAX_ROWS + 5 }, (_, i) => `r${i}`).join('\n')
    const out = parseCsv(many)
    assert.equal(out.rows.length, CSV_MAX_ROWS)
    assert.equal(out.truncated, true)

    const wide = [Array.from({ length: CSV_MAX_COLS + 3 }, () => 'x').join(',')].join('\n')
    assert.equal(parseCsv(wide).truncated, true)
    assert.equal(parseCsv(wide).rows[0]!.length, CSV_MAX_COLS)
  })

  test('★ 不做类型推断：原文怎么写就怎么显示', () => {
    assert.deepEqual(parseCsv('1.0,,yes\n').rows, [['1.0', '', 'yes']])
  })
})

/*
 * ★★ D505：查看器里就地跳转时的路径换算。
 *
 * 这些用例都是**真文档里出现过的写法**：`pstack-zh/README.md` 里 `[bug-fix]` 写的是
 * `skills/poteto-mode/playbooks/bug-fix.md`（相对它自己那层），同行还写了
 * `[bug fix](../pstack-repo/pstack/skills/poteto-mode/playbooks/bug-fix.md)`（要上溯一层）。
 * 换算错了的症状不是报错，而是点了 404 或者打开**另一个**同名文件——所以逐条钉住。
 */
describe('★★ D505：文档里的相对链接 ⇒ 相对工作目录的路径', () => {
  test('定位目录时，绝对路径、主目录与相对路径走同一个出口', () => {
    assert.equal(absolutePathForReveal('/work', '/Users/x/docs'), '/Users/x/docs')
    assert.equal(absolutePathForReveal('/work', '~/docs'), '~/docs')
    assert.equal(absolutePathForReveal('C:\\work', 'E:/docs'), 'E:/docs')
    assert.equal(absolutePathForReveal('/work/', 'notes/../docs'), '/work/docs')
    assert.equal(absolutePathForReveal('', 'docs'), '')
  })

  test('同一层：`notes/` 里写 `img/a.png`', () => {
    assert.equal(resolveRelativePath('notes/', 'img/a.png'), 'notes/img/a.png')
  })

  test('根上的文件：`README.md` 写 `a.md`（`fromDir` 是空串）', () => {
    assert.equal(resolveRelativePath('', 'a.md'), 'a.md')
  })

  test('★ 上溯一层：`pstack-zh/README.md` 里写 `../pstack-repo/pstack/x.md`', () => {
    assert.equal(
      resolveRelativePath('pstack-zh/', '../pstack-repo/pstack/x.md'),
      'pstack-repo/pstack/x.md',
    )
  })

  test('连续上溯、`./` 前缀都要吃掉', () => {
    assert.equal(resolveRelativePath('a/b/', '../../c.md'), 'c.md')
    assert.equal(resolveRelativePath('a/', './z.md'), 'a/z.md')
  })

  test('★ 上溯到工作目录之外 ⇒ 留下 `..`，交给 daemon 继续解析', () => {
    assert.equal(resolveRelativePath('a/', '../../x.md'), '../x.md')
  })

  test('绝对路径原样返回（能不能打开由 daemon 判，这里不猜）', () => {
    assert.equal(resolveRelativePath('notes/', '/Users/x/a.md'), '/Users/x/a.md')
    assert.equal(resolveRelativePath('notes/', 'E:/u/a.md'), 'E:/u/a.md')
  })

  test('Windows 的反斜杠也认', () => {
    assert.equal(resolveRelativePath('a/b/', '..\\c.md'), 'a/c.md')
  })
})

describe('FileViewer：复制路径', () => {
  test('有工作目录时复制绝对路径，并规范化相对路径', () => {
    assert.equal(pathForCopy('/Users/ling/project/', './src/../README.md'), '/Users/ling/project/README.md')
    assert.equal(pathForCopy('C:\\work', 'docs\\guide.md'), 'C:\\work/docs/guide.md')
  })

  test('本身已是绝对路径或主目录路径时原样复制', () => {
    assert.equal(pathForCopy('/work', '/Users/x/docs/notes.md'), '/Users/x/docs/notes.md')
    assert.equal(pathForCopy('/work', '~/docs/notes.md'), '~/docs/notes.md')
  })

  test('还不知道工作目录时退回相对路径', () => {
    assert.equal(pathForCopy('', './docs/../README.md'), 'README.md')
    assert.equal(pathForCopy('/work', ''), '')
  })
})

/*
 * ★★ D506（使用者："`~/.claude/rules/pstack-models.md` 这个路径不对，提示
 *    `pstack-zh/~/.claude/rules/pstack-models.md`"）：`~` 是**主目录**，不是段名。
 */
describe('★★ D506：`~` 开头的路径是主目录，不该被拼上文档目录', () => {
  test('原样返回（不拼 `fromDir`）', () => {
    assert.equal(
      resolveRelativePath('pstack-zh/', '~/.claude/rules/pstack-models.md'),
      '~/.claude/rules/pstack-models.md',
    )
    assert.equal(resolveRelativePath('', '~/a.md'), '~/a.md')
    assert.equal(resolveRelativePath('a/b/', '~'), '~')
  })

  test('认得出它是主目录路径（不把它当文档目录下的普通段名）', () => {
    assert.equal(isHomePath('~/.claude/x.md'), true)
    assert.equal(isHomePath('~'), true)
    assert.equal(isHomePath('~\\x.md'), true)
    assert.equal(isHomePath('a/~/x.md'), false)
    assert.equal(isHomePath('~x/y.md'), false)
  })
})
