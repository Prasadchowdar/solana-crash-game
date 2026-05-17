/**
 * Runs the smoke test N times and prints a summary so you can see
 * the win/loss distribution actually matches the configured probabilities.
 */
import { execSync } from "child_process";

const N = Number(process.argv[2] ?? 5);
const results: { won: boolean; line: string }[] = [];

for (let i = 1; i <= N; i++) {
  console.log(`\n=== Game ${i}/${N} ===`);
  const out = execSync(
    `npx ts-node --transpile-only scripts/smokeTest.ts`,
    { cwd: __dirname + "/..", encoding: "utf-8" },
  );
  process.stdout.write(out);
  const won =
    /CASHOUT at step/.test(out) || /Game ended: WON/.test(out);
  const summary =
    out
      .split("\n")
      .filter((l) => /(CLIMB|CASHOUT|Game ended|Player final balance)/.test(l))
      .join(" | ");
  results.push({ won, line: summary });
}

console.log(`\n\n=== Summary ===`);
const wins = results.filter((r) => r.won).length;
const losses = N - wins;
console.log(`Wins: ${wins}/${N}  Losses: ${losses}/${N}`);
