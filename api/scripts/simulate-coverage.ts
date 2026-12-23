// Usage (from api/): npx ts-node scripts/simulate-coverage.ts [reps]
// Measures, against a known ground truth, how often each 95% interval covers the true population difference,
// and how often the "better/worse" verdict fires when there is truly no difference (shift = 0).
import { SPARSE_WORLD, VERY_SPARSE_WORLD, simulate } from '../test/sim';

const reps = Number(process.argv[2] ?? 1000);
const f = (x: number) => x.toFixed(3).padStart(7);
console.log(`reps=${reps}, B=1000 bootstrap draws per interval, fixed seed. Coverage target: 0.95\n`);
console.log('  T   N  truth |        coverage of the true difference         |    mean CI width    | verdict fires    | power');
console.log('               | pct-raw  EXPANDED  two-stage  paired-t           | pct-raw  EXPANDED   | better/worse any |');
for (const [T, N, shift] of [[10, 3, 0], [29, 3, 0], [29, 5, 0], [29, 10, 0], [10, 5, 0.6], [29, 3, 0.6], [29, 5, 0.6], [29, 10, 0.6]] as const) {
  const r = simulate({ T, N, shift, reps, B: 1000 });
  console.log(`${String(T).padStart(3)} ${String(N).padStart(3)} ${f(r.truth)} | ${f(r.coverRaw)} ${f(r.coverTasks)}   ${f(r.coverBoth)}  ${f(r.coverT)}            | ${f(r.widthRaw)} ${f(r.widthTasks)}    | ${f(r.falseCall)} ${f(r.falseCallAny)} | ${f(r.power)}`);
}

console.log('\nSPARSE world: 70% of tasks saturated (p=0.98 or 0.02 for both configs), the effect lives on the other 30%');
console.log('  T   N  truth |        coverage of the true difference         |    mean CI width    | verdict fires    | power');
for (const [T, N, shift] of [[29, 5, 0], [29, 5, 1.5], [29, 5, 3], [60, 5, 0], [60, 5, 1.5]] as const) {
  const r = simulate({ T, N, shift, reps, B: 1000, world: SPARSE_WORLD });
  console.log(`${String(T).padStart(3)} ${String(N).padStart(3)} ${f(r.truth)} | ${f(r.coverRaw)} ${f(r.coverTasks)}   ${f(r.coverBoth)}  ${f(r.coverT)}            | ${f(r.widthRaw)} ${f(r.widthTasks)}    | ${f(r.falseCall)} ${f(r.falseCallAny)} | ${f(r.power)}`);
}

console.log('\nVERY SPARSE world: 90% of tasks saturated with p=0.999, so many experiments observe NO per-task difference at all');
console.log('  T   N  truth |        coverage of the true difference         |    mean CI width    | verdict fires    | power');
for (const [T, N, shift] of [[29, 5, 0], [29, 5, 1.5], [29, 5, 3]] as const) {
  const r = simulate({ T, N, shift, reps, B: 1000, world: VERY_SPARSE_WORLD });
  console.log(`(experiments with every per-task difference exactly 0: ${(r.allZero * 100).toFixed(0)}%)`);
  console.log(`${String(T).padStart(3)} ${String(N).padStart(3)} ${f(r.truth)} | ${f(r.coverRaw)} ${f(r.coverTasks)}   ${f(r.coverBoth)}  ${f(r.coverT)}            | ${f(r.widthRaw)} ${f(r.widthTasks)}    | ${f(r.falseCall)} ${f(r.falseCallAny)} | ${f(r.power)}`);
}
