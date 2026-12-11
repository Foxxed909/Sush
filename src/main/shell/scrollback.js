import { join } from 'path'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { ScrollbackCore } from './scrollback-core'

export class ScrollbackStore extends ScrollbackCore {
  constructor(userDataDir) {
    const file = join(userDataDir, 'sush-scrollback.json')
    super(json => writeFileSync(file, json, 'utf8'))
    this.file = file
    try {
      if (!existsSync(userDataDir)) mkdirSync(userDataDir, { recursive: true })
      if (existsSync(file)) this.load(JSON.parse(readFileSync(file, 'utf8')))
    } catch {}
  }
}
