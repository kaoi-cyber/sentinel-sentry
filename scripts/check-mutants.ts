// Mutation score: are the property tests strong enough to catch real bugs?
// Plants each deliberate bug (see MUTATIONS in check-properties.ts) and runs the random
// property test with up to 3 seeds. Every planted bug must be caught.
// Needs the local chain (ganache on port 8547). Run: npm run check:mutants
import { spawnSync } from "node:child_process";
import path from "node:path";

const MUTANTS = ["frozen", "limit", "unfreeze", "daily"];
const SEEDS = [1, 2, 3];
const script = path.join(__dirname, "check-properties.ts");
let caught = 0;

for (const m of MUTANTS) {
  let ok = false;
  for (const seed of SEEDS) {
    const r = spawnSync("npx", ["tsx", script, "600", String(seed), `--mutant=${m}`], { encoding: "utf8" });
    const failLine = r.stdout.split("\n").find((l) => l.startsWith("FAIL"));
    if (r.status === 0 && failLine) {
      console.log(`CAUGHT  ${m.padEnd(9)} seed ${seed} · ${failLine.replace("FAIL  ", "")}`);
      ok = true;
      break;
    }
  }
  if (ok) caught++;
  else console.log(`MISSED  ${m.padEnd(9)} with seeds ${SEEDS.join(", ")}`);
}

console.log(`\nMutation score: ${caught}/${MUTANTS.length} planted bugs caught`);
process.exit(caught === MUTANTS.length ? 0 : 1);
