#!/usr/bin/env node
// Local mirror of .github/workflows/build.yml's build-mac job, for testing
// a mac-specific build.gn/build.yml change on real Mac hardware without
// waiting on/consuming a GitHub Actions run. Step-for-step the same
// depot_tools/gn/ninja sequence CI runs - see build.yml's build-mac job
// for the source of truth if the two ever drift.
//
// Usage: node tools/build-mac-local.js <x64|arm64> [v8-version] [options]
//   e.g. node tools/build-mac-local.js arm64
//        node tools/build-mac-local.js arm64 15.2
//
// Options (for testing a V8 patch against a baseline; see tools/use-counter-mac.js):
//   --skip-patch <file>  don't apply patches/<file> this run (repeatable), e.g. to build a baseline without it
//   --save-d8 <label>    copy the built d8 to build/d8.<label> (build/ is gitignored), so two builds can be compared
//   --save-lib <label>   copy obj/libv8_monolith.a to build/libv8_monolith.<label>.a and the (patched) include/ to
//                        build/include.<label>/, so an embedder (lo) can be built against exactly this V8
//   --tests              also build v8_dump_build_config, v8_unittests and d8 in out.gn/<platform>.test with V8's
//                        standard config plus dcheck_always_on (not lo's args) and run tools/run-tests.py on
//                        unittests, mjsunit and the test262 directories in TEST262_DIRS below. Results:
//                        build/tests-<platform>[-<label>].json (run-tests.py's own: only unexpected results), plus
//                        .failures.txt (each failing test with the start of its output) and .names.txt (one name per
//                        line). Exits 3 when tests failed, so callers can tell that apart from a build failure.
//   --tests-label <l>    put <l> in those file names (e.g. patched, base), so two test runs don't overwrite each other
//   --test-names <file>  with --tests: run only the tests named in <file> (one per line, as in .names.txt)
//
// Each run resets the checkout and re-applies every patch, which rewrites the patched files: one of them is a
// widely included header, so a second run recompiles most of V8 even when nothing else changed.
//
// Re-running is safe: depot_tools is reset (not re-cloned) if present,
// and the v8 checkout is force-checked-out back to branch-heads/<version>
// (undoing any previously-applied patches) before patches are re-applied,
// so repeated runs start from the same clean state CI would.

import { existsSync, readdirSync, writeFileSync, openSync, closeSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname, relative, basename } from 'node:path'

const REPO_ROOT = new URL('..', import.meta.url).pathname
const PATCHES_DIR = join(REPO_ROOT, 'patches')
const DEPOT_TOOLS_DIR = join(REPO_ROOT, 'depot_tools')
const V8_DIR = join(REPO_ROOT, 'v8')

function usageAndExit () {
  console.error('usage: node tools/build-mac-local.js <x64|arm64> [v8-version] [--skip-patch <file>]... ' +
    '[--save-d8 <label>] [--save-lib <label>] [--tests [--tests-label <label>] [--test-names <file>]]')
  process.exit(2)
}

const positional = []
const skipPatches = []
let saveD8 = null
let saveLib = null
let runTests = false
let testsLabel = null
let testNamesFile = null
{
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--skip-patch' && argv[i + 1]) skipPatches.push(argv[++i])
    else if (a === '--save-d8' && argv[i + 1]) saveD8 = argv[++i]
    else if (a === '--save-lib' && argv[i + 1]) saveLib = argv[++i]
    else if (a === '--tests') runTests = true
    else if (a === '--tests-label' && argv[i + 1]) testsLabel = argv[++i]
    else if (a === '--test-names' && argv[i + 1]) testNamesFile = argv[++i]
    else if (a.startsWith('--')) usageAndExit()
    else positional.push(a)
  }
  if ((testsLabel || testNamesFile) && !runTests) usageAndExit()
  if (testNamesFile && !existsSync(testNamesFile)) {
    console.error(`--test-names ${testNamesFile}: no such file`)
    process.exit(2)
  }
}
const platform = positional[0]
if (platform !== 'x64' && platform !== 'arm64') usageAndExit()
const v8Version = positional[1] || '15.2'

if (process.platform !== 'darwin') {
  console.error(`this must run on macOS (detected: ${process.platform})`)
  process.exit(1)
}

function run (cmd, args, opts = {}) {
  console.log(`\n$ ${cmd} ${args.join(' ')}${opts.cwd ? `  (in ${opts.cwd})` : ''}`)
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...opts })
  if (result.status !== 0) {
    const why = result.error ? result.error.message : result.signal ? `killed by ${result.signal}` : `exit ${result.status}`
    console.error(`\nfailed: ${cmd} ${args.join(' ')} (${why})`)
    process.exit(result.status ?? 1)
  }
}

// Same as run(), but stdout goes straight into {file} through a file descriptor, never into this process's memory:
// spawnSync's captured output is capped at 1 MB (maxBuffer) and the child is killed past it, and V8's
// `ninja -t compdb` output is tens of MB (failed with "exit null" on macOS, 2026-12-22).
function runToFile (cmd, args, file, opts = {}) {
  console.log(`\n$ ${cmd} ${args.join(' ')} > ${file}${opts.cwd ? `  (in ${opts.cwd})` : ''}`)
  const fd = openSync(file, 'w')
  const result = spawnSync(cmd, args, { stdio: ['inherit', fd, 'inherit'], ...opts })
  closeSync(fd)
  if (result.status !== 0) {
    const why = result.error ? result.error.message : result.signal ? `killed by ${result.signal}` : `exit ${result.status}`
    console.error(`\nfailed: ${cmd} ${args.join(' ')} (${why})`)
    process.exit(result.status ?? 1)
  }
}

// Unlike build.yml's build-mac job (which pins a specific GitHub-runner-
// image path, e.g. /Applications/Xcode_16.4.app - a CI-image-only naming
// convention), this script doesn't force a DEVELOPER_DIR by default: a
// normal Mac just has one /Applications/Xcode.app, and hardcoding a
// versioned CI path here broke even depot_tools' own `gclient` bootstrap
// (its xcrun calls) before the real V8 build steps were reached. Set
// DEVELOPER_DIR yourself in the environment if you want to pin a specific
// Xcode; otherwise this uses whatever `xcode-select` already resolves.
const env = {
  ...process.env,
  PATH: `${DEPOT_TOOLS_DIR}:${process.env.PATH}`
}
if (env.DEVELOPER_DIR) {
  console.log(`DEVELOPER_DIR=${env.DEVELOPER_DIR} (from environment)`)
} else {
  const xcodeSelect = spawnSync('xcode-select', ['-p'], { encoding: 'utf8' })
  console.log(`DEVELOPER_DIR not set - using xcode-select's default: ${xcodeSelect.stdout?.trim() || '(unknown)'}`)
}

// Patches can touch files in nested git repos that gclient manages (15.9-target-march.patch edits build/, which is
// its own repo inside v8/). `git checkout -f`/`git clean` in v8/ don't reach those, and `gclient sync` then
// refuses a dependency with "You have uncommitted changes" (seen 2026-12-22). Restore every file any patch in
// patches/ touches (applied or not, since an earlier run may have applied it) that lives in a nested repo.
function revertPatchedFilesInNestedRepos () {
  if (!existsSync(PATCHES_DIR)) return
  const v8Real = realpathSync(V8_DIR)
  for (const name of readdirSync(PATCHES_DIR).filter(f => f.includes('.patch'))) {
    for (const m of readFileSync(join(PATCHES_DIR, name), 'utf8').matchAll(/^\+\+\+ b\/(\S+)/gm)) {
      const file = join(V8_DIR, m[1])
      let dir = dirname(file)
      while (!existsSync(dir) && dir !== V8_DIR) dir = dirname(dir)
      const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' })
      if (top.status !== 0) continue
      const repo = realpathSync(top.stdout.trim())
      if (repo === v8Real) continue // the main checkout: handled by checkout -f / clean -fd above
      const rel = relative(repo, realpathSync(dirname(file)) + '/' + basename(file))
      const tracked = spawnSync('git', ['ls-files', '--error-unmatch', rel], { cwd: repo, stdio: 'ignore' }).status === 0
      if (tracked) {
        if (spawnSync('git', ['diff', '--quiet', '--', rel], { cwd: repo }).status !== 0) {
          console.log(`reverting ${rel} in ${repo} (patched by ${name} in an earlier run)`)
          run('git', ['checkout', '--', rel], { cwd: repo })
        }
      } else if (existsSync(file)) {
        console.log(`removing ${rel} from ${repo} (created by ${name} in an earlier run)`)
        unlinkSync(file)
      }
    }
  }
}

// --- depot_tools ---
if (!existsSync(DEPOT_TOOLS_DIR)) {
  run('git', ['clone', 'https://chromium.googlesource.com/chromium/tools/depot_tools.git', DEPOT_TOOLS_DIR])
} else {
  run('git', ['-C', DEPOT_TOOLS_DIR, 'reset', '--hard'])
  run('git', ['-C', DEPOT_TOOLS_DIR, 'clean', '-fd'])
}
run('gclient', [], { cwd: REPO_ROOT, env })

// --- v8 checkout ---
// gclient defaults to 16 parallel jobs - fine for CI's network/disk, but
// real-machine `gsutil` lockfile contention under that many concurrent
// third_party dep syncs is a known flaky spot depot_tools itself has open
// issues about (confirmed hit locally: BlockingIOError on
// depot_tools/external_bin/gsutil's lockfile). Lower by default here;
// override with GCLIENT_JOBS if this machine can handle more (or needs
// fewer). Only applied to this script's own explicit sync below - not to
// `fetch v8`'s first sync, since it's unconfirmed whether depot_tools'
// `fetch` wrapper forwards -j through to the gclient sync it runs
// internally.
const gclientJobs = process.env.GCLIENT_JOBS || '4'
if (!existsSync(V8_DIR)) {
  run('fetch', ['v8'], { cwd: REPO_ROOT, env })
  run('git', ['checkout', `branch-heads/${v8Version}`], { cwd: V8_DIR, env })
} else {
  console.log(`\n${V8_DIR} already exists - resetting to a clean branch-heads/${v8Version} instead of re-fetching`)
  // A `fetch v8` that died in its first sync (e.g. googlesource's anonymous rate limit, HTTP 429
  // RESOURCE_EXHAUSTED, seen 2026-12-21) can leave the v8 clone without branch-heads refs: fetch the one we need.
  if (spawnSync('git', ['rev-parse', '--verify', '--quiet', `branch-heads/${v8Version}`], { cwd: V8_DIR, env }).status !== 0) {
    run('git', ['fetch', 'origin', `+refs/branch-heads/${v8Version}:refs/remotes/branch-heads/${v8Version}`], { cwd: V8_DIR, env })
  }
  run('git', ['checkout', '-f', `branch-heads/${v8Version}`], { cwd: V8_DIR, env })
  run('git', ['clean', '-fd'], { cwd: V8_DIR, env })
  revertPatchedFilesInNestedRepos()
}
// Always (not just on a fresh clone): `gclient sync` is meant to be safely
// re-runnable, no-opping on anything already up to date - and skipping it
// here on a pre-existing V8_DIR is a real bug this session hit for real:
// a prior run's `fetch v8` can leave V8_DIR present but its own internal
// sync incomplete (e.g. the gsutil lock contention above), silently
// missing DEPS-fetched tools like buildtools/mac/gn/gn - `gn gen` then
// fails with a confusing "could not find gn executable", not an obvious
// sync error.
run('gclient', ['sync', '-j', gclientJobs], { cwd: V8_DIR, env })

// --- patches ---
const allPatches = existsSync(PATCHES_DIR)
  ? readdirSync(PATCHES_DIR).filter(f => f.endsWith('.patch')).sort()
  : []
for (const skip of skipPatches) {
  if (!allPatches.includes(skip)) {
    console.error(`--skip-patch ${skip}: no such patches/*.patch (have: ${allPatches.join(', ')})`)
    process.exit(2)
  }
  console.log(`skipping ${skip} (--skip-patch)`)
}
const patches = allPatches.filter(f => !skipPatches.includes(f))
for (const patch of patches) {
  console.log(`applying ${patch}`)
  run('git', ['apply', join(PATCHES_DIR, patch)], { cwd: V8_DIR, env })
}

// --- build ---
const outDir = `out.gn/${platform}.release`
run('mkdir', ['-p', outDir], { cwd: V8_DIR, env })
run('cp', [join(REPO_ROOT, `args.mac.${platform}.gn`), join(outDir, 'args.gn')], { cwd: V8_DIR, env })
run('gn', ['gen', outDir], { cwd: V8_DIR, env })
run('ninja', ['v8_monolith', '-C', outDir], { cwd: V8_DIR, env })
run('ninja', ['d8', '-C', outDir], { cwd: V8_DIR, env })
run('gn', ['args', '--list', outDir], { cwd: V8_DIR, env })

// compile_commands.json, for editor tooling (clangd etc) - regenerated
// from scratch each run, so it always matches whatever's in outDir now.
runToFile('ninja', ['-C', outDir, '-t', 'compdb', 'cxx', 'cc'], join(REPO_ROOT, 'compile_commands.json'), { cwd: V8_DIR, env })

console.log(`\nbuilt: ${join(V8_DIR, outDir, 'obj/libv8_monolith.a')}`)
console.log(`built: ${join(V8_DIR, outDir, 'd8')}`)
console.log(`wrote: ${join(REPO_ROOT, 'compile_commands.json')}`)

const BUILD_DIR = join(REPO_ROOT, 'build')
if (saveD8) {
  run('mkdir', ['-p', BUILD_DIR])
  run('cp', [join(V8_DIR, outDir, 'd8'), join(BUILD_DIR, `d8.${saveD8}`)])
  console.log(`saved: ${join(BUILD_DIR, `d8.${saveD8}`)}`)
}
// --save-lib: the monolith plus the headers it was built with (patched: lo's 15.3-cfunctioninfo patch changes
// include/v8-fast-api-calls.h), so an embedder such as lo can be built against exactly this V8
if (saveLib) {
  run('mkdir', ['-p', BUILD_DIR])
  run('cp', [join(V8_DIR, outDir, 'obj/libv8_monolith.a'), join(BUILD_DIR, `libv8_monolith.${saveLib}.a`)])
  run('rm', ['-rf', join(BUILD_DIR, `include.${saveLib}`)])
  run('cp', ['-R', join(V8_DIR, 'include'), join(BUILD_DIR, `include.${saveLib}`)])
  console.log(`saved: ${join(BUILD_DIR, `libv8_monolith.${saveLib}.a`)} and ${join(BUILD_DIR, `include.${saveLib}`)}/`)
}

// --- tests (--tests) ---
// V8's test runner expects V8's standard build (i18n on, Chromium's libc++), not lo's trimmed args, so this is a
// separate out dir: release with DCHECKs, the closest quick local match to V8's own release trybots. The test262
// list covers the builtins declared with Torque's @incrementUseCounter, plus Promise as a whole.
const TEST262_DIRS = [
  'test262/built-ins/Promise', 'test262/built-ins/Set/prototype', 'test262/built-ins/Iterator',
  'test262/built-ins/Array/prototype/toSorted', 'test262/built-ins/Array/prototype/toSpliced',
  'test262/built-ins/Array/prototype/toReversed', 'test262/built-ins/Array/prototype/findLast',
  'test262/built-ins/Map/groupBy', 'test262/built-ins/Object/groupBy',
  'test262/built-ins/String/prototype/replaceAll', 'test262/built-ins/WeakRef',
  'test262/built-ins/FinalizationRegistry'
]
if (runTests) {
  const testOut = `out.gn/${platform}.test`
  run('mkdir', ['-p', testOut], { cwd: V8_DIR, env })
  writeFileSync(join(V8_DIR, testOut, 'args.gn'), [
    'is_debug=false',
    'dcheck_always_on=true',
    'is_component_build=false',
    `target_cpu="${platform}"`,
    `v8_target_cpu="${platform}"`,
    'symbol_level=1',
    'treat_warnings_as_errors=false',
    'clang_use_chrome_plugins=false',
    ''
  ].join('\n'))
  run('gn', ['gen', testOut], { cwd: V8_DIR, env })
  // v8_unittests is the binary of run-tests.py's "unittests" suite (test/unittests/testcfg.py). run-tests.py reads
  // v8_build_config.json from the out dir, written by the v8_dump_build_config action: build it explicitly.
  run('ninja', ['-C', testOut, 'v8_dump_build_config', 'v8_unittests', 'd8'], { cwd: V8_DIR, env })
  run('mkdir', ['-p', BUILD_DIR])
  const base = join(BUILD_DIR, `tests-${platform}${testsLabel ? `-${testsLabel}` : ''}`)
  const results = `${base}.json`
  for (const f of [results, `${base}.failures.txt`, `${base}.names.txt`]) if (existsSync(f)) unlinkSync(f)
  const selection = testNamesFile
    ? readFileSync(testNamesFile, 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
    : ['unittests', 'mjsunit', ...TEST262_DIRS]
  // spawnSync, not run(): a failing test run should still write its summary before exiting
  console.log(`\n$ python3 tools/run-tests.py --outdir=${testOut} --progress=dots --json-test-results=${results} ` +
    (testNamesFile ? `<${selection.length} tests from ${testNamesFile}>` : selection.join(' ')))
  const res = spawnSync('python3', ['tools/run-tests.py', `--outdir=${testOut}`, '--progress=dots',
    `--json-test-results=${results}`, ...selection], { cwd: V8_DIR, env, stdio: 'inherit' })
  if (!existsSync(results)) {
    console.error(`\ntests: run-tests.py exited ${res.status} without writing ${results}: see its output above`)
    process.exit(1)
  }
  // run-tests.py's JSON lists only tests with unexpected results (and reruns); a test fails when its result isn't
  // one of its expected outcomes
  const json = JSON.parse(readFileSync(results, 'utf8'))
  const failing = new Map()
  for (const r of json.results || []) {
    if ((r.expected || ['PASS']).includes(r.result)) continue
    if (!failing.has(r.name)) failing.set(r.name, r)
  }
  writeFileSync(`${base}.names.txt`, [...failing.keys()].join('\n') + (failing.size ? '\n' : ''))
  writeFileSync(`${base}.failures.txt`, [...failing.values()].map(r =>
    `== ${r.name}  [${r.result}; expected ${(r.expected || []).join(',')}; variant ${r.variant || '?'}]\n` +
    ((r.stderr || '') + (r.stdout || '')).split('\n').slice(0, 20).join('\n')).join('\n\n') + '\n')
  console.log(`\ntests: ${json.test_total} run, ${failing.size} failing (run-tests.py exit ${res.status})`)
  console.log(`results: ${results}\nfailing tests: ${base}.failures.txt (names: ${base}.names.txt)`)
  if (failing.size) {
    for (const name of [...failing.keys()].slice(0, 30)) console.log(`  ${name}`)
    if (failing.size > 30) console.log(`  ... and ${failing.size - 30} more`)
    process.exit(3)
  }
  if (res.status !== 0) { console.error('run-tests.py failed although no test did: see its output above'); process.exit(1) }
}
