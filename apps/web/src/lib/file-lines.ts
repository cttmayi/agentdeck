export const FILE_LINE_PAGE_DEFAULT = 200
export const FILE_LINE_PAGE_MAX = 500

export interface FileTextLine {
  number: number
  text: string
  truncated: boolean
  byteLength: number
}

export interface FileLinesPage {
  version: string
  totalLines: number
  startLine: number
  endLine: number
  lines: FileTextLine[]
}

export interface FileLineWindow {
  start: number
  end: number
}

export function fileLineWindow(input: {
  scrollTop: number
  viewportHeight: number
  rowHeight: number
  totalLines: number
  pageSize: number
  overscan: number
}): FileLineWindow {
  const total = Math.max(0, Math.trunc(input.totalLines))
  if (total === 0) return { start: 1, end: 0 }
  const rowHeight = Math.max(1, input.rowHeight)
  const pageSize = Math.max(1, input.pageSize)
  const overscan = Math.max(0, input.overscan)
  const scrollTop = Math.max(0, input.scrollTop)
  const viewportHeight = Math.max(rowHeight, input.viewportHeight)
  const firstVisible = Math.min(total, Math.floor(scrollTop / rowHeight) + 1)
  const lastVisible = Math.min(
    total,
    Math.max(firstVisible, Math.ceil((scrollTop + viewportHeight) / rowHeight)),
  )
  const firstWithOverscan = Math.max(1, firstVisible - overscan)
  const lastWithOverscan = Math.min(total, lastVisible + overscan)
  const start = Math.floor((firstWithOverscan - 1) / pageSize) * pageSize + 1
  const end = Math.min(
    total,
    Math.ceil(lastWithOverscan / pageSize) * pageSize,
  )
  return { start, end }
}

export function pageStartsForWindow(start: number, end: number, pageSize: number): number[] {
  if (end < start || start < 1) return []
  const size = Math.max(1, pageSize)
  const first = Math.floor((start - 1) / size) * size + 1
  const last = Math.floor((end - 1) / size) * size + 1
  const pages: number[] = []
  for (let page = first; page <= last; page += size) pages.push(page)
  return pages
}
