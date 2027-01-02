const SECRET_SET = /^secrets\s+set(?:\s|$)/i
const JWT_DECODE = /^jwt(?:\s|$)/i

export function isSensitiveCommand(raw) {
  const command = String(raw || '').trim()
  return SECRET_SET.test(command) || JWT_DECODE.test(command)
}
