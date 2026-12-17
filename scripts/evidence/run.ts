/**
 * `npm run evidence`: seed a sample bill on a local backend and take
 * phone-size screenshots of it. See USAGE in args.ts and the example
 * scenarios in scenarios/.
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Browser } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";
import { parseArgs, USAGE } from "./args.ts";
import {
  captureShots,
  failedShots,
  launchBrowser,
  type ShotResult,
} from "./capture.ts";
import {
  DEFAULT_VIEWPORT,
  validateScenario,
  type Scenario,
} from "./scenario.ts";
import { errorMessage, seedBill, type SeededBill } from "./seed.ts";
import {
  createWorktree,
  currentCommit,
  getStack,
  onCleanup,
  resolveRef,
  runCleanups,
  type Stack,
} from "./servers.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const DEFAULT_SCENARIO = path.join(here, "scenarios", "default.ts");

function log(msg: string): void {
  console.log(`[evidence] ${msg}`);
}

/** npm runs scripts from the package root; resolve paths from where the user was. */
function fromUserCwd(p: string): string {
  return path.resolve(process.env.INIT_CWD ?? process.cwd(), p);
}

async function loadScenario(file: string): Promise<Scenario> {
  let mod: { default?: unknown };
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (err) {
    throw new Error(`Could not load scenario ${file}: ${errorMessage(err)}`);
  }
  const errors = validateScenario(mod.default);
  if (errors.length > 0) {
    throw new Error(
      `Invalid scenario ${file}:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
  }
  return mod.default as Scenario;
}

interface SideRecord {
  side: string | null;
  ref: string;
  commit: string;
  baseURL?: string;
  convexUrl?: string;
  reusedServers?: boolean;
  sessionCode?: string;
  sessionId?: string;
  participants?: Record<string, string>;
  error?: string;
}

async function runSide(opts: {
  browser: Browser;
  scenario: Scenario;
  side: string | null;
  treeRoot: string;
  ref: string;
  commit: string;
  workDir: string;
  outDir: string;
  keepRunning: boolean;
}): Promise<{
  record: SideRecord;
  shots: ShotResult[];
  stack?: Stack;
  bill?: SeededBill;
}> {
  const { scenario, side, treeRoot, keepRunning } = opts;
  const record: SideRecord = { side, ref: opts.ref, commit: opts.commit };
  let stack: Stack;
  try {
    stack = await getStack({
      treeRoot,
      workDir: opts.workDir,
      label: side ?? "current",
      allowReuse: treeRoot === repoRoot,
      log,
    });
  } catch (err) {
    record.error = `Could not start servers: ${errorMessage(err)}`;
    log(record.error);
    return { record, shots: failedShots(scenario, side, record.error) };
  }
  record.baseURL = stack.baseURL;
  record.convexUrl = stack.convexUrl;
  record.reusedServers = stack.reused;
  try {
    const client = new ConvexHttpClient(stack.convexUrl);
    let bill: SeededBill;
    try {
      bill = await seedBill(client, scenario.bill);
    } catch (err) {
      record.error = errorMessage(err);
      log(record.error);
      return { record, shots: failedShots(scenario, side, record.error) };
    }
    record.sessionCode = bill.code;
    record.sessionId = bill.sessionId;
    record.participants = bill.participants;
    log(
      `Seeded bill ${bill.code}${side ? ` (${side})` : ""}; taking screenshots:`,
    );
    const shots = await captureShots({
      browser: opts.browser,
      scenario,
      baseURL: stack.baseURL,
      bill,
      client,
      outDir: opts.outDir,
      side,
      log,
    });
    return { record, shots, stack, bill };
  } finally {
    if (!keepRunning) await stack.stop();
  }
}

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${errorMessage(err)}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  const scenarioFile = args.scenario
    ? fromUserCwd(args.scenario)
    : DEFAULT_SCENARIO;
  let scenario: Scenario;
  let compareSha: string | null = null;
  try {
    scenario = await loadScenario(scenarioFile);
    if (args.compare) compareSha = resolveRef(repoRoot, args.compare);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  const outDir = args.out
    ? fromUserCwd(args.out)
    : await mkdtemp(path.join(os.tmpdir(), "split-evidence-"));
  await mkdir(outDir, { recursive: true });
  const workDir = await mkdtemp(path.join(os.tmpdir(), "split-evidence-work-"));
  onCleanup(() => rm(workDir, { recursive: true, force: true }));

  const browser = await launchBrowser();
  onCleanup(() => browser.close());

  const sides: {
    side: string | null;
    treeRoot: string;
    ref: string;
    commit: string;
  }[] = [];
  const head = currentCommit(repoRoot);
  sides.push({
    side: compareSha ? "after" : null,
    treeRoot: repoRoot,
    ref: "working tree",
    commit: head,
  });
  if (compareSha) {
    log(`Creating worktree for ${args.compare} (${compareSha.slice(0, 8)})...`);
    sides.push({
      side: "before",
      treeRoot: await createWorktree(repoRoot, compareSha),
      ref: args.compare!,
      commit: compareSha,
    });
  }

  // Remove files an earlier run left under the same names, so a failed shot
  // never leaves a stale screenshot that looks current.
  for (const s of sides) {
    for (const shot of scenario.shots) {
      const stem = path.join(
        outDir,
        `${s.side ? `${s.side}-` : ""}${shot.name}`,
      );
      await rm(`${stem}.png`, { force: true });
      await rm(`${stem}.error.png`, { force: true });
    }
  }

  const records: SideRecord[] = [];
  const shots: ShotResult[] = [];
  const running: { side: string | null; stack: Stack; bill: SeededBill }[] = [];
  for (const s of sides) {
    const result = await runSide({
      ...s,
      browser,
      scenario,
      workDir,
      outDir,
      keepRunning: args.keepRunning,
    });
    records.push(result.record);
    shots.push(...result.shots);
    if (result.stack && result.bill) {
      running.push({ side: s.side, stack: result.stack, bill: result.bill });
    }
  }

  const failed = shots.filter((s) => s.status === "failed");
  const manifest = {
    scenario: scenarioFile,
    description: scenario.description ?? null,
    createdAt: new Date().toISOString(),
    viewport: { ...DEFAULT_VIEWPORT, ...scenario.viewport },
    runs: records,
    shots,
    failedCount: failed.length,
  };
  await writeFile(
    path.join(outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );

  log(
    `${shots.length - failed.length}/${shots.length} screenshots OK. Output: ${outDir}`,
  );
  for (const f of failed) log(`  failed: ${f.file}: ${f.error}`);

  if (args.keepRunning && running.length > 0) {
    await browser.close();
    for (const { side, stack, bill } of running) {
      log(
        `${side ? `[${side}] ` : ""}Bill ${bill.code}: ${stack.baseURL}/bill/${bill.code}/items (Convex ${stack.convexUrl})`,
      );
      log(
        `  To view as a participant, set localStorage split_session_${bill.code} to: ${JSON.stringify(bill.participants)}`,
      );
    }
    log(
      "Servers keep running. Press Ctrl-C to stop the ones this run started.",
    );
    setInterval(() => {}, 60_000); // Keep the process alive until Ctrl-C.
    await new Promise<never>(() => {});
  }
  return failed.length > 0 ? 1 : 0;
}

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    log(`${signal}: stopping...`);
    void runCleanups().finally(() => process.exit(130));
  });
}

main()
  .catch((err) => {
    // After Ctrl-C, errors from the servers being torn down are expected.
    if (!stopping) console.error(err);
    return 1;
  })
  .then(async (code) => {
    if (stopping) return; // The signal handler cleans up and exits.
    await runCleanups();
    process.exit(code);
  });
