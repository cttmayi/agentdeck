/**
 * 本仓库自己的 lint 规则集（ESLint 本地插件，`eslint.config.js` 里以 `agentdeck` 前缀接入）。
 *
 * 载体是 **ESLint**（编辑器点红、`--fix`、`--format`、disable 注释、`--cache` 全都白拿），
 * 但**规则一条都不是通用的**——它们要读本仓库的表：`requirements.md` 的决策编号、
 * `packages/i18n` 的词表、`tools/layout-probe` 的钩子名、`apps/daemon/src/server.ts`
 * 的路由表。所以规则自己写，判据也是自己写。
 *
 * 规则的**家族与取舍**见 `docs/design/lint-rules.md`；这里只做登记。
 *
 * ⚠️ 新增一条规则要同时做三件事，否则它就是一条"写了但没人遵守"的规则：
 *   ① 在下面登记；② 在 `eslint.config.js` 里按文件类型打开；③ 在 `lint-rules.md`
 *   写清"它拦的是什么缺陷、怎么合法地豁免"。
 */

import buttonType from './button-type.mjs'
import datasetDataPrefix from './dataset-data-prefix.mjs'
import depDirection from './dep-direction.mjs'
import firstSentence from './first-sentence.mjs'
import fieldHead from './field-head.mjs'
import i18nParams from './i18n-params.mjs'
import i18nLabelStatement from './i18n-label-statement.mjs'
import iconButtonLabel from './icon-button-label.mjs'
import lintDisableReason from './lint-disable-reason.mjs'
import listRowSub from './list-row-sub.mjs'
import intervalCleanup from './interval-cleanup.mjs'
import storeUnsubscribe from './store-unsubscribe.mjs'
import svelteTextCjk from './svelte-text-cjk.mjs'
import dNumber from './d-number.mjs'
import platformRead from './platform-read.mjs'
import pathContainment from './path-containment.mjs'
import pathInputBoundary from './path-input-boundary.mjs'
import persistedNullableOptional from './persisted-nullable-optional.mjs'
import portableCommand from './portable-command.mjs'
import silentCatch from './silent-catch.mjs'
import webCommandBoundary from './web-command-boundary.mjs'

/** @type {import('eslint').ESLint.Plugin} */
const plugin = {
  meta: { name: 'agentdeck', version: '0.0.0' },
  rules: {
    'silent-catch': silentCatch,
    'dataset-data-prefix': datasetDataPrefix,
    'd-number': dNumber,
    'dep-direction': depDirection,
    'first-sentence': firstSentence,
    'field-head': fieldHead,
    'button-type': buttonType,
    'svelte-text-cjk': svelteTextCjk,
    'icon-button-label': iconButtonLabel,
    'i18n-params': i18nParams,
    'i18n-label-statement': i18nLabelStatement,
    'lint-disable-reason': lintDisableReason,
    'list-row-sub': listRowSub,
    'interval-cleanup': intervalCleanup,
    'store-unsubscribe': storeUnsubscribe,
    'platform-read': platformRead,
    'path-containment': pathContainment,
    'path-input-boundary': pathInputBoundary,
    'persisted-nullable-optional': persistedNullableOptional,
    'portable-command': portableCommand,
    'web-command-boundary': webCommandBoundary,
  },
}

export default plugin
