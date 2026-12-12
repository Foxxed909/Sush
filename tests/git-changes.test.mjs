import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readChanges, updateIndex } from '../src/main/git-changes.js'
import { diffArgs } from '../src/main/git-diff.js'

function checkout(onTestFinished) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'sush changes ')))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-q', '-b', 'feature/test')
  return { cwd, git }
}

it('uses the checkout root from a nested session before the first commit', async ({ onTestFinished }) => {
  const { cwd, git } = checkout(onTestFinished)
  const child = join(cwd, 'child')
  mkdirSync(child)
  writeFileSync(join(cwd, 'file'), 'root')
  writeFileSync(join(child, 'file'), 'nested')
  const status = await readChanges({ cwd: child })
  expect(status.dir).toBe(cwd)
  expect(status.branch).toBe('feature/test')
  expect(status.files.map(f => f.path)).toEqual(['child/file', 'file'])
  await updateIndex({ cwd: status.dir }, 'file', true)
  expect(git('show', ':file')).toBe('root')
  await updateIndex({ cwd }, 'file', false)
  expect(git('ls-files')).toBe('')
  expect(readFileSync(join(cwd, 'file'), 'utf8')).toBe('root')
  await updateIndex({ cwd }, '.', true)
  expect(git('ls-files')).toBe('child/file\nfile\n')
})

it('isolates literal filenames for diff, stage and unstage on detached HEAD', async ({ onTestFinished }) => {
  const { cwd, git } = checkout(onTestFinished)
  const path = 'a[1]'
  for (const name of [path, 'a1']) writeFileSync(join(cwd, name), 'base\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'base')
  git('checkout', '-q', '--detach')
  expect((await readChanges({ cwd })).branch).toBe('HEAD')
  writeFileSync(join(cwd, path), 'selected\n')
  writeFileSync(join(cwd, 'a1'), 'other\n')
  expect(git(...diffArgs({ path }))).not.toContain('+other')
  await updateIndex({ cwd }, path, true)
  expect(git('diff', '--cached', '--name-only')).toBe(path + '\n')
  git('add', '.')
  const diff = git(...diffArgs({ path, staged: true }))
  expect(diff).toContain('+selected')
  expect(diff).not.toContain('+other')
  await updateIndex({ cwd }, path, false)
  expect(git('diff', '--cached', '--name-only')).toBe('a1\n')
})

it('unstages both sides of a rename without disturbing other staged edits or the working tree', async ({ onTestFinished }) => {
  const { cwd, git } = checkout(onTestFinished)
  const source = 'old[1].txt'
  const target = 'new name.txt'
  writeFileSync(join(cwd, source), 'original\n')
  writeFileSync(join(cwd, 'old1.txt'), 'neighbor\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'base')
  git('mv', source, target)
  writeFileSync(join(cwd, target), 'edited after rename\n')
  writeFileSync(join(cwd, 'old1.txt'), 'keep staged\n')
  git('add', 'old1.txt')
  const rename = (await readChanges({ cwd })).files.find(f => f.path === target)
  expect(rename.rawStatus).toBe('RM')
  await updateIndex({ cwd }, rename.path, false)
  expect(git('diff', '--cached', '--name-only')).toBe('old1.txt\n')
  expect(git('show', ':' + source)).toBe('original\n')
  expect(readFileSync(join(cwd, target), 'utf8')).toBe('edited after rename\n')
})

it.skipIf(process.platform === 'win32')('distinguishes a literal backslash from a directory separator in Git diffs', ({ onTestFinished }) => {
  const { cwd, git } = checkout(onTestFinished)
  const path = 'a\\b'
  mkdirSync(join(cwd, 'a'))
  writeFileSync(join(cwd, path), 'selected\n')
  writeFileSync(join(cwd, 'a/b'), 'other\n')
  git('add', '.')
  expect(git(...diffArgs({ path, staged: true }))).toContain('+selected')
  writeFileSync(join(cwd, path), 'edited selected\n')
  writeFileSync(join(cwd, 'a/b'), 'edited other\n')
  expect(git(...diffArgs({ path }))).toContain('+edited selected')
  expect(diffArgs({ path, untracked: true }).at(-1)).toBe(path)
})

it('leaves a recreated source staged if the rename was replaced after the panel loaded', async ({ onTestFinished }) => {
  const { cwd, git } = checkout(onTestFinished)
  writeFileSync(join(cwd, 'before'), 'original\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'base')
  git('mv', 'before', 'after')
  const [row] = (await readChanges({ cwd })).files
  expect(row.renameFrom).toBe('before')
  writeFileSync(join(cwd, 'before'), 'replacement\n')
  git('add', 'before')
  await updateIndex({ cwd }, row.path, false)
  expect(git('diff', '--cached', '--name-only')).toBe('before\n')
  expect(git('show', ':before')).toBe('replacement\n')
})

it('reports a folder outside any checkout as not a repository, without an error', async ({ onTestFinished }) => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'sush no repo ')))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  // GIT_CEILING_DIRECTORIES stops discovery at the temp folder's parent.
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: join(cwd, '..'), LANG: 'de_DE.UTF-8' }
  expect(await readChanges({ cwd, env })).toEqual({ repo: false, dir: cwd, files: [] })
})
