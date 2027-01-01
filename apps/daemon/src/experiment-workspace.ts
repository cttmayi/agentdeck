import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

async function writeIfMissing(path: string, content: string): Promise<void> {
  try {
    await writeFile(path, content, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

export async function initializeExperimentWorkspace(workDir: string, title: string): Promise<void> {
  const directory = join(workDir, 'experiment')
  await mkdir(directory, { recursive: true })
  const heading = title.replaceAll('\n', ' ').replaceAll('\r', ' ').replaceAll('\t', ' ').trim()
  await Promise.all([
    writeIfMissing(
      join(directory, 'brief.md'),
      `# ${heading}\n\n## 目标\n\n待补充。\n\n## 验收\n\n待补充。\n`,
    ),
    writeIfMissing(
      join(directory, 'rules.md'),
      '# 项目约定\n\n记录必须遵守的约束、环境和验证命令。\n',
    ),
  ])
}
