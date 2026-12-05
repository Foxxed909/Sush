// CLI argument parsing is pure; importing it must not load the CLI entry point.
export function parseArgs(argv) {
  const out = { cmd: argv[0] || null, rest: [], model: null, effort: null, permission: null, resume: false, help: false, version: false, crew: null, from: null, all: false, once: false, dryRun: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--model' || a === '-m') { out.model = argv[++i] || null; continue }
    if (a === '--resume' || a === '-c') { out.resume = true; continue }
    if ((a === '--effort' || a === '-e') && argv[0] !== 'crew') { out.effort = argv[++i] || null; continue }
    if (a === '--permission' || a === '--mode') { out.permission = argv[++i] || null; continue }
    if (a === '--crew') { out.crew = argv[++i] || null; continue }
    if (a === '--from') { out.from = argv[++i] || null; continue }
    if (a === '--all') { out.all = true; continue }
    if (a === '--once') { out.once = true; continue }
    if (a === '--dry-run') { out.dryRun = true; continue }
    if (a === '--help' || a === '-h') { out.help = true; continue }
    if (a === '--version' || a === '-v') { out.version = true; continue }
    if (i > 0) out.rest.push(a)
  }
  if (out.cmd && out.cmd.startsWith('-')) out.cmd = null
  return out
}
