/**
 * ```mermaid 画出来的图**点开看大图**（D489 乙档）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要这一层（它解决的是"算术问题"，不是排版问题）
 * ══════════════════════════════════════════════════════════════════
 *
 * 聊天正文的宽度是定死的（实测约 860px），而画布里的图写的是 `max-width: 100%`
 * ⇒ 比画布宽的图**只能被等比压小**。25 个节点的流程图横过来有 4722px 宽，压到
 * 860px 就是 0.18 倍：16px 的字剩 **2.9px**。竖过来 557px 宽倒是原尺寸，可是
 * 3206px 高，在 45vh 的框里要滚 7.9 屏。
 *
 * 两条路都不好用，**25 个节点挤不进 860px 且看得清**——这是算术，换排版算法救不回来。
 * 所以补一条后路：**要看就点开，按原尺寸看，拖到哪看到哪**。
 * 浮层用的是抽屉/对话框那套老壳（`.drawer-backdrop` + `.modal`），不新造控件。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三个决定
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **初值就是「原尺寸」（100%）**，不是「适应屏幕」。按屏幕缩放正是聊天里那个
 *    0.18 倍——点开还是看不清，等于白点。想要"整张图一眼看全"再点「适应屏幕」。
 *    （第一版取的是 `max(适应屏幕, 75%)`，实测发现它对**比视口高**的竖图反而会
 *    缩到 0.75：360×1030 的图在 1076×495 的浮层里"适应屏幕"= 0.48，于是被抬到
 *    0.75 ——比原尺寸更小。既然"点开是为了看清"，初值只能是 1。）
 * ② **滚轮缩放、拖动平移、双击在「100% / 适应屏幕」之间切**。图是拿来读的，
 *    手势要比按钮快。
 * ③ **Esc 关掉，且在 `document` 的捕获阶段截住**：聊天页自己也吃 Esc（切命令菜单），
 *    让它跟着反应等于"关个浮层顺手做了别的事"。
 */

import { get } from 'svelte/store'
import { t } from './locale.ts'

/** 一张图的自然尺寸（`viewBox` 的宽高，单位与 SVG 用户坐标一致）。 */
export type FigureSize = { width: number; height: number }

/** 视口尺寸（浮层里放图的那块地方）。 */
export type ViewportSize = { width: number; height: number }

/** 缩放/平移的**状态**：`x`/`y` 是图左上角在视口里的像素位置（`transform-origin: 0 0`）。 */
export type ZoomState = { scale: number; x: number; y: number }

/** 缩放上下限：再小就没法读，再大就是一张全是线条的图。 */
export const ZOOM_MIN = 0.1
export const ZOOM_MAX = 8

export function clampScale(scale: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale))
}

/**
 * 把整张图缩到刚好放进视口——**只缩不放**（小图保持原尺寸，放大没有意义，只会糊）。
 * 图尺寸缺失（拿不到 `viewBox`）时按原尺寸处理。
 */
export function fitScale(figure: FigureSize, view: ViewportSize): number {
  if (figure.width <= 0 || figure.height <= 0) return 1
  if (view.width <= 0 || view.height <= 0) return 1
  return clampScale(Math.min(1, view.width / figure.width, view.height / figure.height))
}

/** 让图在视口里居中（给定缩放比）。 */
export function centered(state: { scale: number }, figure: FigureSize, view: ViewportSize): ZoomState {
  return {
    scale: state.scale,
    x: (view.width - figure.width * state.scale) / 2,
    y: (view.height - figure.height * state.scale) / 2,
  }
}

/**
 * 以**光标那一点**为锚缩放：屏幕上那一点缩放前后**不动**。
 *
 * 不用这个的话，滚轮缩小时图会朝左上角跑——想看的那个节点跑出视野，得一边滚
 * 一边拖，很难对准。
 */
export function zoomAt(
  state: ZoomState,
  nextScale: number,
  pointer: { x: number; y: number },
): ZoomState {
  const scale = clampScale(nextScale)
  const ratio = scale / state.scale
  return {
    scale,
    x: pointer.x - (pointer.x - state.x) * ratio,
    y: pointer.y - (pointer.y - state.y) * ratio,
  }
}

/** 当前开着的那一个（同一时刻只留一个浮层）。 */
let active: (() => void) | null = null

let seq = 0

/**
 * 复制一份可以**独立摆尺寸**的图。
 *
 * ⚠️ mermaid 的根元素带 `width="100%"` 与内联 `max-width: <自然宽>px`——正是这两个
 *   把图压进聊天栏的。浮层里要按原尺寸看，所以两样都得改掉。
 * ⚠️ 它内嵌的 `<style>` 是 `#mermaid-<n>` **作用域**的（`#mermaid-7 .node{…}`），
 *   连 `<marker id="mermaid-7_…">` 一起。所以整段标记里把旧 id 换成新 id，否则
 *   复制出来的图**一个样式都不生效**（会变成一堆黑线）。
 */
function cloneFigure(svg: SVGSVGElement): { el: SVGSVGElement; size: FigureSize } {
  const box = svg.viewBox.baseVal
  const rect = svg.getBoundingClientRect()
  const width = Math.round(box.width > 0 ? box.width : rect.width)
  const height = Math.round(box.height > 0 ? box.height : rect.height)
  const oldId = svg.getAttribute('id') ?? ''
  seq += 1
  const freshId = `mermaid-zoom-${String(seq)}`
  const markup = oldId === '' ? svg.outerHTML : svg.outerHTML.split(oldId).join(freshId)
  const host = document.createElement('div')
  host.innerHTML = markup
  const el = host.querySelector('svg')
  if (el === null) throw new Error('no svg')
  el.setAttribute('width', String(width))
  el.setAttribute('height', String(height))
  el.style.maxWidth = 'none'
  return { el, size: { width: Math.max(1, width), height: Math.max(1, height) } }
}

/**
 * 打开浮层看这张图。`sourceSvg` 是聊天里那一份（只读，不动它）。
 *
 * 关掉时会把焦点还回去（`restoreFocus`）——键盘使用者不该被丢在文档末尾。
 */
export function openMermaidZoom(sourceSvg: SVGSVGElement): void {
  // 一次只留一个：连点两张图不该叠出一摞浮层
  active?.()

  let close = (): void => {}
  try {
    const { el: figure, size } = cloneFigure(sourceSvg)
    close = mount(figure, size)
  } catch {
    // 复制不出来就不开浮层（正文里那张图还在，没损失）
    return
  }
  active = close
}

function mount(figure: SVGSVGElement, size: FigureSize): () => void {
  const restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null

  const backdrop = document.createElement('div')
  backdrop.className = 'drawer-backdrop'
  backdrop.setAttribute('role', 'presentation')

  const modal = document.createElement('div')
  modal.className = 'modal full mermaid-zoom'
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  modal.setAttribute('aria-label', get(t)('markdown.mermaidDiagram'))
  modal.tabIndex = -1

  const head = document.createElement('div')
  head.className = 'modal-head'
  const title = document.createElement('h2')
  title.textContent = get(t)('markdown.mermaidDiagram')
  /*
   * 两颗缩放档位用 `.chip-row`（"从几档里选一个"的那一族，自带 `.active` 样式），
   * 关闭用 `.btn--ghost`——与抽屉、别处对话框的收尾按钮同一个形状。
   */
  const actions = document.createElement('span')
  actions.className = 'chip-row'
  const fitBtn = document.createElement('button')
  fitBtn.type = 'button'
  fitBtn.textContent = get(t)('markdown.mermaidZoomFit')
  const actualBtn = document.createElement('button')
  actualBtn.type = 'button'
  actualBtn.textContent = get(t)('markdown.mermaidZoomActual')
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'btn btn--ghost btn--sm'
  closeBtn.textContent = get(t)('common.close')
  actions.append(fitBtn, actualBtn)
  head.append(title, actions, closeBtn)

  const body = document.createElement('div')
  body.className = 'modal-body fill-body'
  const view = document.createElement('div')
  view.className = 'mermaid-zoom-view'
  // 拖动平移是这里的主要手势：别让它顺手选中图上的文字（要复制去正文里那张）
  view.style.userSelect = 'none'
  const stage = document.createElement('div')
  stage.className = 'mermaid-zoom-stage'
  stage.append(figure)
  view.append(stage)
  body.append(view)
  modal.append(head, body)

  let state: ZoomState = { scale: 1, x: 0, y: 0 }
  const viewport = (): ViewportSize => ({ width: view.clientWidth, height: view.clientHeight })
  const apply = (): void => {
    stage.style.transform = `translate(${String(state.x)}px, ${String(state.y)}px) scale(${String(state.scale)})`
    // 按钮上"现在是哪一档"要给出来：和聊天里那几颗小按钮同一个约定
    const fitted = Math.abs(state.scale - fitScale(size, viewport())) < 0.005
    fitBtn.classList.toggle('active', fitted)
    actualBtn.classList.toggle('active', Math.abs(state.scale - 1) < 0.005)
    fitBtn.setAttribute('aria-pressed', String(fitted))
    actualBtn.setAttribute('aria-pressed', String(Math.abs(state.scale - 1) < 0.005))
  }
  const reset = (scale: number): void => {
    state = centered({ scale }, size, viewport())
    apply()
  }

  // ── 滚轮缩放（锚在光标）与拖动平移 ──
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    const rect = view.getBoundingClientRect()
    const pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top }
    const next = state.scale * Math.exp(-event.deltaY * 0.0015)
    state = zoomAt(state, next, pointer)
    apply()
  }
  let dragging: { id: number; x: number; y: number } | null = null
  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    dragging = { id: event.pointerId, x: event.clientX - state.x, y: event.clientY - state.y }
    view.setPointerCapture(event.pointerId)
    view.dataset['dragging'] = '1'
  }
  const onPointerMove = (event: PointerEvent): void => {
    if (dragging === null || dragging.id !== event.pointerId) return
    state = { scale: state.scale, x: event.clientX - dragging.x, y: event.clientY - dragging.y }
    apply()
  }
  const onPointerUp = (event: PointerEvent): void => {
    if (dragging === null || dragging.id !== event.pointerId) return
    dragging = null
    view.dataset['dragging'] = ''
    if (view.hasPointerCapture(event.pointerId)) view.releasePointerCapture(event.pointerId)
  }
  const onDoubleClick = (): void => {
    const target = Math.abs(state.scale - 1) < 0.005 ? fitScale(size, viewport()) : 1
    reset(target)
  }
  view.addEventListener('wheel', onWheel, { passive: false })
  view.addEventListener('pointerdown', onPointerDown)
  view.addEventListener('pointermove', onPointerMove)
  view.addEventListener('pointerup', onPointerUp)
  view.addEventListener('pointercancel', onPointerUp)
  view.addEventListener('dblclick', onDoubleClick)
  fitBtn.addEventListener('click', () => {
    reset(fitScale(size, viewport()))
  })
  actualBtn.addEventListener('click', () => {
    reset(1)
  })

  // ── 关闭：Esc 必须在**捕获阶段**截住（聊天页自己也吃 Esc） ──
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
  const onResize = (): void => {
    // 视口变了：保持当前比例，重新居中（否则图会飘到角上）
    reset(state.scale)
  }
  document.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', onResize)
  backdrop.addEventListener('click', () => {
    close()
  })
  closeBtn.addEventListener('click', () => {
    close()
  })

  document.body.append(backdrop, modal)
  // 先挂进文档才量得出视口尺寸；初值 = 原尺寸（理由见文件头 ①）
  reset(1)
  modal.focus()

  function close(): void {
    document.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('resize', onResize)
    view.removeEventListener('wheel', onWheel)
    view.removeEventListener('pointerdown', onPointerDown)
    view.removeEventListener('pointermove', onPointerMove)
    view.removeEventListener('pointerup', onPointerUp)
    view.removeEventListener('pointercancel', onPointerUp)
    view.removeEventListener('dblclick', onDoubleClick)
    backdrop.remove()
    modal.remove()
    if (active === close) active = null
    if (restoreFocus !== null && restoreFocus.isConnected) restoreFocus.focus()
  }
  return close
}
