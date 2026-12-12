import { execFile } from 'node:child_process'
import { normalize } from 'node:path'
import { promisify } from 'node:util'
import { parseGitPorcelainZ } from './git-porcelain'

const run = promisify(execFile)

export async function readChanges(options) {
  // Porcelain paths are always relative to the checkout root, even when the
  // terminal is several directories deep. Preserve spaces in the root name.
  const { stdout } = await run('git', ['rev-parse', '--show-toplevel'], options)
  const dir = normalize(stdout.replace(/\r?\n$/, ''))
  // A symbolic branch exists even before the first commit.
  const branch = await run('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], options)
    .then(r => r.stdout.trim(), err => {
      if (err.code === 1) return 'HEAD'
      throw err
    })
  const status = await run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    ...options, cwd: dir, maxBuffer: 4 * 1024 * 1024
  })
  return { repo: true, dir, branch, files: parseGitPorcelainZ(status.stdout) }
}

export function updateIndex(options, file, stage) {
  // -- ends option parsing but still allows Git to expand wildcards.
  // Path-only reset also works before HEAD exists and leaves disk contents alone.
  return run('git', ['--literal-pathspecs', stage ? 'add' : 'reset', '--', file], options)
}
