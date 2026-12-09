// systeminformation, loaded on first use: it costs 13-25 ms at startup and
// only the battery, stats, ports and system commands need it.
let siModule = null
export const loadSi = async () => (siModule ??= (await import('systeminformation')).default)
