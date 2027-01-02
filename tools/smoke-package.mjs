// Opens a packaged Linux build and runs one command in a real terminal. A
// package can build cleanly and still crash on launch, for example when
// node-pty was compiled against a newer system library than the user has. So
// run this on an older system than the one that built the package.
//
//   xvfb-run -a node tools/smoke-package.mjs <path to the app's executable>
import { spawnSync } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

import { _electron } from 'playwright-core'

if (!process.argv[2]) {
  console.error('usage: node tools/smoke-package.mjs <path to the app executable>')
  process.exit(1)
}

const home = mkdtempSync(join(tmpdir(), 'sush-smoke-'))
const executablePath = resolve(process.argv[2])
const args = ['--no-sandbox', '--disable-gpu']
// A throwaway profile: the app must not read or write the real one.
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), SHELL: '/bin/bash' }
let app
let failure
try {
  app = await _electron.launch({ executablePath, args, env, timeout: 20_000 })
  const page = await app.firstWindow({ timeout: 20_000 })
  await page.waitForLoadState('load')

  const output = await page.evaluate(async () => {
    const sush = window.sush
    await sush.usersCreate({ name: 'Smoke', color: '#ff6b9d' })
    const { users } = await sush.usersList()
    await sush.usersActivate({ id: users[0].id })
    let text = ''
    // The shell has to work out 42, so its echo of the typed line can't pass.
    const answered = new Promise(done => {
      sush.onPtyData(({ tabId, data }) => {
        if (tabId !== 'smoke') return
        text += data
        if (text.includes('sush-42')) done()
      })
    })
    await sush.startPty({ tabId: 'smoke', cols: 80, rows: 24, shellId: 'bash', persistScrollback: false })
    sush.ptyInput({ tabId: 'smoke', data: 'echo sush-$((6 * 7))\r' })
    await Promise.race([answered, new Promise(done => setTimeout(done, 15_000))])
    return text
  })
  if (!output.includes('sush-42')) throw new Error(`The terminal never answered. It printed:\n${output}`)
  const [name, version] = await app.evaluate(({ app }) => [app.getName(), app.getVersion()])
  console.log(`${name} ${version} opened and its terminal ran a command.`)
} catch (error) {
  failure = error
}

if (failure) {
  // A crashed main process can hang on its error dialog, so don't wait for it.
  app?.process().kill('SIGKILL')
  console.error(`The packaged app failed: ${failure.message}`)
  // Playwright reports only a timeout. Open the app alone to show its own error.
  const { stdout, stderr } = spawnSync(executablePath, args, { env, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' })
  if (stdout || stderr) console.error(`What the app printed:\n${`${stdout}${stderr}`.slice(0, 4000)}`)
  process.exitCode = 1
} else {
  await app.close()
}
rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
