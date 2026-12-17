/**
 * 大文本的只读按行读取契约。
 *
 * `version` 是一次文件快照的不透明标识；翻页时版本变了，调用方必须丢弃已载入的行，
 * 不能把两个版本的窗口拼在一起。
 */
export const FILE_LINE_PAGE_DEFAULT = 200
export const FILE_LINE_PAGE_MAX = 500
export const FILE_LINE_MAX_TEXT_BYTES = 8 * 1024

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
