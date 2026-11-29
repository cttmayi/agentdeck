import type { TextParams, WebTextId } from '@agentdeck/i18n'

/**
 * **删对话 / 删任务时"工作目录那一句"该说什么**（D375 / D383）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么单独一个函数（而不是一句静态文案）
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的原话（D375）：「我点删除对话，为什么提示我会删除。我明明在另外一个对话中
 * 引用了此目录」。
 *
 * 那句话原来是一句**条件句**——"平台自己写的东西会清掉、产出保留，没有产出就把目录
 * 一起删掉"。条件句在真要删的那一刻等于什么都没告诉人：人不知道**这一个**对象的目录
 * 会怎样，只知道自己被含糊地警告了一句。
 *
 * 所以：界面先问服务端"这一次删下去会动到什么"（`GET …/delete-preview`），再按
 * **四种真实结果**之一把话说明白：
 *
 *   · 目录里还有产出 ⇒ 只清平台残留，目录留着（说清几项）；
 *   · 目录里没有产出 ⇒ 连目录一起删；
 *   · 别的对话/任务把它当工作目录 ⇒ 一个字节都不动（点名是谁）；
 *   · 目录是你自己指定的 ⇒ 不动。
 *
 * ★ D383 把它从"删对话"抽出来给"删任务"共用：任务那边更离谱——使用者的任务唯一那条
 *   run 的 `workDir` 是**另一个任务的**自动目录（那间屋还被另外 7 条 run 用着），
 *   而任务侧的文案当时是写死的「平台分配的工作目录（…issue-<任务 id>/）」。
 *   两件事的**结局**是同一套，所以话术也只该有一份。
 *
 * ⚠️ 拿不到预告时退化成一句不承诺的话——**不要**在这时候猜"可能会删/可能不删"：
 *    猜错的那一半会让人以为自己的产出保住了。
 */
export interface WorkDirPlanView {
  workDir: string
  exists: boolean
  auto: boolean
  sharedWith: Array<{ id: string; title: string }>
  platformPaths: string[]
  outputs: string[]
  willRemoveDir: boolean
  skipped: string | null
}

export interface DeletePreview {
  auto: boolean
  plans: WorkDirPlanView[]
}

type Translate = (key: WebTextId, params?: TextParams) => string

/** 一句话里只说目录名（完整路径太长，把对话框挤满；人认得出自己的目录名）。 */
export function shortDir(path: string): string {
  const parts = path.split(/[/\\]/).filter((p) => p !== '')
  return parts[parts.length - 1] ?? path
}

/**
 * 拼出"工作目录会怎样"的那一句。
 *
 * 优先级是有意的（同一件事只能落一个结局）：
 * 别人在用 > 自己指定 > 目录不存在 > 没有产出（会删） > 有产出（会留）。
 * ⚠️ "别人在用"必须排第一：它是唯一一条"什么都不动"的结局，说错了会让人以为
 *    自己的产出（或别人的产出）有风险。
 */
export function workDirSentence(t: Translate, preview: DeletePreview | null): string {
  if (preview === null || preview.plans.length === 0) {
    return t('chat.deleteWorkDirUnknown')
  }
  const plans = preview.plans
  const main = plans[0] as WorkDirPlanView
  const shared = plans.find((plan) => plan.sharedWith.length > 0)
  if (shared) {
    return t('chat.deleteWorkDirShared', {
      name: shortDir(shared.workDir),
      title: shared.sharedWith.map((user) => user.title || user.id).join('、'),
    })
  }
  const explicit = plans.find((plan) => plan.skipped === '使用者指定的工作目录，原样不动')
  if (explicit) {
    return t('chat.deleteWorkDirExplicit', { name: shortDir(explicit.workDir) })
  }
  if (!plans.some((plan) => plan.exists)) {
    return t('chat.deleteWorkDirMissing', { name: shortDir(main.workDir) })
  }
  const removing = plans.find((plan) => plan.willRemoveDir)
  if (removing) {
    return t('chat.deleteWorkDirRemoved', { name: shortDir(removing.workDir) })
  }
  const count = plans.reduce((sum, plan) => sum + plan.outputs.length, 0)
  return t('chat.deleteWorkDirKept', { name: shortDir(main.workDir), count })
}
