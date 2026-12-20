// micro-benchmark of builtins declared with Torque's @incrementUseCounter, which make a runtime call into C++ on every
// call to bump a use counter, even when the embedder registered no callback (d8, node and lo register none). Compare a
// d8 built with and without patches/16.0-use-counter-skip-without-callback.patch (tools/use-counter-mac.js does both):
//   build/d8.base tools/bench-use-counters.js     (also: node tools/bench-use-counters.js, lo $PWD/tools/bench-use-counters.js)
// Prints ns per call for each case, best of ROUNDS rounds. One process per build; run each build a few times.
const log = globalThis.print || (s => console.log(s))
const now = globalThis.performance ? () => performance.now() : () => Number(lo.hrtime()) / 1e6
const ROUNDS = 7
let sink = 0

const cases = [
  // the case found in Node's Web Streams: one Promise.withResolvers() per read() that waits
  ['Promise.withResolvers()', 5_000_000, n => { for (let i = 0; i < n; i++) sink ^= Promise.withResolvers() === null }],
  ['Promise.try(f)', 2_000_000, n => { const f = () => 1; for (let i = 0; i < n; i++) sink ^= Promise.try(f) === null }],
  ['Set#union (2 x 2 elements)', 2_000_000, n => {
    const a = new Set([1, 2]), b = new Set([2, 3]); for (let i = 0; i < n; i++) sink += a.union(b).size
  }],
  ['Array#toSorted (4 elements)', 2_000_000, n => { const a = [3, 1, 4, 2]; for (let i = 0; i < n; i++) sink += a.toSorted()[0] }],
  ['Iterator#map().toArray() (3)', 1_000_000, n => {
    const a = [1, 2, 3], f = x => x + 1; for (let i = 0; i < n; i++) sink += a.values().map(f).toArray().length
  }],
  // control: a builtin without the annotation, which neither build should change
  ['Promise.resolve(1) (control)', 5_000_000, n => { for (let i = 0; i < n; i++) sink ^= Promise.resolve(1) === null }],
]

for (const [name, n, fn] of cases) {
  fn(n / 10) // warm-up: let the loop tier up before timing
  let best = Infinity
  for (let r = 0; r < ROUNDS; r++) {
    const t0 = now()
    fn(n)
    best = Math.min(best, now() - t0)
  }
  log(`${name.padEnd(32)} ${(best * 1e6 / n).toFixed(1).padStart(7)} ns/call`)
}
if (sink === 0.5) log('') // keep sink alive
