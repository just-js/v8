// Test and benchmark patches/16.0-use-counter-skip-without-callback.patch on macOS, natively, in one command:
//   1. baseline build: build-mac-local.js without the patch; d8 saved as build/d8.base, the monolith and headers as
//      build/libv8_monolith.base.a and build/include.base/ (for building lo against it: jsbench's mac-native.mjs)
//   2. patched build + tests: build-mac-local.js with it; d8, monolith and headers saved with the label "patched"; V8's tests (unittests, mjsunit
//      and the test262 directories of the affected builtins) in a release+DCHECK build, results labelled "patched"
//   3. benchmark: tools/bench-use-counters.js on both d8s, alternating, RUNS times each
//   4. only if step 2 had failing tests: rebuild the test configuration WITHOUT the patch and rerun just those tests
//      (label "base"), to tell failures the patch causes from ones that were already there
//   5. report: benchmark table and the test verdict, in build/use-counter-results.txt
//
// Usage (from the repo root, on macOS with Xcode, node and python3):
//   node tools/use-counter-mac.js [arm64|x64] [v8-version] [--runs N] [--bench-only | --tests-only]
//     (default)      steps 1-5
//     --bench-only   step 3 and the report, against the d8s saved by an earlier run
//     --tests-only   steps 2 and 4 and the report (no baseline build, no benchmark)
//     --builds-only  steps 1 and 2 without tests: the d8s, monoliths and headers only (used by jsbench's mac-native.mjs)
//   Set GCLIENT_JOBS=2 if googlesource rate-limits the dependency sync (HTTP 429).
//
// Each build step resets the checkout and re-applies the patches (build-mac-local.js), so the patched and baseline
// builds each recompile most of V8; on an M3 Max that is minutes per build.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const REPO_ROOT = new URL('..', import.meta.url).pathname
const BUILD_DIR = join(REPO_ROOT, 'build')
const PATCH = '16.0-use-counter-skip-without-callback.patch'
const BENCH = join(REPO_ROOT, 'tools', 'bench-use-counters.js')
const BUILD = join(REPO_ROOT, 'tools', 'build-mac-local.js')

const positional = []
let benchOnly = false
let testsOnly = false
let buildsOnly = false
let runs = 5
{
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--bench-only') benchOnly = true
    else if (argv[i] === '--tests-only') testsOnly = true
    else if (argv[i] === '--builds-only') buildsOnly = true
    else if (argv[i] === '--runs' && argv[i + 1]) runs = Number(argv[++i])
    else if (argv[i].startsWith('--')) { console.error(`unknown option ${argv[i]}`); process.exit(2) }
    else positional.push(argv[i])
  }
  if ([benchOnly, testsOnly, buildsOnly].filter(Boolean).length > 1) {
    console.error('--bench-only, --tests-only and --builds-only exclude each other'); process.exit(2)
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

// Keep a log without the caller having to pipe through tee: re-run this script once under `tee`, with the child's
// exit status passed through (pipefail). USE_COUNTER_LOGGING marks the inner run.
if (!process.env.USE_COUNTER_LOGGING) {
  const log = join(BUILD_DIR, 'use-counter.log')
  console.log(`logging to ${log}`)
  const res = spawnSync('/bin/bash', ['-c', 'set -o pipefail; node "$0" "$@" 2>&1 | tee "$LOG"',
    new URL(import.meta.url).pathname, ...process.argv.slice(2)],
  { cwd: REPO_ROOT, stdio: 'inherit', env: { ...process.env, USE_COUNTER_LOGGING: '1', LOG: log } })
  process.exit(res.status ?? 1)
}
const t0All = Date.now()

function step (title, args) {
  console.log(`\n===== ${title}\n$ node ${args.join(' ')}`)
  const t0 = Date.now()
  const res = spawnSync('node', args, { cwd: REPO_ROOT, stdio: 'inherit' })
  console.log(`===== ${title}: exit ${res.status} after ${((Date.now() - t0) / 60000).toFixed(1)} min`)
  return res.status
}
const testFile = (label, ext) => join(BUILD_DIR, `tests-${platform}-${label}${ext}`)
const readNames = label => existsSync(testFile(label, '.names.txt'))
  ? readFileSync(testFile(label, '.names.txt'), 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
  : null

const report = []

// --- 1. baseline build ---
if (!benchOnly && !testsOnly) {
  if (step('1/5 baseline build (without the patch)', [BUILD, platform, v8Version, '--skip-patch', PATCH, '--save-d8', 'base', '--save-lib', 'base']) !== 0) {
    console.error('\nbaseline build failed: stopping (the error is above)'); process.exit(1)
  }
}

// --- 2. patched build + tests ---
let testVerdict = null
if (!benchOnly) {
  if (buildsOnly) {
    if (step('2/5 patched build (--builds-only: no tests)', [BUILD, platform, v8Version, '--save-d8', 'patched', '--save-lib', 'patched']) !== 0) {
      console.error('\npatched build failed: stopping (the error is above)'); process.exit(1)
    }
    console.log(`\n--builds-only: done in ${((Date.now() - t0All) / 60000).toFixed(1)} min (build/d8.*, build/libv8_monolith.*.a, build/include.*/)`)
    process.exit(0)
  }
  const status = step('2/5 patched build + tests',
    [BUILD, platform, v8Version, '--save-d8', 'patched', '--save-lib', 'patched', '--tests', '--tests-label', 'patched'])
  const names = readNames('patched')
  if (names === null) {
    // no summary written: the build or the test runner itself failed (build-mac-local.js printed why)
    testVerdict = `tests: did not run (step 2 exit ${status}: build or test-runner failure, see the log above)`
    if (!existsSync(join(BUILD_DIR, 'd8.patched'))) {
      console.error(`\npatched build failed (no build/d8.patched): stopping (the error is above)`); process.exit(1)
    }
  } else if (names.length === 0) {
    testVerdict = 'tests: all passed (with the patch)'
  } else {
    testVerdict = names // classified in step 4
  }
}

// --- 3. benchmark ---
if (!testsOnly) {
  const d8 = label => join(BUILD_DIR, `d8.${label}`)
  for (const label of ['base', 'patched']) {
    if (!existsSync(d8(label))) { console.error(`missing ${d8(label)}: run without --bench-only first`); process.exit(1) }
  }
  console.log(`\n===== 3/5 benchmark: ${runs} runs per d8, alternating`)
  const results = { base: [], patched: [] }
  for (let r = 0; r < runs; r++) {
    for (const label of (r % 2 ? ['patched', 'base'] : ['base', 'patched'])) {
      const res = spawnSync(d8(label), [BENCH], { encoding: 'utf8' })
      if (res.status !== 0) { console.error(`${label} run ${r + 1} failed:\n${res.stdout}${res.stderr}`); process.exit(1) }
      const row = {}
      for (const line of res.stdout.split('\n')) {
        const m = line.match(/^(.+?)\s+([\d.]+) ns\/call$/)
        if (m) row[m[1].trim()] = Number(m[2])
      }
      results[label].push(row)
      console.log(`  run ${r + 1} ${label.padEnd(8)} ${Object.values(row).map(v => v.toFixed(1)).join('  ')}`)
    }
  }
  const median = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2 }
  report.push(`use counter patch, ${platform}, V8 ${v8Version}: ns per call, median of ${runs} runs (each run: best of 7 rounds)`)
  report.push(`${'case'.padEnd(32)} ${'base'.padStart(8)} ${'patched'.padStart(8)}  patched/base (median of per-run ratios, range)`)
  for (const c of Object.keys(results.base[0])) {
    const b = results.base.map(x => x[c]), p = results.patched.map(x => x[c])
    const ratios = b.map((v, i) => p[i] / v)
    report.push(`${c.padEnd(32)} ${median(b).toFixed(1).padStart(8)} ${median(p).toFixed(1).padStart(8)}  ` +
      `${median(ratios).toFixed(3)} (${Math.min(...ratios).toFixed(3)} - ${Math.max(...ratios).toFixed(3)})`)
  }
}

// --- 4. failing tests again, without the patch ---
if (Array.isArray(testVerdict)) {
  const patchedFailing = testVerdict
  writeFileSync(join(BUILD_DIR, 'failing-with-patch.txt'), patchedFailing.join('\n') + '\n')
  step(`4/5 the ${patchedFailing.length} failing tests without the patch`, [BUILD, platform, v8Version,
    '--skip-patch', PATCH, '--tests', '--tests-label', 'base', '--test-names', join(BUILD_DIR, 'failing-with-patch.txt')])
  const baseFailing = readNames('base')
  if (baseFailing === null) {
    testVerdict = `tests: ${patchedFailing.length} failing with the patch; the baseline rerun did not complete ` +
      `(see the log), so they are unclassified: ${testFile('patched', '.failures.txt')}`
  } else {
    const pre = patchedFailing.filter(n => baseFailing.includes(n))
    const caused = patchedFailing.filter(n => !baseFailing.includes(n))
    testVerdict = [
      `tests: ${patchedFailing.length} failing with the patch`,
      `  ${caused.length} pass without it (caused by the patch)${caused.length ? ':' : ''}`,
      ...caused.map(n => `    ${n}`),
      `  ${pre.length} fail without it too (pre-existing or the test configuration)${pre.length ? ':' : ''}`,
      ...pre.slice(0, 20).map(n => `    ${n}`), ...(pre.length > 20 ? [`    ... and ${pre.length - 20} more`] : []),
      `  details: ${testFile('patched', '.failures.txt')} (with the patch), ${testFile('base', '.failures.txt')} (without)`
    ].join('\n')
  }
}

// --- 5. report ---
if (testVerdict) report.push('', testVerdict)
report.push('', `total time ${((Date.now() - t0All) / 60000).toFixed(1)} min`)
const out = report.join('\n') + '\n'
console.log('\n===== 5/5 report\n' + out)
writeFileSync(join(BUILD_DIR, 'use-counter-results.txt'), out)
console.log(`wrote ${join(BUILD_DIR, 'use-counter-results.txt')}`)
