import { execFileSync } from 'node:child_process'

// Build a cmd.exe command line. Every argument is quoted for the program's own
// argv parser, then every cmd metacharacter is caret-escaped, so a prompt with
// spaces, quotes, & or %VAR% arrives as typed. A .cmd/.bat shim passes its
// arguments through cmd a second time, so they are escaped twice.
const META = /([()\][%!^"`<>&|;, *?])/g

export function winQuoteArg(arg, shim = false) {
  // cmd ends the command at a newline, quoted or not.
  let s = String(arg).replace(/[\r\n]+/g, ' ')
  s = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')
  s = `"${s}"`.replace(META, '^$1')
  return shim ? s.replace(META, '^$1') : s
}

export function winCommandLine([bin, ...args], shim = false) {
  return [bin, ...args.map(a => winQuoteArg(a, shim))].join(' ')
}

// Does cmd resolve this name to a batch shim? npm installs CLIs that way.
export function resolveWinShim(bin, env = process.env) {
  try {
    const hits = execFileSync('where', [bin], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)
    const hit = hits.find(p => /\.(com|exe|bat|cmd)$/i.test(p.trim()))
    return hit ? /\.(bat|cmd)$/i.test(hit.trim()) : false
  } catch { return false }
}
