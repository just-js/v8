# `tools/` — local dev tools

## local builds

Node ESM scripts (no deps) for running locally instead of
waiting on/consuming a GitHub Actions run.

- **[`build-mac-local.js`](build-mac-local.js)** - macOS
  only. Mirrors `build.yml`'s `build-mac` job step-for-step (depot_tools
  clone/reset, `fetch v8` + checkout `branch-heads/<version>`, apply
  `patches/*.patch`, `gn gen` + `ninja v8_monolith`/`d8`) on real Mac
  hardware. Also builds `d8` and regenerates a repo-root
  `compile_commands.json` (editor tooling) each run. Doesn't force a
  `DEVELOPER_DIR` by default - unlike CI's GitHub-runner-image-specific
  pin, this just uses whatever Xcode `xcode-select` already resolves;
  set `DEVELOPER_DIR` yourself first to pin a specific one. Re-running is
  safe (resets, not re-clones, depot_tools; force-checks-out `v8` back to
  a clean `branch-heads/<version>` before reapplying patches).
  ```
  node tools/build-mac-local.js arm64        # or x64, defaults to 15.2
  node tools/build-mac-local.js arm64 15.2
  ```
  Options for testing a patch against a baseline (2026-12-20):
  - `--skip-patch <file>` (repeatable): build without that `patches/*.patch`.
  - `--save-d8 <label>`: copies `d8` to `build/d8.<label>`.
  - `--save-lib <label>`: copies `libv8_monolith.a` to `build/libv8_monolith.<label>.a`, and the patched `include/` to
    `build/include.<label>/`, so lo can be built against exactly this V8 (jsbench's `mac-native.mjs`).
  - `--tests`: also builds `v8_dump_build_config`, `v8_unittests` and `d8` in `out.gn/<platform>.test` (V8's
    standard config with `dcheck_always_on`, not lo's args) and runs `tools/run-tests.py` on `unittests`,
    `mjsunit` and selected test262 directories.
    - Results: `build/tests-<platform>[-<label>].json`, plus `.failures.txt` (each failing test with its output)
      and `.names.txt`.
    - Exits 3 when tests fail, so a caller can tell that from a build failure.
  - `--tests-label <label>`: keeps two test runs apart.
  - `--test-names <file>`: runs only the listed tests.
  - Each run re-applies every patch, rewriting a widely included header, so a second run recompiles most of V8.
  - Re-runs are safe: also handled are a half-finished `fetch v8` (missing `branch-heads` refs) and patched files in
    nested repos (`v8/build`).
- **[`use-counter-mac.js`](use-counter-mac.js)** - macOS only. Tests and benchmarks
  `patches/16.0-use-counter-skip-without-callback.patch` in one command:
  1. a baseline build without it (`build/d8.base`)
  2. a patched build with V8's tests (`build/d8.patched`, `build/tests-<platform>-patched.*`)
  3. `bench-use-counters.js` on both d8s, alternating
  4. only if tests failed: those tests again on a build without the patch, to separate failures the patch causes
     from pre-existing ones
  5. a report with the benchmark table and the test verdict: `build/use-counter-results.txt`
  ```
  node tools/use-counter-mac.js                    # arm64, 16.0, everything; log in build/use-counter.log
  node tools/use-counter-mac.js --bench-only --runs 7               # benchmark only, saved d8s
  node tools/use-counter-mac.js --tests-only                        # tests only (steps 2 and 4)
  node tools/use-counter-mac.js --builds-only                       # both builds, no tests or benchmark
  ```
- **[`bench-use-counters.js`](bench-use-counters.js)** - micro-benchmark of builtins with Torque's
  `@incrementUseCounter` (`Promise.withResolvers`, `Promise.try`, `Set#union`, `toSorted`, iterator helpers),
  with `Promise.resolve` as a control. Runs under d8, node and lo; prints ns per call.
- **[`build-linux-local.js`](build-linux-local.js)** - Linux
  only. Mirrors `build.yml`'s `build-linux-x64`/`build-linux-arm64` jobs
  step-for-step, including arm64's real extra cost: Chromium only
  publishes a prebuilt hermetic clang for x64 hosts, so arm64 bootstraps
  its own clang from source first (`tools/clang/scripts/build.py`,
  genuinely slow) - cached locally by `tools/clang/scripts/update.py`'s
  hash, same idea as CI's own cache, skipped on a re-run against the same
  checkout. Also builds `d8` and regenerates `compile_commands.json`,
  same as `build-mac-local.js`. `--libcxx` is a placeholder, not yet
  implemented - see PLAN.md task 38 in the outer sandbox repo (Linux
  libc++ option, rescoped 2026-08-24, not yet built).
  ```
  ./tools/install-deps.sh                         # once, if not already set up
  node tools/build-linux-local.js x64             # or arm64, defaults to 15.2
  node tools/build-linux-local.js arm64 15.2
  ```
- **[`build-windows-local.js`](build-windows-local.js)** -
  Windows only. Mirrors `build.yml`'s `build-windows` job step-for-step,
  including the real `BUILD.gn` source patches that job needs (`v8_monolith`
  is a `static_library`, which Chromium's automatic libc++ dependency
  injection never covers - without these, final link fails with dozens of
  real `LNK2019`/`LNK2001`s for libc++ runtime symbols). Requires Visual
  Studio 2026 (or compatible) with the "Desktop development with C++"
  workload already installed - unlike Linux's `tools/install-deps.sh`, nothing
  here installs Visual Studio itself, too heavy/varied to script reliably.
  **Unverified end to end** - written directly from `build.yml`'s real
  steps, but there's no Windows machine anywhere this was tested against.
  ```
  node tools/build-windows-local.js x64
  node tools/build-windows-local.js x64 15.2
  ```

## releases

Node ESM scripts (no deps, Node 20+) for the release workflow
(`doc/AGENTS.md`). A token in `$GH_TOKEN` or `$GITHUB_TOKEN` raises the
API rate limit; public repos work without one.

- **[`watch-run.js`](watch-run.js)** - watches one GitHub Actions run
  until it finishes, printing a progress line per check, then each job's
  result, duration and failed steps (`--json` for the same as JSON). Exit
  0 = success, 1 = any other conclusion, 3 = still running (`--once`),
  2 = usage or repeated API errors. The repo comes from the run URL, else
  the `origin` remote, else `--repo`.
  ```
  node tools/watch-run.js https://github.com/just-js/v8/actions/runs/40015575661
  node tools/watch-run.js 40015575661 --interval 300
  node tools/watch-run.js 40009540053 --repo just-js/lo --once --json
  ```
- **[`bump.js`](bump.js)** - pins the build to a V8 version and exact
  commit: sets `V8_VERSION` and `V8_COMMIT` in `.github/workflows/build.yml`
  (and the release links in `README.md` when the version changes), commits
  only those two files as `chore: v8 <version> (<v8 version>)` and pushes
  `main`, which starts the push build. The commit defaults to Chrome's newest
  Stable release for that milestone (V8 x.y = milestone xy), or its newest
  Beta before Stable, from chromiumdash; `--commit <sha>` overrides it. It
  must be on `branch-heads/<version>`. The same version with another commit
  is a re-pin (Beta/Stable Cut build to the Stable one). Edits you've already
  made are fine if they're exactly that bump; anything else in those files,
  anything staged, or `main` not level with `origin/main` makes it refuse.
  `--dry-run` shows the diff and restores the working tree.
  ```
  node tools/bump.js --dry-run 15.7
  node tools/bump.js 15.7
  node tools/bump.js --commit <sha> 15.7    # re-pin
  ```
- **[`release.js`](release.js)** - tags a commit (default: `main`) as a
  version and pushes the tag; `--release` also publishes the GitHub
  release (`- V8 Release X`, the pinned `V8_COMMIT` with its comment, and
  the changelog link), which starts `main.yml`.
  Refuses unless the commit's `build.yml` builds that version. A re-run
  with `--release` after a failed publish skips the tagging. Needs a token
  with Contents: Read and write for `--release`. `--dry-run` prints the
  tag and the release it would create.
  ```
  node tools/release.js --release --dry-run 15.6
  node tools/release.js --release 15.6
  ```
- **[`gen-build-info.js`](gen-build-info.js)** - run by `build.yml` after
  each `ninja v8_monolith`, before `gen/` is packed: writes
  `<out>/gen/build-info/` so every `gen-*` release archive carries what's
  needed to compile code against V8's **internal** headers and link it
  against the released library without rebuilding V8: resolved GN args,
  `compile_commands.json` (exact defines/flags per file), the
  `v8_base_without_compiler` target's defines and include dirs, the
  compiler version, and a copy of every third-party header the build used
  (`root/`, from `ninja -t deps`). Its own `README.md` explains the layout.
  It doesn't make Torque/CSA builtins changeable: those are compiled by
  `mksnapshot` during the build. Never fails the build (errors go into
  `info.json`). Not yet run end to end (needs a CI build).
  ```
  node tools/gen-build-info.js v8 out.gn/linux.x64.release
  ```

## miscellanous

- **[`chrome-schedule.js`](chrome-schedule.js)** - downloads Chrome's
  milestone schedule and Stable/Beta release history (chromiumdash, Linux)
  with the V8 commit and version each release ships, plus this repo's
  release tags and what `main` pins, into [`../SCHEDULE.json`](../SCHEDULE.json),
  and renders [`../SCHEDULE.md`](../SCHEDULE.md) from it: upcoming
  milestones (branch point, Beta, Stable Cut, Stable, latest Beta's V8) and
  released ones, flagging a release or `main` pin that a newer Stable has
  passed (⚠). Merges with the previous JSON, so history chromiumdash drops
  is kept; V8 versions come from gitiles, one lookup per new commit.
  Rewrites the files only when the data changed; `--check` exits 1 if
  they would change (for a scheduled job). Since Chrome 153 a milestone
  reaches Stable every two weeks.
  ```
  node tools/chrome-schedule.js
  node tools/chrome-schedule.js --check
  ```
- **[`check-patches.js`](check-patches.js)** - before bumping
  `V8_VERSION`, checks whether every patch in [`../patches/`](../patches/)
  still applies cleanly against a target version's real source (fetched
  straight from `raw.githubusercontent.com/v8/v8`, no full V8 clone) -
  catches a patch going obsolete/context-drifted in seconds instead of a
  full CI round-trip. Files under a directory V8 pulls in through `DEPS`
  (e.g. `build/`, for the Windows SDK patch) come from
  chromium.googlesource.com at the revision `DEPS` pins for that version,
  the same source CI's `gclient sync` checks out.
  ```
  node tools/check-patches.js 15.6
  ```
- **[`build-verify.js`](build-verify.js)** - macOS only.
  Downloads a real `just-js/lo` checkout (default `main`, or pass a
  branch/tag/commit sha) and builds it against whatever
  `build-mac-local.js` just produced, running the same checks
  `build.yml`'s `build-mac` job's sanity-test steps do (stage the v8
  headers/static lib into `lo`'s expected layout, `make lo`, run a real
  smoke test checking both exit code and output) - so a local V8 change
  can be verified against a real `lo` build end-to-end. `lo-verify/` is a
  disposable scratch checkout this script owns (a fresh tarball
  extraction every run); safe to delete.
  ```
  node tools/build-verify.js arm64              # lo@main
  node tools/build-verify.js arm64 my-branch
  node tools/build-verify.js arm64 3f9a1c2      # a commit sha
  node tools/build-verify.js arm64 main --check # + `make check`/`check-build`
  ```
  `--check` additionally runs `lo`'s own `make check` (runtime sanity
  tests) and `make check-build` (`test/build.js`) - broader than the
  single eval smoke test, off by default since they're slower.
  Linux/Windows equivalents of *this* script aren't built yet -
  `build.yml`'s own linux job builds `lo` via Docker
  (`../docker/Dockerfile.ubuntu`/`.alpine`) and its windows job via
  `build.cmd`/PowerShell staging, different enough from the mac path to
  be their own follow-up.
- **[`install-deps.sh`](install-deps.sh)** - Linux only, Debian/Ubuntu
  (`apt-get`-based). Installs the host-level prerequisites building V8
  locally needs *before* depot_tools/gclient can even run (`git`,
  `python3`, `curl`, `ca-certificates`, `lsb-release`,
  `build-essential`) - the Linux equivalent of `repos/lo`'s own
  `install-llvm.cmd` (a standalone, runnable-by-anyone bootstrap step,
  not something only CI happens to have preinstalled). Doesn't touch V8
  itself - `v8/build/install-build-deps.sh` (part of the V8 checkout,
  invoked by `build-linux-local.js` below) handles V8's own, much larger
  dependency list.
  ```
  ./tools/install-deps.sh
  ```


## docker

- **[`../docker/Dockerfile.ubuntu`](../docker/Dockerfile.ubuntu)** - same glibc
  environment as `install-deps.sh` plus Node itself, containerized (same
  pattern as `repos/lo`'s own `docker/Dockerfile.ubuntu`: environment
  only, no source `COPY`, mount the repo in and run
  `build-linux-local.js` against it). Arch-agnostic - `docker run` on an
  arm64 host (e.g. Docker Desktop on Apple Silicon) pulls the arm64
  variant automatically, same image works for both `x64`/`arm64`.
  ```
  docker build -t v8-linux -f docker/Dockerfile.ubuntu .
  docker run --rm -v "$(pwd):/src" -w /src v8-linux node tools/build-linux-local.js x64
  docker run --rm -v "$(pwd):/src" -w /src v8-linux node tools/build-linux-local.js arm64
  ```
- **[`../docker/Dockerfile.alpine`](../docker/Dockerfile.alpine)** - musl
  environment for building **V8 itself** under musl, for the first time
  in this project (not to be confused with `repos/lo`'s own
  `docker/Dockerfile.alpine`, which never compiles V8 - it links `lo.cc`
  against a prebuilt *glibc* `libv8_monolith.a` via a C-symbol shim, see
  `LO-MUSL.md`/`C++.md`). **Genuinely experimental, not a proven
  recipe** - real, specific, unresolved risks are documented in the
  Dockerfile itself: Chromium's hermetic `gn`/`ninja`/clang binaries are
  almost certainly glibc-linked prebuilts and may not run under musl even
  with `gcompat` installed; `v8/build/install-build-deps.sh` is
  apt-based and skipped entirely on this image (`build-linux-local.js`
  detects the missing `apt-get` and warns rather than crashing); V8's own
  source has never been compiled against musl headers in this project at
  all. Expect the first real run to fail at one of these three points -
  that's the next real thing to fix, not a surprise.
  ```
  docker build -t v8-alpine -f docker/Dockerfile.alpine .
  docker run --rm -v "$(pwd):/src" -w /src v8-alpine node tools/build-linux-local.js x64
  ```
