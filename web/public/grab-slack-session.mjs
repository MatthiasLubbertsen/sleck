#!/usr/bin/env node
// Opens a real browser so you can sign in to Slack normally, then reads the two things Slack's own web
// client uses to talk to the server: its slack.com cookies and the workspace's xoxc token. Prints one blob to
// paste into Sleck's "Use a browser session" box. Nothing is sent anywhere by this script.
//
//   curl -fsSL https://YOUR-SLECK-HOST/grab-slack-session.mjs -o grab.mjs && node grab.mjs     (anywhere, needs Node 22+)
//   node grab.mjs --team T0123ABCD    pick a workspace if you are in several
//   --executable <path>  use this browser binary (or env SLECK_BROWSER_PATH)
//   --no-clipboard   --headless (tests only)   --start-url / --cookie-url (tests only)

import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

// Standalone: works from anywhere (no repo needed). If Playwright isn't resolvable here, a small
// copy of playwright-core is installed once into ~/.cache/sleck-grab (no browser download: it drives
// your installed Chrome; only if there is none does it fetch Chromium).
function loadPlaywright() {
  for (const base of [process.cwd() + '/', import.meta.url]) {
    for (const name of ['playwright', 'playwright-core']) {
      try {
        return { pw: createRequire(base)(name), dir: null }
      } catch { /* try the next */ }
    }
  }
  const dir = join(homedir(), '.cache', 'sleck-grab')
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, 'node_modules', 'playwright-core'))) {
    console.log('First run: installing playwright-core (one time, ~10 MB)...')
    // On Windows npm is npm.cmd; since Node 20.12 .cmd files can only be spawned through a shell.
    // The arguments are constants, so the shell is safe here.
    const win = process.platform === 'win32'
    // The folder goes in as cwd, never as an argument: a shell splits "C:\\Users\\First Last" at the space.
    // The package.json stops npm from walking up and installing into a parent project.
    writeFileSync(join(dir, 'package.json'), '{"private":true}\n')
    const r = spawnSync(win ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', 'playwright-core@1'], { cwd: dir, stdio: 'inherit', shell: win })
    if (r.status !== 0) {
      console.error(`Could not install playwright-core (${r.error?.message ?? `npm exited with code ${r.status}`}).`)
      console.error(`Is Node 22+/npm installed and online? Workaround: in an empty folder run  npm init -y && npm i playwright-core  then  node grab.mjs  from that folder. Or use the manual DevTools route from the README.`)
      process.exit(1)
    }
  }
  return { pw: createRequire(dir + '/')('playwright-core'), dir }
}
const { pw, dir: depsDir } = loadPlaywright()
const { chromium } = pw

const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i > -1 ? process.argv[i + 1] : undefined
}
const flag = (name) => process.argv.includes(name)
const START = arg('--start-url') ?? 'https://app.slack.com/client'
const COOKIE_URL = arg('--cookie-url') ?? 'https://slack.com'
const WANT_TEAM = arg('--team')
const TIMEOUT_MS = 10 * 60_000

const profile = mkdtempSync(join(tmpdir(), 'sleck-grab-'))
const cleanup = () => rmSync(profile, { recursive: true, force: true })
process.on('exit', cleanup)
process.on('SIGINT', () => process.exit(130))

const launch = async () => {
  const opts = { headless: flag('--headless'), viewport: { width: 1200, height: 860 }, executablePath: arg('--executable') ?? process.env.SLECK_BROWSER_PATH }
  if (opts.executablePath) return chromium.launchPersistentContext(profile, opts)
  const want = arg('--browser')
  if (want && want !== 'chromium') return chromium.launchPersistentContext(profile, { ...opts, channel: want })
  for (const channel of ['chrome', 'msedge']) {
    try {
      // prefer a browser you already have: no download, and it looks like your normal login
      return await chromium.launchPersistentContext(profile, { ...opts, channel })
    } catch { /* not installed */ }
  }
  try {
    return await chromium.launchPersistentContext(profile, opts)
  } catch {
    console.log('No Chrome/Edge found: downloading Chromium once...')
    const cli = join(depsDir ?? process.cwd(), 'node_modules', 'playwright-core', 'cli.js')
    spawnSync(process.execPath, [cli, 'install', 'chromium'], { stdio: 'inherit' })
    return chromium.launchPersistentContext(profile, opts)
  }
}

console.log('Opening a browser. Sign in to your Slack workspace there; this window will finish by itself.')
const ctx = await launch()
const page = ctx.pages()[0] ?? (await ctx.newPage())
await page.goto(START).catch(() => undefined)

const started = Date.now()
let found
while (Date.now() - started < TIMEOUT_MS) {
  await new Promise((r) => setTimeout(r, 1000))
  if (page.isClosed()) {
    console.error('The browser was closed before sign-in finished.')
    process.exit(1)
  }
  const cookies = await ctx.cookies(COOKIE_URL).catch(() => [])
  const d = cookies.find((c) => c.name === 'd')?.value
  if (!d) continue
  const cfg = await page.evaluate(() => localStorage.getItem('localConfig_v2')).catch(() => null)
  if (!cfg) continue
  let teams
  try {
    teams = JSON.parse(cfg).teams ?? {}
  } catch {
    continue
  }
  const fromUrl = page.url().match(/\/client\/([A-Z0-9]+)/)?.[1]
  const id = WANT_TEAM ?? (fromUrl && teams[fromUrl] ? fromUrl : Object.keys(teams).length === 1 ? Object.keys(teams)[0] : undefined)
  const t = id ? teams[id] : undefined
  if (!t?.token?.startsWith('xoxc-')) {
    if (Object.keys(teams).length > 1 && !id) console.log(`You are in several workspaces (${Object.keys(teams).join(', ')}). Open the one you want in the browser, or pass --team <id>.`)
    continue
  }
  const host = t.url ? new URL(t.url).host : t.domain ? `${t.domain}.slack.com` : undefined
  if (!host) continue
  // Enterprise Grid answers 403 when only `d` is sent, so take every cookie the browser would send to this host.
  const all = await ctx.cookies(arg('--cookie-url') ?? `https://${host}`).catch(() => [])
  const jar = new Map([...cookies, ...all].map((c) => [c.name, c.value]))
  found = { team: id, name: t.name, token: t.token, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), host }
  break
}
await ctx.close()
if (!found) {
  console.error('Timed out waiting for a signed-in Slack session.')
  process.exit(1)
}

const blob = Buffer.from(JSON.stringify({ v: 1, token: found.token, cookie: found.cookie, host: found.host })).toString('base64url')
let copied = false
if (!flag('--no-clipboard')) {
  const tools = process.platform === 'darwin' ? [['pbcopy']] : process.platform === 'win32' ? [['clip']] : [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '--clipboard', '--input']]
  for (const [cmd, ...args] of tools) {
    try {
      if (spawnSync(cmd, args, { input: blob }).status === 0) {
        copied = true
        break
      }
    } catch { /* try the next one */ }
  }
}
console.log(`\nSigned in to "${found.name ?? found.team}" (${found.host}).\n`)
console.log('Paste this into Sleck → "Use a browser session":\n')
console.log(blob)
console.log(`\n${copied ? '(Also copied to your clipboard.)\n' : ''}Treat it like a password: it is your live Slack login. The temporary browser profile has been deleted.`)
