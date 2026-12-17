import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const srcDir = join(__dirname, '..', '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory())
      return ['generated', '__tests__', 'node_modules'].includes(entry.name) ? [] : sourceFiles(path)
    return /\.(?:ts|vue)$/.test(entry.name) ? [path] : []
  })
}

// Keys built inline drift apart (two names for one entity) and can't be
// invalidated by prefix, so every key comes from api/queryKeys.ts.
describe('query keys', () => {
  it('are never written as inline arrays', () => {
    const inline = /queryKey:\s*(?:computed\(\(\)\s*=>\s*)?\[/
    const offenders = sourceFiles(srcDir)
      .filter(file => !file.endsWith(join('api', 'queryKeys.ts')))
      .filter(file => inline.test(readFileSync(file, 'utf8')))
      .map(file => relative(srcDir, file))
    expect(offenders).toEqual([])
  })
})
