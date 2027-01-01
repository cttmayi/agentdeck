import { join } from 'node:path'
import { bundledMaterialRoot } from './material-seed.ts'

export function experimentPlatformReadRoot(): string {
  return join(bundledMaterialRoot(), 'experiment')
}
