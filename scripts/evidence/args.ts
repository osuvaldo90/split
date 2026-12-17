/** Command-line parsing for `npm run evidence`. Pure code. */

export interface EvidenceArgs {
  /** Scenario file path as given, or null for the default scenario. */
  scenario: string | null;
  out: string | null;
  compare: string | null;
  keepRunning: boolean;
  help: boolean;
}

export const USAGE = `Usage: npm run evidence -- [scenario.ts] [--out <dir>] [--compare <git-ref>] [--keep-running]

Seeds a sample bill on a local Convex backend and takes phone-size screenshots.

  scenario.ts         Scenario file (default: scripts/evidence/scenarios/default.ts)
  --out <dir>         Where to write PNGs and manifest.json (default: a new temp dir)
  --compare <ref>     Also run the scenario on <ref> in a git worktree and write
                      before-<name>.png (ref) / after-<name>.png (working tree)
  --keep-running      Leave the backend, Vite and the bill up until Ctrl-C
  -h, --help          Show this help`;

const VALUE_FLAGS = new Set(["--out", "--compare"]);

export function parseArgs(argv: string[]): EvidenceArgs {
  const args: EvidenceArgs = {
    scenario: null,
    out: null,
    compare: null,
    keepRunning: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inlineValue: string | undefined;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq !== -1) {
      inlineValue = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    if (VALUE_FLAGS.has(arg)) {
      const value = inlineValue ?? argv[++i];
      if (value === undefined || value === "" || value.startsWith("--")) {
        throw new Error(`${arg} needs a value`);
      }
      if (arg === "--out") args.out = value;
      else args.compare = value;
    } else if (arg === "--keep-running" && inlineValue === undefined) {
      args.keepRunning = true;
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option ${argv[i]}`);
    } else if (args.scenario === null) {
      args.scenario = arg;
    } else {
      throw new Error(
        `Only one scenario file can be given (got "${args.scenario}" and "${arg}")`,
      );
    }
  }
  return args;
}
