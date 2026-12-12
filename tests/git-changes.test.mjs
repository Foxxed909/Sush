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
