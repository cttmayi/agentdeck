<script lang="ts">
  /**
   * **短 id 那一格**（D289）——聊天与任务列表行、详情栏头都用它。
   *
   * 使用者："是否可以在每个聊天和任务显示一个 ID，后面我可以比较简单的描述给你，
   * 让你分析某个聊天来改善某些内容"。
   *
   * 三条决定（都在 `lib/short-id.ts` 里解释过原因）：
   *   · 显示**后 8 位**（ULID 的随机部分，同一秒批量建的东西也分得开）；
   *   · `title` 里放**完整 id**（鼠标一停就能核对/抄全）；
   *   · **点一下复制完整 id** 并 toast「已复制」——要贴给我或者贴进接口时不用手打。
   *
   * ⚠️ 它长得像"可点的字"（`.btn--link.btn--quiet`，ui-style §2.1 里"行内文字链"那一档），
   *   而且**刻意不写成 `<button>`**：列表行里"第几个 button"是探针量「删除按钮位置」的依据
   *   （`skeleton.delInset` 取 `querySelectorAll('button')[1]`），多一颗按钮会把那条判据
   *   指向别的东西。所以它是 `span[role=button]` + Enter/Space，读屏照样认。
   *
   * ★ D349：**默认不显示这一格**——它只服务"跟我说一个东西"，日常认东西靠名字与时间，
   *   多一格小字是噪声。开关只有一处来源（`/api/identity` 的 `debug`，即 daemon 的
   *   `--debug`），判定也只有一处（`shortIdsVisible`），所以六页不会各显一半。
   *   ⚠️ 隐藏时**整格不渲染**（不是 `visibility:hidden`）：留一个看不见的可点区域，
   *   探针的"第几个 button"和读屏都会踩空。
   */
  import { t } from '../lib/i18n.ts'
  import { shortIdLabel, shortIdsVisible } from '../lib/short-id.ts'
  import { identity } from '../lib/stores.ts'
  import { showToast } from '../lib/view.ts'

  /** 完整 id（`title` 与复制都用它）。 */
  export let id: string

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(id)
      showToast($t('common.copied'))
    } catch {
      // 剪贴板被拒（没 https / 没权限）⇒ 什么都不说，别把一次复制失败弹成错误
    }
  }
</script>

{#if shortIdsVisible($identity?.debug)}
<span
  class="btn--link btn--quiet mono fs-xs entity-id"
  role="button"
  tabindex="0"
  title={id}
  data-entity-id={id}
  onclick={() => void copy()}
  onkeydown={(e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      void copy()
    }
  }}
>{shortIdLabel(id)}</span>
{/if}

<style>
  /* 只剩可点的字（形状归 `.btn--link`）；这里只把它压回副信息那一行的基线 */
  .entity-id {
    white-space: nowrap;
    cursor: pointer;
  }
</style>
