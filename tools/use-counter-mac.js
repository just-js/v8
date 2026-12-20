// Test and benchmark patches/16.0-use-counter-skip-without-callback.patch on macOS, natively:
//   1. baseline: build-mac-local.js without the patch, d8 saved as build/d8.base
//   2. patched:  build-mac-local.js with it, d8 saved as build/d8.patched, plus V8's tests (--tests: unittests,
//      mjsunit and the test262 directories for the affected builtins, in a release+DCHECK build)
//   3. benchmark: tools/bench-use-counters.js on both d8s, alternating, RUNS times each; per-case medians and the
//      median of per-run ratios (patched / base: below 1.0 means the patch is faster)
//
// Usage (from the repo root, on macOS with Xcode, node and python3):
//   node tools/use-counter-mac.js [arm64|x64] [v8-version] [--bench-only] [--runs N]
//   e.g. node tools/use-counter-mac.js                  arm64, 16.0, everything
//        node tools/use-counter-mac.js --bench-only     rerun only step 3 against the saved d8s
//
// Expect a long first run: a full V8 checkout (gclient sync), then three builds (baseline, patched, the test
// configuration); build-mac-local.js's reset rewrites patched files, so the patched build recompiles most of V8.
// Results: build/use-counter-results.txt (step 3) and build/tests-<platform>.json (step 2). A test failure is
// reported and doesn't stop the benchmark.
import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const REPO_ROOT = new URL('..', import.meta.url).pathname
const BUILD_DIR = join(REPO_ROOT, 'build')
const PATCH = '16.0-use-counter-skip-without-callback.patch'
const BENCH = join(REPO_ROOT, 'tools', 'bench-use-counters.js')

const positional = []
let benchOnly = false
let runs = 5
{
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--bench-only') benchOnly = true
    else if (argv[i] === '--runs' && argv[i + 1]) runs = Number(argv[++i])
    else if (argv[i].startsWith('--')) { console.error(`unknown option ${argv[i]}`); process.exit(2) }
    else positional.push(argv[i])
  }
}
const platform = positional[0] || 'arm64'
const v8Version = positional[1] || '16.0'
if (process.platform !== 'darwin') { console.error('this must run on macOS'); process.exit(1) }
if (!existsSync(join(REPO_ROOT, 'patches', PATCH))) {
  console.error(`patches/${PATCH} not found: is it enabled (named .patch)?`)
  process.exit(1)
}
mkdirSync(BUILD_DIR, { recursive: true })

function step (title, args) {
  console.log(`\n===== ${title}\n$ node ${args.join(' ')}`)
  const t0 = Date.now()
  const res = spawnSync('node', args, { cwd: REPO_ROOT, stdio: 'inherit' })
  console.log(`===== ${title}: exit ${res.status} after ${((Date.now() - t0) / 60000).toFixed(1)} min`)
  return res.status
}

let testStatus = null
if (!benchOnly) {
  const build = join(REPO_ROOT, 'tools', 'build-mac-local.js')
  if (step('1/3 baseline build (without the patch)', [build, platform, v8Version, '--skip-patch', PATCH, '--save-d8', 'base']) !== 0) {
    console.error('baseline build failed: stopping'); process.exit(1)
  }
  testStatus = step('2/3 patched build + tests', [build, platform, v8Version, '--save-d8', 'patched', '--tests'])
  if (!existsSync(join(BUILD_DIR, 'd8.patched'))) {
    console.error('patched build failed (no build/d8.patched): stopping; the compile error is above'); process.exit(1)
  }
}

// --- 3. benchmark ---
const d8 = label => join(BUILD_DIR, `d8.${label}`)
for (const label of ['base', 'patched']) {
  if (!existsSync(d8(label))) { console.error(`missing ${d8(label)}: run without --bench-only first`); process.exit(1) }
}
console.log(`\n===== 3/3 benchmark: ${runs} runs per d8, alternating`)
const results = { base: [], patched: [] } // results[label][run] = { case: ns }
for (let r = 0; r < runs; r++) {
  const order = r % 2 ? ['patched', 'base'] : ['base', 'patched']
  for (const label of order) {
    const res = spawnSync(d8(label), [BENCH], { encoding: 'utf8' })
    if (res.status !== 0) { console.error(`${label} run ${r + 1} failed:\n${res.stdout}${res.stderr}`); process.exit(1) }
    const row = {}
    for (const line of res.stdout.split('\n')) {
      const m = line.match(/^(.+?)\s+([\d.]+) ns\/call$/)
      if (m) row[m[1].trim()] = Number(m[2])
    }
    results[label].push(row)
    process.stdout.write(`  run ${r + 1} ${label.padEnd(8)} ${Object.values(row).map(v => v.toFixed(1)).join('  ')}\n`)
  }
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2 }
const cases = Object.keys(results.base[0])
const lines = [
  `use counter patch, ${platform}, V8 ${v8Version}: ns per call, median of ${runs} runs (each run: best of 7 rounds)`,
  `${'case'.padEnd(32)} ${'base'.padStart(8)} ${'patched'.padStart(8)}  patched/base (median of per-run ratios, range)`
]
for (const c of cases) {
  const b = results.base.map(x => x[c]), p = results.patched.map(x => x[c])
  const ratios = b.map((v, i) => p[i] / v)
  lines.push(`${c.padEnd(32)} ${median(b).toFixed(1).padStart(8)} ${median(p).toFixed(1).padStart(8)}  ` +
    `${median(ratios).toFixed(3)} (${Math.min(...ratios).toFixed(3)} - ${Math.max(...ratios).toFixed(3)})`)
}
if (testStatus !== null) lines.push(`\ntests (step 2): ${testStatus === 0 ? 'all passed' : `FAILED (exit ${testStatus})`}; build/tests-${platform}.json`)
const out = lines.join('\n') + '\n'
console.log('\n' + out)
writeFileSync(join(BUILD_DIR, 'use-counter-results.txt'), out)
console.log(`wrote ${join(BUILD_DIR, 'use-counter-results.txt')}`)
