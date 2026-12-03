import { realpathSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'path'

// Paths the in-app editors must never write, even when the renderer asks:
// credential stores, shell startup files and anything the OS runs at login.
// Reading them stays allowed (the Files pane can show them); writing is where
// a renderer bug or injected content could plant persistence.
const SENSITIVE_DIRS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config/gh', '.claude', '.codex',
  // Run at login / put first on PATH.
  '.config/autostart', '.config/systemd/user', '.local/bin',
  'Library/LaunchAgents',
  'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup'
]
const STARTUP_FILES = new Set([
  '.bashrc', '.bash_profile', '.bash_login', '.profile', '.zshrc', '.zshenv', '.zprofile', '.zlogin',
  '.config/fish/config.fish', '.gitconfig', '.npmrc', '.netrc', '.pypirc', '.xprofile', '.xsessionrc'
])

// `extraDirs`: absolute directories that are also off limits (Sush's own
// userData, which holds users.json and the license).
export function sensitiveWritePath(target, home = homedir(), platform = process.platform, extraDirs = []) {
  const fold = value => (platform === 'win32' ? value.toLowerCase() : value)
  const full = fold(resolve(target))
  for (const dir of extraDirs) {
    if (!dir) continue
    const rel = relative(fold(resolve(dir)), full)
    if (!rel || (!isOutside(rel) && !isAbsolute(rel))) return true
  }
  const rel = relative(fold(resolve(home)), full)
  if (!rel || isOutside(rel) || isAbsolute(rel)) return false
  const posix = rel.split(sep).join('/')
  if ([...STARTUP_FILES].some(f => fold(f) === posix)) return true
  if (posix.split('/')[0] === fold('Documents') && basename(posix).startsWith(fold('Microsoft.PowerShell_profile'))) return true
  return SENSITIVE_DIRS.some(raw => {
    const dir = fold(raw)
    return posix === dir || posix.startsWith(`${dir}/`)
  })
}

function isOutside(rel) {
  return rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../')
}

// The path a write would really land on: symlinks resolved for the file, or
// for its nearest existing parent when the file doesn't exist yet. Checking
// only the requested path let `project/link -> ~/.ssh/authorized_keys` through.
export function realWritePath(target, realpath = realpathSync.native || realpathSync) {
  let current = resolve(target)
  const tail = []
  for (;;) {
    try {
      return join(realpath(current), ...tail)
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(target)
      tail.unshift(basename(current))
      current = parent
    }
  }
}
