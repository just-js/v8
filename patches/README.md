# patches

Small, real patches against V8's own source, applied automatically to
every platform build job right after the checkout is cached (`.github/
workflows/build.yml`'s "apply v8 patches" step, one per job) and before
anything compiles. Standard unified diffs, `-p1` layout (`a/`/`b/`
prefixes, matching `git diff`'s own default) — applied with `git apply`,
which fails the whole step loudly if a patch doesn't apply cleanly
(upstream source shape changed, wrong V8 version, etc.) rather than
silently skipping it.

**To add a patch:** drop a `.patch` file here. Every file matching
`patches/*.patch` gets applied, every job, every run — there's no
per-platform or per-version selection mechanism (not needed yet; add one
if a patch ever needs to apply to only some jobs).

**To remove/disable a patch:** delete the file, or rename it out of the
`*.patch` glob (e.g. append `.obsolete-at-<version>` — real precedent
below, `14.7-bigint-missing-memory-include.patch.obsolete-at-14.9`) if
you want to keep the file and its history around without it being
applied. Simplest possible revert: `git rm patches/<name>.patch`.

**Generating a new patch**, from a real before/after: `diff -u
<upstream-file> <fixed-file> | sed 's|^--- <upstream-file>|--- a/<path/in/v8/tree>|; s|^+++ <fixed-file>|+++ b/<path/in/v8/tree>|'`
— or, with a real local `v8/` checkout already patched by hand, just
`git -C v8 diff -- <path>` and copy the output here directly (already in
the right `a/`/`b/` format). Test it actually applies before committing:
`git -C v8 apply --check patches/<name>.patch`.

## current

- **[`16.0-use-counter-skip-without-callback.patch`](16.0-use-counter-skip-without-callback.patch)**
  (2026-12-20; proven 2026-12-22). Builtins declared with Torque's `@incrementUseCounter` call `Runtime::kIncrementUseCounter` in C++
  on every call, even when the embedder registered no use-counter callback (lo, d8 and Node register none), in which
  case the call does nothing.
  - **Affected builtins:** `Promise.withResolvers`, `Promise.try`, `Promise.any`, Set methods, iterator helpers,
    `toSorted`, and about 40 in all.
  - **The change:** `CodeStubAssembler::IncrementUseCounter` checks the callback through a new `ExternalReference`
    (as `promise_hook_flags_address` does) and calls the runtime only when one is set. Torque emits it for the
    annotation. A unit test (`UseCountersTest.TorqueBuiltinUseCounters`) checks: no counting without a callback,
    and every call counted once one is registered (the callback is set-once, so there is no clearing case).
  - **Status:**
    - Applies cleanly to 16.0 (`f5349d9e6`) and to main (`99177362a`).
    - Compiles on all five CI platforms (run 50680410504, 2026-12-21).
    - macOS arm64 tests (2026-12-22, release+DCHECK): **all 23,186 pass** (unittests, mjsunit, test262 built-ins).
      The first run's only failure was the patch's own new test, which tried to clear the set-once callback; fixed.
    - Benchmark (M3 Max, ns per call, patched/base; three runs agree): `Promise.withResolvers` 0.79,
      `Promise.try` 0.66-0.67, `Set#union` 0.93, `toSorted` 0.94, iterator `map().toArray()` 0.93, control
      `Promise.resolve` 0.98-1.00.
    - Meant for upstream too.
  - **Why:** found profiling Node's Web Streams on lo: ~3% of a tee benchmark on arm64, via `Promise.withResolvers`
    per `read()`.
  - **Benchmark and tests on macOS:** `tools/use-counter-mac.js` (baseline and patched `d8`, V8's tests,
    `tools/bench-use-counters.js`).
  - **Ships in the 16.0 release (2027-01-05).** Retire it (rename to `.obsolete-at-<version>`) once upstream has an
    equivalent; tools/check-patches.js will flag it when it stops applying.

- **[`15.9-target-march.patch`](15.9-target-march.patch)** — adds a GN
  arg, `target_march`, that sets the oldest CPU the built library runs on.
  Chromium has no args.gn option for extra compiler flags: x64 always gets
  `-msse3` (`build/config/compiler_cpu_abi.gn`), and only ChromeOS can pick
  a CPU (`cros_target_cpu_arch`). The patch appends a generic version of
  that ChromeOS code to `build/config/compiler_cpu_abi.gn`: `-march=$target_march`
  (`/clang:-march=...` for clang-cl on Windows) on target toolchains whose
  `current_cpu` is `target_cpu`, so it reaches V8 and its third-party code
  (abseil, simdutf, highway). `args.{linux,win}.x64.gn` set
  `target_march="x86-64-v3"` (AVX2, BMI2, FMA: Haswell, Zen 1 and later);
  arm64 keeps Chromium's armv8-a / apple-m1 defaults. **Not mac x64:** CI
  builds it on an arm64 runner and its lo smoke test runs under Rosetta,
  where a v3 V8 made `lo eval "console.log('hello')"` exit 0 with no
  output (run 49039139179, cause unconfirmed; the sse3 V8 passed the same
  step). Not a priority platform, so it keeps Chromium's `-msse3`. In a native build,
  host tools (`mksnapshot`, `torque`) get the flag too and run on the build
  machine; every GitHub x64 runner has AVX2. The mac x64 cross build from
  arm64 builds `mksnapshot` with `clang_arm64_v8_x64`, which the
  `current_cpu` check excludes, so nothing runs under Rosetta. V8's JIT is
  unaffected: it picks CPU features at run time. Matches lo's own
  `CPUFLAGS` (repos/lo Makefile, `lib/build.js`, `build.cmd`). Checked
  against `build/` at `af992619fc48` (V8 15.9.128.52's DEPS): applies with
  `git apply`, and the result passes `gn format --dry-run`. Built on main
  (run 49039139179): linux x64/arm64, mac arm64 and windows x64 green, so
  clang-cl takes `/clang:-march=`; mac x64 failed as above. Lands with 16.0.

- **[`15.9-no-boringssl-sha256.patch.obsolete-at-16.0`](15.9-no-boringssl-sha256.patch.obsolete-at-16.0)**
  — keeps BoringSSL out of `libv8_monolith.a`. V8 15.9 (v8/v8
  `16b1ab066ca5`, "Reland: Use BoringSSL for SHA-256", 2026-11-05) replaced
  V8's own software SHA-256 (`src/utils/sha-256.cc`, used by `SHA256_hash`
  and the code cache's `SerializedCodeData::SourceHash`) with BoringSSL's
  hardware-accelerated one, adding `//third_party/boringssl` to
  `v8_base_without_compiler` (Node's OpenSSL instead under
  `build_with_node`). Upstream's reason is Chrome speed (Speedometer3
  Editor-CodeMirror −5.6% with `--code-cache-source-hash-sha256`). Since
  the monolith is a complete static library, every 15.9 build of ours
  carried all of BoringSSL (~1,170 `SSL_`/`BIO_`/`EVP_`/`CRYPTO_`
  functions), which collides or mixes with OpenSSL in anything that also
  links it (seen building Node against our library; `lo`'s `lib/libssl`
  binding links OpenSSL). Upstream kept the software implementation for
  ppc64/s390x/loong64 behind one macro, `V8_BORINGSSL_SHA256` in
  `src/utils/sha-256.h`, so this patch sets it to 0 everywhere and drops
  the dependency from `BUILD.gn`; `code-serializer.cc` needs no change (with
  the macro 0, `sha-256.h` declares V8's own `SHA256_Init`/`Update`/`Final`
  under the names it calls). Generated from 15.9's real `BUILD.gn` and
  `sha-256.h` (commit `4593f4dc`), `tools/check-patches.js` clean; the
  software `sha-256.cc` compiled standalone with the macro at 0 gives the
  FIPS 180-2 `"abc"` vector. Cost: SHA-256 in software (code-cache source
  hashing only). DEPS still fetches `third_party/boringssl`; nothing links
  it. **Retired at 16.0 (2026-12-13):** `check-patches.js 16.0` failed on
  both files because upstream already replaced the hard-coded macro with a GN
  arg, `v8_use_openssl` (`gni/v8.gni`; default on with `build_with_chromium`,
  `build_with_node` or `checkout_boringssl`, off on ppc64/s390x/loong64),
  which embedders can set false for the software SHA-256. We expected it at
  16.1 (first seen on node-v8 canary); it is already on `branch-heads/16.0`
  (16.0.141.21): `BUILD.gn` adds the BoringSSL/Node-OpenSSL dep and the
  `V8_USE_OPENSSL` define only `if (v8_use_openssl)`, `globals.h` defaults
  the define to 0, and `sha-256.cc` compiles its own implementation under
  `#if !V8_USE_OPENSSL`. All six `args.*.gn` now set
  `v8_use_openssl=false` instead (`args.mini.gni` inherits it). Details, including Node's gyp side and the
  `--code-cache-source-hash-sha256` flag (shipped, on by default):
  `/root/cloned/claude/V8.md` §15.

- **[`15.3-cfunctioninfo-has-receiver-kno.patch`](15.3-cfunctioninfo-has-receiver-kno.patch)**
  — not a bug fix like the others here, a real feature addition: adds
  `CFunctionInfo::HasReceiver` (`kYes`/`kNo`, defaulting to `kYes` —
  fully backward compatible, no behavior change for any existing fast-
  call user) so an embedder can register a plain C function pointer as a
  V8 Fast API Call target without V8 forcing a wasted JS-receiver
  parameter into it. Motivating case: `lo`'s own FFI/ABI dispatch calls
  free-standing C functions with no "object" concept at all — the
  receiver V8's Fast API Calls convention always prepends exists to
  support Blink/DOM-style wrapped-object method dispatch (see the
  worked example in `include/v8-fast-api-calls.h`'s own doc comment),
  which was never `lo`'s shape. Confirmed this isn't a novel idea:
  Node.js tried exactly this upstream
  ([nodejs/node#63140](https://github.com/nodejs/node/pull/63140),
  closed) before landing on a different approach for their own
  `--experimental-ffi`
  ([nodejs/node#63068](https://github.com/nodejs/node/pull/63068),
  merged) — runtime-JIT'd trampolines that strip the receiver in
  userland instead of patching V8. `lo` already has the equivalent
  JIT-trampoline machinery (`lib/asm.js`'s `compile_fastcall`/
  `compile_slowcall`, doing the identical register-shift-to-strip-
  receiver trick) — this patch is the alternative bet: pay a small,
  mechanical V8-side patch-maintenance cost instead of maintaining a
  full runtime code generator for the common numeric/pointer-only case.
  Adapted from #63140's real diff (touching `include/v8-fast-api-calls.h`,
  `src/api/api.cc`, `src/compiler/fast-api-calls.cc`,
  `src/compiler/js-call-reducer.cc`) — not copied verbatim, since #63140
  was written against a different, unstated V8 version; hand-adapted
  against this project's actual target (confirmed identical to
  `branch-heads/15.2`'s real source in every region this patch touches,
  fetched directly, not assumed) and verified with `git apply --check`
  against a fresh `branch-heads/15.3` checkout before adding here, plus
  `tools/check-patches.js 15.3` reporting it clean alongside the other
  current patches.
  **Not yet verified, real open questions**: (1) whether Maglev has its
  own independent fast-API-call lowering that would also need this
  change — this patch only touches `js-call-reducer.cc`, which is
  Turbofan's; (2) `ReduceFastApiCall`'s slow-path fallback arithmetic
  (`slow_arg_count`) was left unconditionally including a receiver slot,
  on the reasoning that the slow builtin call (`CallApiCallbackOptimizedXXX`)
  has its own separate calling convention unrelated to the fast
  signature's shape — a judgment call, not confirmed against real V8
  compiler behavior; (3) never compile-tested against a real V8 build —
  this sandbox can't build V8 itself, so this is verified only as "a
  clean, mechanical patch that applies to real source," not as "V8
  compiles and runs correctly with it." Needs a real build (via
  `tools/build-linux-local.js`/CI) before being trusted in production.
  **Update 2026-12-05** (read against `repos/lo/v8`, V8 15.x, and
  `branch-heads/15.9`/`main` headers):
  - **Compatibility with the official API.** Source-compatible: the new
    constructor parameter defaults to `kYes`, so every existing caller
    (V8's own `CFunctionInfoImpl` behind `CFunction::Make`/
    `CFunctionBuilder`, as Node and Blink use, or a direct construction)
    compiles unchanged, and all three compiler changes are guarded by
    `HasReceiverArg()`, so `kYes` signatures get the same TurboFan graph as
    unpatched V8. Not ABI-compatible: the constructor's mangled symbol
    changes (`repos/lo/runtime/lo.dynlist` exports the five-argument form)
    and the class gains `has_receiver_`, so code built against *unpatched*
    headers can't link against this repo's `libv8_monolith.a`. Our releases
    ship the patched headers (`include.tar.gz`), so the release as a set is
    consistent. Node builds its own V8 and is unaffected. Upstream still has
    no equivalent (15.9 and `main`: the four-argument constructor only).
  - **Open question (1) answered: Maglev needs no change.** Nothing under
    `src/maglev` reads `CFunctionInfo` or the fast-call overloads; TurboFan
    is the only tier that compiles fast calls, and `js-call-reducer.cc`
    covers it.
  - **Gap: wasm's fast-API import path assumes a receiver.**
    `src/wasm/module-instantiate.cc` (~line 281) checks arity as
    `info->ArgumentCount() - 1` and reads argument types from index 1, and
    `src/compiler/turboshaft/wasm-wrappers-inl.h` passes every
    `ArgumentCount()` argument. A `kNo` function imported into wasm with its
    real parameter list fails the arity check and falls back to the generic
    (slow) import call, which is safe. Only a wasm signature declared with
    one parameter too few would pass the check and then call C with its
    arguments shifted. Matters only if `lo`'s FFI `kHasReceiver=false`
    bindings are imported into wasm with `--wasm-unsafe-fast-api-wrapper`;
    the fix would be the same `HasReceiverArg()` guard in those two places.
- **[`14.8-template-h-cast-function-type-mismatch.patch`](14.8-template-h-cast-function-type-mismatch.patch)**
  — **regenerated for 14.9** (2026-08-22): `tools/check-patches.js`
  caught this one failing to apply too, in the same 14.9 check that found
  both obsolete patches above. Unlike those, this was a real context
  shift, not a fix that disappeared — confirmed via `git apply --check -C1`
  (reduced context) succeeding where the full-context check failed,
  a reliable signal for "same fix, context moved" vs. "fix no longer
  needed" (tested against all three real 14.9 failures this session,
  not assumed). Root cause: `branch-heads/14.9` inserted a new
  `V8_DEPRECATE_SOON(...)` annotation directly above each of the 4 call
  sites this patch touches, shifting their line numbers without changing
  the underlying cast-mismatch bug at all. Regenerated by applying the
  old patch with reduced context against fresh 14.9 source to derive the
  fixed file, then diffing that against pristine 14.9 to produce a new,
  full-context-clean patch — verified applying cleanly against a
  completely fresh `branch-heads/14.9` checkout before replacing the old
  file. Original 14.8 story below still describes the underlying bug and
  fix correctly, only the line numbers changed.
  `include/v8-template.h` at `branch-heads/14.8` has a real, live V1→V2
  callback-signature migration in progress (`TODO(crbug.com/348660658):
  cleanup once migration ... is done`). Its own compatibility shims
  (`NamedPropertyHandlerConfiguration`/`IndexedPropertyHandlerConfiguration`'s
  private `ConvertSetter`/`ConvertDefiner` helpers) convert between the
  old and new callback typedefs — which differ only in their
  `PropertyCallbackInfo<void>` vs `PropertyCallbackInfo<Boolean>`
  template argument — via a plain functional-style cast
  (`return NamedPropertySetterCallbackV2(value);`, 4 call sites: both
  `Named*` converters at lines 760/772, both mirrored `Indexed*`
  converters at lines 887/899). Real, confirmed build failure on
  `windows (x64)`'s real CI toolchain (`error: cast from
  'NamedPropertySetterCallback' ... to 'NamedPropertySetterCallbackV2'
  ... converts to incompatible function type
  [-Werror,-Wcast-function-type-mismatch]`) — this fires just from
  *including* `v8.h` (these are plain non-template static member
  functions, type-checked at class-definition time, not deferred to
  first use), so any embedder including V8's headers on a toolchain with
  this warning enabled hits it, not just `lo`. Confirmed empirically in
  this sandbox that neither a C-style/functional cast nor a *direct*
  `reinterpret_cast` between the two function-pointer types silences
  this specific warning — only routing through an intermediate `void*`
  does (`reinterpret_cast<NamedPropertySetterCallbackV2>(reinterpret_cast<void*>(value))`),
  the standard idiom for an intentional, ABI-safe function-pointer
  reinterpretation that this specific clang warning's heuristic doesn't
  otherwise recognize. Verified the isolated pattern compiles clean with
  `-Wcast-function-type-mismatch -Werror` before trusting it. Linux/Mac
  never reached this file in the same run (they died earlier on the two
  patches above) — worth watching whether they hit this same error too
  once those are pushed; not yet confirmed either way.

  **Regenerated again for 15.2** (2026-08-25): `tools/check-patches.js
  15.2` caught this one failing to apply again — `error: patch failed:
  include/v8-template.h:759`. Same shape of drift as the 14.9
  regeneration above, confirmed the same way: `git apply --check -C1`
  (reduced context) succeeded where the full-context check failed, and
  fetching `branch-heads/15.2`'s real `include/v8-template.h` directly
  showed the same 4 `ConvertSetter`/`ConvertDefiner` call sites still
  doing the identical bare functional-style cast
  (`return NamedPropertySetterCallbackV2(value);`, etc.) — upstream
  still hasn't fixed the underlying cast-mismatch bug itself, just kept
  shifting the surrounding lines (this time: a new
  `ConvertSetter(NamedPropertySetterCallbackV2 value) { return value; }`
  overload inserted just above the affected one, and the annotation
  above each site changed from `V8_DEPRECATE_SOON` to `V8_DEPRECATED` -
  a real, separate deprecation-tier bump, not something this patch needs
  to care about). Regenerated the same way as before: applied the old
  patch with reduced context against fresh 15.2 source to derive the
  fixed file, diffed that against a pristine, independently re-fetched
  copy of the same file to produce a new patch, and verified *that*
  applies cleanly with full context against yet another fresh
  `branch-heads/15.2` checkout (not just the same working copy already
  used to derive it) before replacing the old file - confirmed via
  `tools/check-patches.js 15.2` reporting both patches clean afterward.

## obsoleted

- **[`14.8-object-h-missing-nullptr-t.patch.obsolete-at-15.9`](14.8-object-h-missing-nullptr-t.patch.obsolete-at-15.9)**
  — **obsolete, renamed out of the `*.patch` glob at 15.9** (2026-12-04): it
  stopped applying against 15.9 (`4593f4dc`, 15.9.128.11) only because upstream
  added `#include <type_traits>` where the patch adds `<cstddef>`, but the fix
  itself had been redundant for a long time. Checked against each
  `branch-heads/*` copy of `include/v8-object.h` and `include/v8-template.h`:
  14.8 has 25 bare `nullptr_t` uses; from 14.9 every one is spelled
  `std::nullptr_t`; from 15.3 the `nullptr_t setter` overloads are gone
  entirely (0 uses of `nullptr_t` in either header at 15.3-15.9). The patch
  kept applying (an unused `using std::nullptr_t;`) through 15.8. Original
  entry, for history:
  — `include/v8-object.h` at `branch-heads/14.8` uses a bare `nullptr_t`
  (`AccessorNameGetterCallback getter, nullptr_t setter = nullptr` at
  line 408) with no `#include <cstddef>` anywhere in its own include
  chain — real, confirmed build failure on this project's clang+libc++
  toolchain (`error: unknown type name 'nullptr_t'; did you mean
  'std::nullptr_t'?`), not guessed: fetched the real
  `branch-heads/14.8` header directly and confirmed the missing include.
  `include/v8-template.h` hits the exact same error at ~15 more call
  sites — but it already has `#include <cstddef>` itself and still
  fails, because `<cstddef>` only guarantees `std::nullptr_t`, not an
  unqualified `::nullptr_t` in the global/`v8` namespace (some
  toolchains inject that as an extension, this one doesn't). Since
  `v8-template.h` includes `v8-object.h` first, fixing it there once
  covers both files rather than patching every call site individually:
  adds `#include <cstddef>` plus `using std::nullptr_t;` inside
  `namespace v8 { ... }`, right after the opening brace. Verified the
  fix compiles in isolation (a standalone `using std::nullptr_t;`
  translation unit) before trusting it; not yet confirmed against a
  real CI run.
- **[`14.7-bigint-missing-memory-include.patch.obsolete-at-14.9`](14.7-bigint-missing-memory-include.patch.obsolete-at-14.9)**
  — **obsolete, renamed out of the `*.patch` glob so it's no longer
  applied, kept for reference/history rather than deleted.**
  `src/bigint/bigint.h` at `branch-heads/14.7` was missing
  `#include <memory>` (uses `std::unique_ptr`/`std::make_unique_for_overwrite`
  without it) — real, confirmed build failure
  (`error: no template named 'unique_ptr' in namespace 'std'`), not
  guessed: diffed directly against V8 mainline, where the include exists
  (landed sometime after the 14.7 branch cut, not yet backported to that
  branch at the time). See `V8.md`'s 14.7 notes for the full story.
  Confirmed still needed at 14.8 (applied cleanly there). **The
  parking-lot note written for this patch called it exactly**: bumping
  to 14.9 (2026-08-22) broke it — real CI failure, all 5 platforms,
  `error: patch failed: src/bigint/bigint.h:10` / `patch does not
  apply` — and fetching `branch-heads/14.9`'s real `bigint.h` directly
  confirmed why: upstream added `#include <memory>` itself somewhere
  between 14.7 and 14.9, so the fix this patch was applying now already
  exists in V8's own source. Not a broken patch, a superseded one.
  Renamed rather than deleted so the history/reasoning stays discoverable
  if a much later V8 version ever regresses the same include again.
- **[`14.8-wasm-shuffle-reducer-value-or-braces.patch.obsolete-at-14.9`](14.8-wasm-shuffle-reducer-value-or-braces.patch.obsolete-at-14.9)**
  — **obsolete, renamed out of the `*.patch` glob, kept for reference.**
  `src/compiler/turboshaft/wasm-shuffle-reducer.cc:576` at
  `branch-heads/14.8` called `max.value_or({})` on a
  `std::optional<uint8_t>` — real, confirmed build failure on
  `mac (arm64)`'s real CI toolchain (Xcode 16.4 / macOS 15.5 SDK's
  libc++, so not specific to this project's own clang+libc++ setup
  either): `error: no matching member function for call to 'value_or'`,
  because `value_or(_Up&& __v)`'s forwarding-reference template
  parameter `_Up` can't be deduced from a bare `{}`. Fix:
  `max.value_or({})` → `max.value_or(0)`. **Confirmed still needed at
  14.8** (real CI run). Broke again at 14.9 (2026-08-22, `tools/check-patches.js`
  caught it locally before pushing — same run that found the bigint patch
  above also obsolete, and the template-h regeneration below) — checked
  the real `branch-heads/14.9` source directly: upstream independently
  fixed the exact same deduction problem, just spelled
  `max.value_or(uint8_t{0})` instead of our `max.value_or(0)`. Same
  outcome as the bigint patch: superseded, not broken, retired rather
  than regenerated.

## disproven

- **[`14.9-disable-safe-libcxx-windows-torque-offset-fix.patch.disproven`](14.9-disable-safe-libcxx-windows-torque-offset-fix.patch.disproven)**
  — **tried, disproven, parked** (2026-08-22) — renamed out of the
  `*.patch` glob like the obsolete ones above, but for a different
  reason: this isn't superseded by an upstream fix, it's a tested
  hypothesis that turned out to be wrong, kept because it may still be
  useful reference if a related libc++-on-Windows issue comes up later.
  Targeted the real,
  unresolved Windows Torque/`JSAtomicsMutex` bug documented in
  `PLAN.md` task 40: a `static_assert` in
  `gen/torque-generated/src/objects/js-atomics-synchronization-tq.cc`
  fails because Torque's own internally-computed field offset for
  `JSAtomicsMutex::owner_thread_id_` (40) doesn't match what the real
  compiler produces via `offsetof()` (36) — Windows-only, root-caused to
  upstream commit `756c6901c3` ("Port `AlwaysSharedSpaceJSObject`
  subtree to `HeapObjectLayout`"), no upstream fix on this branch.
  Windows is the *only* platform in this build matrix with
  `use_custom_libcxx=true` (confirmed: Linux's real compile flags don't
  even mention `_LIBCPP_HARDENING_MODE`, Windows's show
  `_LIBCPP_HARDENING_MODE_EXTENSIVE`), traced to
  `use_safe_libcxx = use_custom_libcxx && enable_safe_libcxx`
  (`build/config/compiler/BUILD.gn` in the pinned `chromium/src/build`
  DEPS) with `enable_safe_libcxx` hardcoded `true` in V8's own
  `build_overrides/build.gni:37`. Patch flipped it to `false` — pushed,
  watched a real CI run
  (https://github.com/just-js/v8/actions/runs/32551553356/job/96979028041):
  confirmed the patch applied and `_LIBCPP_HARDENING_MODE_NONE` really
  did take effect in the actual compile command, and the static
  assertion still failed with the exact same offsets (`40 == 36`).
  Clean negative result — libc++ hardening mode is not the cause.
  Reverted rather than kept as a harmless no-op, since it wasn't
  actually fixing anything. Next real lead: read Torque's own C++
  layout-computation source (`src/torque/`) directly, or find an
  existing upstream bug report for `756c6901c3` first.
- **[`14.9-remove-jsatomicsmutex-offset-backcompat-shim.patch.disproven`](14.9-remove-jsatomicsmutex-offset-backcompat-shim.patch.disproven)**
  — **tried, disproven, parked (2026-08-22)**, same treatment as the
  hardening-mode patch above. A real upstream fix, found and backported,
  not authored from scratch — but tested against real CI and it didn't
  help. Same task 40 bug as above (`branch-heads/14.9`
  Windows Torque `static_assert` failure). Checked V8 mainline's history
  for `src/objects/js-atomics-synchronization.h` past `756c6901c3`
  (nothing on `branch-heads/14.9` itself, but mainline has moved on) and
  found `6da197431106` ("[objects] Inline back-compat `Foo::kBarOffset`
  shims", same bug ID `42202654` as the original root-cause commit) — a
  ~180-file global refactor removing back-compat `static const int
  Foo::kBarOffset` shims left over from the `HeapObjectLayout` port,
  inlining `offsetof(Foo, bar_)` directly at each use site instead. Its
  own commit message explains our exact failure mode: those shims were
  `inline constexpr` symbols defined out-of-line (needed since
  `offsetof`/`sizeof` can't run on a still-incomplete type inside the
  class body) — a real C++ cross-translation-unit initialization-order
  subtlety that apparently only manifests under MSVC-mode compilation.
  Extracted and tested *only* the 2-file, ~30-line slice touching our
  classes (`js-atomics-synchronization.h`/`-inl.h`) rather than
  cherry-picking the full ~180-file commit — checked directly that the
  small slice applies cleanly with full context against a fresh
  `branch-heads/14.9` checkout (confirmed, not assumed) before deciding
  against the full cherry-pick, which would very likely conflict given
  how far `branch-heads/14.9` and mainline have diverged elsewhere over
  two months of separate development for the other ~178 unrelated files.
  **Real, open uncertainty**: our actual CI failure has *two* static
  assertions — `JSAtomicsMutex::kOwnerThreadIdOffset` (this patch
  directly addresses it) and `JSAtomicsCondition::kOptionalPaddingOffset`
  (checked directly: no C++-side shim exists for this one anywhere in
  the header or `-inl.h` — it's purely Torque-generated from the `.tq`
  file's `@if(TAGGED_SIZE_8_BYTES) optional_padding: uint32;` field, so
  this specific upstream commit doesn't touch it at all). Both fields
  are the first-and-only field in their respective subclasses, right
  after the same shared `JSSynchronizationPrimitive` base, and both show
  the identical 4-byte discrepancy (40 vs 36) — suggestive that both
  trace back to the same base-class offset computation and fixing one
  might transitively fix the other.

  **Tested against real CI, both predictions wrong**: pushed, watched
  the run
  (https://github.com/just-js/v8/actions/runs/32552556466/job/96981544753):
  patch applied correctly, and **both** static assertions still failed,
  byte-for-byte identical to before — including the exact one
  (`JSAtomicsMutex::kOwnerThreadIdOffset`) this patch's C++-side symbol
  removal directly targeted. Real, clarifying negative result: the
  `static_assert` lives *inside* Torque-generated code
  (`gen/torque-generated/.../js-atomics-synchronization-tq.cc`), and
  since the `.tq` source itself was untouched by the backported
  commit, removing the redundant C++ back-compat symbol never actually
  touched whatever Torque's own compiler independently computes for its
  side of the comparison. The upstream commit was a genuine fix for a
  *different* problem (cleanup of now-redundant symbols left over from
  the `HeapObjectLayout` port, for callers that used to need them) —
  not this static assertion's actual root cause. That root cause lives
  entirely inside Torque's own C++ compiler source (`src/torque/`),
  untouched by either hypothesis tried so far. Parked alongside the
  hardening-mode patch for the same reason: real, disproven lead, kept
  for reference.
