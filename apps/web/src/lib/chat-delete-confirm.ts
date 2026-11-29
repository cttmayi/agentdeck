import type { TextParams, WebTextId } from '@agentdeck/i18n'

/**
 * **删对话的确认框该说什么**（D375）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这件事要单独一个函数（而不是一句静态文案）
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的原话：「我点删除对话，为什么提示我会删除。我明明在另外一个对话中
 * 引用了此目录」。
 *
 * 那句话原来是一句**条件句**——"平台自己写的东西会清掉、产出保留，没有产出就
 * 把目录一起删掉"。条件句在真要删的那一刻等于什么都没告诉人：人不知道**这一个**
 * 对话的目录会怎样，只知道自己被含糊地警告了一句，于是先怕一下（或者反过来，
 * 以为没事，结果目录没了）。
 *
 * 所以：界面先问服务端"这一个对话删下去会动到什么"（`GET …/delete-preview`），
 * 再按**四种真实结果**之一把话说明白：
 *
 *   · 目录里还有产出 ⇒ 只清平台残留，目录留着（说清几项）；
 *   · 目录里没有产出 ⇒ 连目录一起删；
 *   · 别的对话把它当工作目录 ⇒ 一个字节都不动（点名是谁）；
 *   · 目录是你自己指定的 ⇒ 不动。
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
function shortDir(path: string): string {
  const parts = path.split(/[/\\]/).filter((p) => p !== '')
  return parts[parts.length - 1] ?? path
}

/**
 * 拼出确认框的正文。
 *
 * `preview === null` = 拿不到预告（服务端挂了 / 老版本 daemon）⇒ 只说不承诺的那句。
 */
export function deleteConfirmMessage(t: Translate, preview: DeletePreview | null): string {
  const base = t('chat.deleteConfirm')
  if (preview === null || preview.plans.length === 0) {
    return `${base} ${t('chat.deleteWorkDirUnknown')}`
  }
  const plans = preview.plans
  const main = plans[0] as WorkDirPlanView
  /**
   * 优先级是有意的（同一件事只能落一个结局）：
   * 别人在用 > 没有产出（会删） > 有产出（会留） > 自己指定 > 不存在。
   * 最后那条理论上与"自己指定"互斥（自己指定的目录也报目录不存在），
   * 但两者说的是不同的事，所以按 skipped 的具体原因分开说。
   */
  const shared = plans.find((plan) => plan.sharedWith.length > 0)
  if (shared) {
    return `${base} ${t('chat.deleteWorkDirShared', {
      name: shortDir(shared.workDir),
      title: shared.sharedWith.map((user) => user.title || user.id).join('、'),
    })}`
  }
  const explicit = plans.find((plan) => plan.skipped === '使用者指定的工作目录，原样不动')
  if (explicit) {
    return `${base} ${t('chat.deleteWorkDirExplicit', { name: shortDir(explicit.workDir) })}`
  }
  if (!plans.some((plan) => plan.exists)) {
    return `${base} ${t('chat.deleteWorkDirMissing', { name: shortDir(main.workDir) })}`
  }
  const removing = plans.find((plan) => plan.willRemoveDir)
  if (removing) {
    return `${base} ${t('chat.deleteWorkDirRemoved', { name: shortDir(removing.workDir) })}`
  }
  const count = plans.reduce((sum, plan) => sum + plan.outputs.length, 0)
  return `${base} ${t('chat.deleteWorkDirKept', { name: shortDir(main.workDir), count })}`
}
