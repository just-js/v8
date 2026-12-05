#!/usr/bin/env node
// Download Chrome's release schedule and release history from chromiumdash,
// with the V8 commit and version each Chrome release ships, and what this
// repo has released for each V8 version. Writes SCHEDULE.json (the data,
// merged with the previous file so history chromiumdash drops is kept) and
// SCHEDULE.md (the same as tables), both checked in. Node 20+, no
// dependencies. Run from the repo root.
//
// usage: node tools/chrome-schedule.js [--from <milestone>] [--ahead <n>] [--check]
//   --from   first milestone to cover (default 120, i.e. V8 12.0)
//   --ahead  milestones after the newest Stable to include (default 6)
//   --check  write nothing; exit 1 if either file would change
//
// V8 x.y ships in Chrome milestone xy (15.8 = Chrome 158). Since Chrome 153
// (2026-09-08) a milestone reaches Stable every two weeks.
//
// Sources (public, no auth):
//   https://chromiumdash.appspot.com/fetch_milestone_schedule
//   https://chromiumdash.appspot.com/fetch_releases (platform Linux)
//   https://chromium.googlesource.com/v8/v8/+/<sha>?format=JSON (V8 version
//     from the "Version x.y.z.w" commit message; resolved once, then kept)
// and `git ls-remote --tags origin` + each tag's build.yml for our releases.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const JSON_FILE = 'SCHEDULE.json'
const MD_FILE = 'SCHEDULE.md'
const YML = '.github/workflows/build.yml'
const DASH = 'https://chromiumdash.appspot.com'
const GITILES = 'https://chromium.googlesource.com/v8/v8/+/'
const CHANNELS = ['Stable', 'Beta']

function fail (msg) {
  console.error(msg)
  process.exit(1)
}

function arg (name, def) {
  const i = process.argv.indexOf(name)
  if (i < 0) return def
  const v = Number(process.argv[i + 1])
  if (!Number.isInteger(v) || v < 0) fail(`${name} needs a number`)
  return v
}

const from = arg('--from', 120)
const ahead = arg('--ahead', 6)
const check = process.argv.includes('--check')

function git (...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// soft: return null instead of exiting (gitiles rate-limits with 429)
async function get (url, { gitiles = false, soft = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await res.text()
      return JSON.parse(gitiles ? text.replace(/^\)\]\}'\n/, '') : text)
    } catch (err) {
      if (attempt === 4) {
        if (soft) return null
        fail(`GET ${url}: ${err.message}`)
      }
      await sleep(3000 * attempt)
    }
  }
}

const day = s => s ? s.slice(0, 10) : null
const v8Of = m => `${Math.floor(m / 10)}.${m % 10}`
const short = sha => sha ? sha.slice(0, 12) : ''

// ---- previous data (kept: chromiumdash only returns a window) ----
const prev = existsSync(JSON_FILE) ? JSON.parse(readFileSync(JSON_FILE, 'utf8')) : { milestones: [] }
const byMilestone = new Map(prev.milestones.map(m => [m.milestone, m]))
const v8Versions = new Map()
for (const m of prev.milestones) {
  for (const r of m.releases || []) if (r.v8_version) v8Versions.set(r.v8_commit, r.v8_version)
}

// ---- releases ----
const releases = []
for (const channel of CHANNELS) {
  const list = await get(`${DASH}/fetch_releases?platform=Linux&channel=${channel}&num=1000`)
  for (const r of list) {
    if (r.milestone < from || !r.hashes?.v8) continue
    releases.push({
      milestone: r.milestone,
      channel,
      chrome: r.version,
      date: new Date(r.time).toISOString().slice(0, 10),
      v8_commit: r.hashes.v8
    })
  }
}
const newestStable = Math.max(from, ...releases.filter(r => r.channel === 'Stable').map(r => r.milestone))
const last = newestStable + ahead

// ---- schedule ----
// chromiumdash gives the window by offset from the current milestone; ask
// for a wide one and keep what's in range.
const sched = (await get(`${DASH}/fetch_milestone_schedule?offset=-60&n=${60 + ahead + 6}`)).mstones
const SKIP = /ios|chromeos|ldaps|owners|mstone/
for (const s of sched) {
  if (s.mstone < from || s.mstone > last) continue
  const dates = {}
  for (const [k, v] of Object.entries(s)) {
    if (!SKIP.test(k) && typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v)) dates[k] = day(v)
  }
  const m = byMilestone.get(s.mstone) || { milestone: s.mstone, v8: v8Of(s.mstone), releases: [] }
  m.schedule = Object.fromEntries(Object.entries(dates).sort(([a], [b]) => a.localeCompare(b)))
  byMilestone.set(s.mstone, m)
}

// merge releases (keyed by channel + Chrome version)
for (const r of releases) {
  if (!byMilestone.has(r.milestone)) {
    byMilestone.set(r.milestone, { milestone: r.milestone, v8: v8Of(r.milestone), schedule: {}, releases: [] })
  }
  const m = byMilestone.get(r.milestone)
  const { milestone, ...rel } = r
  const i = m.releases.findIndex(x => x.channel === rel.channel && x.chrome === rel.chrome)
  const v8Version = i >= 0 ? m.releases[i].v8_version : undefined
  if (i >= 0) m.releases[i] = { ...rel, v8_version: v8Version }
  else m.releases.push(rel)
}

// ---- V8 versions, for the commits the tables show (each milestone's
// latest Stable and Beta) not resolved before; one request at a time,
// since gitiles rate-limits. A failed lookup stays null for the next run.
const latestOf = (m, channel) => m.releases.filter(r => r.channel === channel)
  .sort((a, b) => a.date.localeCompare(b.date)).pop()?.v8_commit
const todo = [...new Set([...byMilestone.values()].flatMap(m => CHANNELS.map(c => latestOf(m, c))))]
  .filter(sha => sha && !v8Versions.has(sha))
let resolved = 0
for (const sha of todo) {
  const c = await get(`${GITILES}${sha}?format=JSON`, { gitiles: true, soft: true })
  if (!c) continue
  v8Versions.set(sha, (c.message.match(/^Version (\d+\.\d+\.\d+\.\d+)/) || [])[1] || null)
  resolved++
  await sleep(250)
}
if (todo.length) console.error(`resolved ${resolved}/${todo.length} V8 commit(s) on gitiles`)

// ---- our side: release tags and main ----
git('fetch', '-q', 'origin')
function pinned (rev) {
  try {
    const yml = git('show', `${rev}:${YML}`)
    return {
      version: (yml.match(/^ *V8_VERSION: *"([^"]*)"/m) || [])[1] || null,
      v8_commit: (yml.match(/^ *V8_COMMIT: *"([0-9a-f]{40})"/m) || [])[1] || null
    }
  } catch {
    return { version: null, v8_commit: null }
  }
}
const tags = new Map()
for (const line of git('ls-remote', '--tags', 'origin').split('\n')) {
  const [sha, ref] = line.split('\t')
  const m = ref?.match(/^refs\/tags\/(\d+\.\d+)(\^\{\})?$/)
  if (m && (!tags.has(m[1]) || m[2])) tags.set(m[1], sha)
}
const mainSha = git('rev-parse', 'origin/main')
const main = { commit: mainSha, ...pinned(mainSha) }

// ---- assemble ----
const milestones = [...byMilestone.values()]
  .filter(m => m.milestone >= from && m.milestone <= Math.max(last, ...prev.milestones.map(p => p.milestone)))
  .sort((a, b) => a.milestone - b.milestone)
  .map(m => {
    const rels = m.releases
      .map(r => ({ channel: r.channel, chrome: r.chrome, date: r.date, v8_commit: r.v8_commit, v8_version: v8Versions.get(r.v8_commit) ?? null }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.chrome.localeCompare(b.chrome, undefined, { numeric: true }))
    const tag = tags.get(m.v8)
    const ours = tag ? { tag: m.v8, commit: tag, v8_commit: pinned(tag).v8_commit } : null
    return { milestone: m.milestone, v8: m.v8, schedule: m.schedule || {}, releases: rels, release: ours }
  })

const data = {
  description: 'Chrome/V8 release schedule and history, and just-js/v8 releases. Generated by tools/chrome-schedule.js; do not edit.',
  sources: [`${DASH}/fetch_milestone_schedule`, `${DASH}/fetch_releases?platform=Linux`, GITILES],
  updated: prev.updated || null,
  main,
  milestones
}

// `updated` changes only when the data does, so a re-run with nothing new
// leaves both files alone.
const strip = d => JSON.stringify({ ...d, updated: null })
if (strip(data) !== strip(prev)) data.updated = new Date().toISOString().slice(0, 10)

// ---- markdown ----
function latest (m, channel) {
  const r = m.releases.filter(x => x.channel === channel)
  return r[r.length - 1] || null
}
const commitLink = sha => sha ? `[\`${short(sha)}\`](${GITILES}${sha})` : ''
const relLink = v => `[${v}](https://github.com/just-js/v8/releases/tag/${v})`

function status (m) {
  const stable = latest(m, 'Stable')
  const beta = latest(m, 'Beta')
  const target = stable || beta
  const onMain = main.version === m.v8
  if (m.release) {
    if (!m.release.v8_commit) return `${relLink(m.v8)} (branch head)`
    if (target && target.v8_commit !== m.release.v8_commit) return `${relLink(m.v8)}, ⚠ newer ${target.channel}`
    return `${relLink(m.v8)} ✅`
  }
  if (onMain) {
    const fresh = target && target.v8_commit === main.v8_commit
    return `main${fresh ? '' : ', ⚠ re-pin'}`
  }
  return target ? `not built (${target.channel} out)` : ''
}

const D = s => s || ''
const mainLine = main.version
  ? `\`main\` builds **${main.version}** at ${commitLink(main.v8_commit)}${main.v8_commit && v8Versions.get(main.v8_commit) ? ` (${v8Versions.get(main.v8_commit)})` : ''}.`
  : ''

const upcoming = milestones.filter(m => !latest(m, 'Stable')).reverse()
const released = milestones.filter(m => latest(m, 'Stable')).reverse()

const md = [
  '# V8 / Chrome release schedule',
  '',
  `Generated by [\`tools/chrome-schedule.js\`](tools/chrome-schedule.js) from [chromiumdash](https://chromiumdash.appspot.com/schedule)` +
    ` (updated ${data.updated}); data in [\`SCHEDULE.json\`](SCHEDULE.json). Don't edit by hand: run` +
    ' `node tools/chrome-schedule.js`.',
  '',
  'V8 *x.y* ships in Chrome milestone *xy* (15.8 = Chrome 158). Since Chrome 153 (2026-09-08) a milestone reaches' +
    ' Stable every two weeks; after Stable Cut only cherry-picks land on `branch-heads/x.y`, and Stable often pins a' +
    ' later commit than Beta, so re-pin with `tools/bump.js` at Stable before tagging a release.',
  '',
  mainLine,
  '',
  '## Upcoming',
  '',
  '| Chrome | V8 | Branch point | Beta | Stable cut | Stable | Latest Beta | V8 version | V8 commit | here |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...upcoming.map(m => {
    const b = latest(m, 'Beta')
    const s = m.schedule
    return `| ${m.milestone} | ${m.v8} | ${D(s.branch_point)} | ${D(s.earliest_beta)} | ${D(s.stable_cut)} | ${D(s.stable_date)} | ` +
      `${b ? `${b.chrome} (${b.date})` : ''} | ${D(b?.v8_version)} | ${commitLink(b?.v8_commit)} | ${status(m)} |`
  }),
  '',
  '## Released',
  '',
  '✅ = our release builds the latest Stable\'s V8 commit; ⚠ = a newer Stable/Beta commit than the one we pinned.',
  '',
  '| Chrome | V8 | Branch point | Stable | Latest Stable | V8 version | V8 commit | here |',
  '|---|---|---|---|---|---|---|---|',
  ...released.map(m => {
    const r = latest(m, 'Stable')
    return `| ${m.milestone} | ${m.v8} | ${D(m.schedule.branch_point)} | ${D(m.schedule.stable_date)} | ` +
      `${r.chrome} (${r.date}) | ${D(r.v8_version)} | ${commitLink(r.v8_commit)} | ${status(m)} |`
  }),
  ''
].join('\n')

const json = JSON.stringify(data, null, 2) + '\n'
const changed = [[JSON_FILE, json], [MD_FILE, md]]
  .filter(([file, text]) => !existsSync(file) || readFileSync(file, 'utf8') !== text)
if (check) {
  for (const [file] of changed) console.log(`${file} would change`)
  process.exit(changed.length ? 1 : 0)
}
for (const [file, text] of changed) writeFileSync(file, text)
console.log(changed.length ? `wrote ${changed.map(([f]) => f).join(', ')}` : 'no changes')
