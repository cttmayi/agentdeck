import type { TextParams, WebTextId } from '@agentdeck/i18n'
import { workDirSentence, type DeletePreview } from './delete-preview.ts'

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
/*
 * ★ D383：类型与"工作目录那一句"搬到了 `delete-preview.ts`——任务删除（`task-delete-confirm.ts`）
 * 用的是**同一套话术**（它也可能是"目录被别的任务用着"），两份各写一份迟早就漂。
 * 这里 re-export 一次，老的 import 不用改。
 */
export type { DeletePreview, WorkDirPlanView } from './delete-preview.ts'
export { shortDir, workDirSentence } from './delete-preview.ts'

type Translate = (key: WebTextId, params?: TextParams) => string

/**
 * 拼出确认框的正文。
 *
 * `preview === null` = 拿不到预告（服务端挂了 / 老版本 daemon）⇒ 只说不承诺的那句。
 */
export function deleteConfirmMessage(t: Translate, preview: DeletePreview | null): string {
  return `${t('chat.deleteConfirm')} ${workDirSentence(t, preview)}`
}
