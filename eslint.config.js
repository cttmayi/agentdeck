/**
 * ESLint 配置（flat config）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是 ESLint，而不是"自己写一个 runner"
 * ══════════════════════════════════════════════════════════════════
 *
 * 判据全是我们自己写的（见 `tools/lint/rules/`），框架提供的是**标准件**：
 * 编辑器里点红、`eslint --fix`、`--format`、`// eslint-disable-next-line`、
 * `--cache` 增量。这些自己实现要写一两百行，而且永远比不上别人维护的那份。
 *
 * 钉 **eslint 9**（不是 10）：10 要求 `node ^22.13`，而仓库对外承诺 `node >= 22.6`
 * ——为了一个 lint 工具去动那条承诺不值（`package.json` 的 `engines` 与
 * `CLAUDE.md` 的"≥ 22.6"是两处要一起改的东西，能不碰就不碰）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么**不开** `eslint:recommended`
 * ══════════════════════════════════════════════════════════════════
 *
 * 推荐集里值得要的那部分（未使用变量、不可达代码、重复键）**`tsc` 已经在管**：
 * 仓库开了 `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`，重复报一遍
 * 只会让"红"变成噪音——而噪音一旦出现，下一条真信号就没人看了。
 *
 * 所以这里只有两类内容：① 本仓库自己的规则；② 语法解析配置。没有第三条。
 */

import tsParser from '@typescript-eslint/parser'
import svelteParser from 'svelte-eslint-parser'
import agentdeck from './tools/lint/rules/index.mjs'

/**
 * 不扫的东西都有明确理由：
 *   · `dist/`：构建产物（`pnpm run build:web` 生成）；
 *   · `.cache/`：测试临时目录与 pnpm store（见 CLAUDE.md 硬约束 2）；
 *   · `ref/`：上游行为分析材料，不是本项目代码，且已 gitignore；
 *   · `docs/`：文档里的 `<style>` 是 `app.css` 的**逐字副本**（`sync-demo` 生成），
 *     改它等于改副本——那条一致性由 `tests/ui-style.test.ts` 判，不在这里重复。
 */
export const IGNORES = [
  '**/dist/**',
  '**/node_modules/**',
  '.cache/**',
  'ref/**',
  'docs/**',
  /*
   * **同步产物**（不是手写的）：`apps/daemon/catalog/{material,vendor}` 是
   * `docs/material` / `vendor` 的**逐字节副本**（`node tools/material/sync.mjs` 生成，
   * `tests/material-sync.test.ts` 钉着"两边必须一样"）。扫它们只会让人去"修"副本，
   * 而改副本就破同步判据——正确做法永远是改源、再同步。
   */
  'apps/daemon/catalog/**',
]

/** 本仓库的规则集（`docs/design/lint-rules.md` 有每一条的来由与豁免方式）。 */
const AGENTDECK_RULES = {
  'agentdeck/silent-catch': 'error',
  'agentdeck/dataset-data-prefix': 'error',
  'agentdeck/d-number': 'error',
  'agentdeck/dep-direction': 'error',
  'agentdeck/first-sentence': 'error',
  'agentdeck/field-head': 'error',
  'agentdeck/button-type': 'error',
  'agentdeck/svelte-text-cjk': 'error',
  'agentdeck/icon-button-label': 'error',
  'agentdeck/i18n-params': 'error',
  'agentdeck/i18n-label-statement': 'error',
  'agentdeck/lint-disable-reason': 'error',
  'agentdeck/list-row-sub': 'error',
  'agentdeck/interval-cleanup': 'error',
  'agentdeck/store-unsubscribe': 'error',
  'agentdeck/platform-read': 'error',
  'agentdeck/path-containment': 'error',
  'agentdeck/path-input-boundary': 'error',
  'agentdeck/persisted-nullable-optional': 'error',
  'agentdeck/portable-command': 'error',
  'agentdeck/web-command-boundary': 'error',
}

export default [
  { ignores: IGNORES },
  {
    files: ['**/*.ts', '**/*.mts'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2023,
      sourceType: 'module',
    },
    plugins: { agentdeck },
    rules: AGENTDECK_RULES,
  },
  {
    files: ['**/*.mjs', '**/*.js', '**/*.cjs'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
    plugins: { agentdeck },
    rules: AGENTDECK_RULES,
  },
  {
    /*
     * `.svelte`：模板与 `<script>` 是两段不同的语法，所以脚本交给 TS parser
     * （`parserOptions.parser`），模板由 `svelte-eslint-parser` 自己解析。
     */
    files: ['**/*.svelte'],
    languageOptions: {
      parser: svelteParser,
      parserOptions: {
        parser: { ts: tsParser, typescript: tsParser },
      },
      ecmaVersion: 2023,
      sourceType: 'module',
    },
    plugins: { agentdeck },
    rules: AGENTDECK_RULES,
  },
]
