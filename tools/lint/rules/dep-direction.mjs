/**
 * `agentdeck/dep-direction`：**依赖方向单向无环**（`CLAUDE.md` 架构大图那一段）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这条规则值得存在
 * ══════════════════════════════════════════════════════════════════
 *
 * 仓库对依赖方向有一句明确的话：
 *
 *     `protocol ← domain ←（store-* / agent-core ← agent-*）`，apps 在最上层
 *
 * 但**一条机器判据都没有**——它只活在这句话里。这类腐坏的症状特别隐蔽：
 * 误加一条 import 之后，`tsc` 照样绿（包都在 workspace 里，解析得到）、测试照样绿
 * （测试就是这么跑的），只有"以后想单独拿走某个包"或者"想换存储实现"的时候才会发现
 * 已经拆不开了。而 `domain` 不认识任何存储实现那条（存储是端口
 * `packages/domain/src/ports/store.ts`）一旦被破，**换实现**这件事就永远做不成了。
 *
 * 同类事故在仓库里出现过：D294（终态三元组被写了五遍）、D122–D129（整条审核链退场时
 * 一批模块互相依赖、删不干净）。这条规则让"退场"重新变成可能。
 *
 * ══════════════════════════════════════════════════════════════════
 * 两条判据
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **包级方向**：每个单元能 import 哪些内部包，见下面的 `ALLOWED`（照着现状 +
 *    `CLAUDE.md` 那句话写的，逐条都有出处）。
 * ② **不许跨单元用相对路径**：`import '../../daemon/src/x.ts'` 这种写法绕过包名、
 *    绕过 `exports` 字段，也绕过这条规则未来的演化——跨单元一律走 `@agentdeck/xxx`。
 *
 * `import type`、`export … from`、`import()/require()` 都算（类型依赖同样会把两个包焊死）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 唯一出口：行尾 `dep-allow: <理由>`
 * ══════════════════════════════════════════════════════════════════
 *
 * 有一个用例是**故意**跨单元的：`packages/store-sqlite/src/port-thinness.test.ts`
 * 要同时持有两个存储适配器才能做"差分契约"（两边跑同一串操作、逐项对比），
 * 而它**只在测试里**、且注释里写明了"这份耦合到此为止"。
 * 这种豁免必须写在**那一行行尾**并写清理由（与 `probe-allow-retired`、`ui-style.md`
 * 的白名单是同一条纪律：不写理由的白名单三个月后就没人敢删了）。
 */

/**
 * 每个单元允许的内部依赖。**唯一出处**：`CLAUDE.md` 的「架构大图」+ 落地时的实测图
 * （`pnpm run lint` 全绿即代表现状符合这份表）。
 *
 * ⚠️ 加一条边要写清为什么；`'*'` 只给 `apps/daemon`（它是唯一装配点）。
 */
const ALLOWED = {
  // 最底层：不依赖任何内部包
  'packages/protocol': [],
  'packages/i18n': [],
  'packages/path-containment': [],
  // domain 只认识 protocol——**不认识任何存储实现**（存储是端口，见 ports/store.ts）
  'packages/domain': ['protocol'],
  // agent-core 依赖 protocol 但**不依赖 domain**（脱敏只能有一份：适配器如实上报命令行，
  // 脱敏由调用方用 domain 的 redactArgv 做）
  'packages/agent-core': ['protocol'],
  // 三个适配器：认识 agent-core 与 protocol
  'packages/agent-claude': ['agent-core', 'protocol'],
  'packages/agent-codex': ['agent-core', 'protocol'],
  'packages/agent-generic': ['agent-core', 'protocol'],
  // 存储实现：认识 domain（端口）与 protocol
  'packages/store-file': ['domain', 'protocol'],
  'packages/store-sqlite': ['domain', 'protocol'],
  // 编排：材料与 API 层，只认 protocol
  'packages/orchestration': ['protocol'],
  // 技能来源：下载/解析要借 agent-core 的能力
  'packages/skill-source': ['agent-core', 'protocol'],
  // 界面设计系统：只认词表
  'packages/ui': ['i18n'],
  // apps：装配点在 daemon；其余各取所需（都是 HTTP 客户端或纯界面）
  'apps/daemon': '*',
  // web 的 `server/` 是 daemon 托管静态产物用的（`exports` 只开了这一处）
  'apps/web': ['i18n', 'ui'],
  'apps/remote': ['i18n', 'path-containment', 'protocol', 'skill-source', 'ui'],
  'apps/cli': ['protocol'],
  'apps/mcp': ['protocol'],
}

function normalize(filename) {
  return filename.split('\\').join('/')
}

/** 路径所属的单元（`apps/daemon` / `packages/protocol`）；不在 apps|packages 下返回 `null`。 */
function unitOf(relPath) {
  const parts = relPath.split('/')
  if (parts.length < 2) return null
  if (parts[0] !== 'apps' && parts[0] !== 'packages') return null
  return `${parts[0]}/${parts[1]}`
}

/** 把 `./x` / `../y` 解析成仓库相对路径（`..` 越界时返回 `null`）。 */
function resolveRelative(fileRel, specifier) {
  const parts = fileRel.split('/')
  parts.pop() // 去掉文件名
  for (const piece of specifier.split('/')) {
    if (piece === '' || piece === '.') continue
    if (piece === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(piece)
  }
  return parts.join('/')
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '依赖方向单向无环：每个单元只许 import 表层指定的内部包，跨单元不许走相对路径（CLAUDE.md 架构大图）',
    },
    schema: [],
    messages: {
      forbiddenEdge:
        '`{{unit}}` 不该依赖 `@agentdeck/{{target}}`（依赖方向见 CLAUDE.md 架构大图：protocol ← domain ← store-*/agent-core ← agent-*，apps 在最上层）→ ' +
        '要么把这段逻辑挪到下层，要么通过端口/接口反转依赖；确实要加这条边就先改表并写清为什么',
      crossUnit:
        '跨单元的相对导入（`{{specifier}}` 落在 `{{target}}`）——它绕过包名与 `exports`，也绕过依赖方向检查 → 改成 `@agentdeck/…` 的包名导入；' +
        '包没导出这个符号就说明它不该被这个单元看见',
    },
  },
  create(context) {
    const fileRel = normalize(context.filename ?? context.getFilename()).replace(/^.*?agentdeck\//, '')
    const unit = unitOf(fileRel)
    if (unit === null) return {}
    const allowed = ALLOWED[unit]
    if (allowed === undefined) return {}
    const allowedSet = allowed === '*' ? null : new Set(allowed)
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    /** 这一行有没有写 `dep-allow: 理由`（豁免必须写理由，见文件头）。 */
    const waived = (node) => {
      const line = node.loc?.start.line ?? 0
      const text = sourceCode.lines[line - 1] ?? ''
      return /dep-allow:\s*\S/.test(text)
    }
    const check = (node, specifier) => {
      if (typeof specifier !== 'string') return
      if (waived(node)) return
      if (specifier.startsWith('@agentdeck/')) {
        if (allowedSet === null) return
        const target = specifier.slice('@agentdeck/'.length).split('/')[0]
        if (target !== undefined && allowedSet.has(target)) return
        context.report({ node, messageId: 'forbiddenEdge', data: { unit, target: target ?? '?' } })
        return
      }
      if (!specifier.startsWith('.')) return
      const resolved = resolveRelative(fileRel, specifier)
      if (resolved === null) return
      const target = unitOf(resolved)
      if (target === null || target === unit) return
      context.report({ node, messageId: 'crossUnit', data: { specifier, target } })
    }
    return {
      ImportDeclaration(node) {
        if (node.source.type === 'Literal') check(node, node.source.value)
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null && node.source !== undefined && node.source.type === 'Literal') {
          check(node, node.source.value)
        }
      },
      ExportAllDeclaration(node) {
        if (node.source.type === 'Literal') check(node, node.source.value)
      },
      ImportExpression(node) {
        if (node.source.type === 'Literal') check(node, node.source.value)
      },
      CallExpression(node) {
        // `require('…')`：仓库是纯 ESM，但工具脚本里可能有，顺手一起管
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'require') return
        const first = node.arguments[0]
        if (first !== undefined && first.type === 'Literal') check(node, first.value)
      },
    }
  },
}

export default rule
