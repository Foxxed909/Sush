import { execFile } from 'node:child_process'
import { normalize } from 'node:path'
import { promisify } from 'node:util'
import { parseGitPorcelainZ } from './git-porcelain'

const run = promisify(execFile)

async function statusFiles(options, untracked) {
  const { stdout } = await run('git', ['status', '--porcelain=v1', '-z', `--untracked-files=${untracked}`], {
    ...options, maxBuffer: 4 * 1024 * 1024
  })
  return parseGitPorcelainZ(stdout)
}

export async function readChanges(options) {
  // Porcelain paths are always relative to the checkout root, even when the
  // terminal is several directories deep. Preserve spaces in the root name.
  // A folder outside any checkout is an ordinary state, not an error. Read
  // Git's message in the C locale so the check holds for translated Git.
  const top = await run('git', ['rev-parse', '--show-toplevel'], {
    ...options, env: { ...(options.env || process.env), LC_ALL: 'C' }
  }).catch(err => {
    if (/not a git repository/i.test(String(err.stderr || err.message))) return null
    throw err
  })
  if (!top) return { repo: false, dir: options.cwd, files: [] }
  const { stdout } = top
  const dir = normalize(stdout.replace(/\r?\n$/, ''))
  // A symbolic branch exists even before the first commit.
  const branch = await run('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], options)
    .then(r => r.stdout.trim(), err => {
      if (err.code === 1) return 'HEAD'
      throw err
    })
  const files = await statusFiles({ ...options, cwd: dir }, 'all')
  return { repo: true, dir, branch, files }
}

export async function updateIndex(options, file, stage) {
  const paths = [file]
  if (!stage) {
    // Read the current index instead of trusting a stale panel row. Limiting
    // status to the destination would hide the other half of the rename.
    const files = await statusFiles(options, 'no')
    const source = files.find(entry => entry.path === file)?.renameFrom
    if (source) paths.push(source)
  }
  // -- ends option parsing; --literal-pathspecs stops Git expanding wildcards,
  // so a[1] names only that file.
  // Path-only reset also works before HEAD exists and leaves disk contents alone.
  return run('git', ['--literal-pathspecs', stage ? 'add' : 'reset', '--', ...paths], options)
}
