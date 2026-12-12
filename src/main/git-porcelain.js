export function parseGitPorcelainZ(output) {
  const records = String(output ?? '').split('\0')
  const files = []
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (!record || record.length < 3) continue
    const rawStatus = record.slice(0, 2)
    const path = record.slice(3)
    if (!path) continue
    const file = {
      status: rawStatus.trim() || '??',
      rawStatus,
      path
    }
    // With -z, destination precedes source. Only an index rename needs
    // both paths reset. A copy must leave its source staged as-is.
    if (/[RC]/.test(rawStatus)) {
      const source = records[++index]
      if (rawStatus[0] === 'R' && source) file.renameFrom = source
    }
    files.push(file)
  }
  return files
}
