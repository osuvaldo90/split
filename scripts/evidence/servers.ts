/**
 * Starts (or reuses) the local Convex backend and Vite for one source tree,
 * and manages the git worktree used by --compare. Everything started here is
 * registered with `onCleanup`, so it is stopped on success, error or Ctrl-C;
 * servers this script did not start are never touched.
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { cp, mkdir, rm, symlink } from "node:fs/promises";
import net from "node:net";
import path from "node:path";

export interface Stack {
  baseURL: string;
  convexUrl: string;
  /** True when an already running Vite + backend was reused. */
  reused: boolean;
  stop: () => Promise<void>;
}

type Cleanup = () => Promise<void> | void;
const cleanups: Cleanup[] = [];

/** Registers a cleanup step; returns a function that runs it early. */
export function onCleanup(fn: Cleanup): () => Promise<void> {
  cleanups.push(fn);
  return async () => {
    const i = cleanups.indexOf(fn);
    if (i !== -1) {
      cleanups.splice(i, 1);
      await fn();
    }
  };
}

/** Runs every registered cleanup step, newest first. */
export async function runCleanups(): Promise<void> {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch (err) {
      console.error(`[evidence] cleanup failed: ${String(err)}`);
    }
  }
}

async function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });
}

export async function findFreePort(start: number): Promise<number> {
  for (let port = start; port < start + 200; port++) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free port found from ${start}`);
}

async function fetchText(
  url: string,
  timeoutMs = 3000,
): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/**
 * Finds a Vite dev server already serving this tree (default port 5173) and
 * the Convex URL it was started with, so the bill is seeded where that page
 * reads from. Vite only serves /@fs/<tree>/... when its root contains the
 * tree, which rules out servers for other checkouts.
 */
export async function findRunningStack(
  treeRoot: string,
  baseURL = "http://localhost:5173",
): Promise<{ baseURL: string; convexUrl: string } | null> {
  const main = await fetchText(`${baseURL}/@fs${treeRoot}/src/main.tsx`);
  if (main === null) return null;
  const match = main.match(/"VITE_CONVEX_URL":\s*"([^"]+)"/);
  if (!match) return null;
  const convexUrl = match[1];
  if ((await fetchText(`${convexUrl}/version`)) === null) return null;
  return { baseURL, convexUrl };
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    process.kill(-child.pid!, signal);
  } catch {
    // Already gone.
  }
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  killGroup(child, "SIGTERM");
  const timer = setTimeout(() => killGroup(child, "SIGKILL"), 10_000);
  await exited;
  clearTimeout(timer);
}

// Variables that would point `convex dev` at a cloud or self-hosted
// deployment instead of a fresh anonymous local one.
const CONVEX_TARGET_VARS = [
  "CONVEX_DEPLOYMENT",
  "CONVEX_DEPLOY_KEY",
  "CONVEX_SELF_HOSTED_URL",
  "CONVEX_SELF_HOSTED_ADMIN_KEY",
  "CONVEX_URL",
];

/**
 * Starts a fresh anonymous local Convex backend with this tree's functions
 * deployed. It runs from a scratch project dir (symlinks to the tree's
 * `convex/` and `node_modules`) so it never touches the tree's .env.local,
 * and keeps watching, so edits redeploy while --keep-running.
 */
export async function startConvex(
  treeRoot: string,
  workDir: string,
  label: string,
): Promise<{ url: string; stop: () => Promise<void> }> {
  const projectDir = path.join(workDir, `convex-${label}`);
  await mkdir(projectDir, { recursive: true });
  await symlink(path.join(treeRoot, "convex"), path.join(projectDir, "convex"));
  await symlink(
    path.join(treeRoot, "node_modules"),
    path.join(projectDir, "node_modules"),
  );
  await cp(
    path.join(treeRoot, "package.json"),
    path.join(projectDir, "package.json"),
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CONVEX_AGENT_MODE: "anonymous",
  };
  for (const name of CONVEX_TARGET_VARS) delete env[name];

  const logPath = path.join(workDir, `convex-${label}.log`);
  const log = createWriteStream(logPath);
  const child = spawn(
    process.execPath,
    [
      path.join(treeRoot, "node_modules", "convex", "bin", "main.js"),
      "dev",
      "--typecheck",
      "disable",
      "--codegen",
      "disable",
      "--tail-logs",
      "disable",
    ],
    { cwd: projectDir, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  const stop = onCleanup(async () => {
    await stopChild(child);
    log.end();
  });

  let output = "";
  const ready = new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      log.write(chunk);
      output += chunk.toString();
      if (output.includes("Convex functions ready!")) resolve();
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.once("exit", (code) =>
      reject(new Error(`convex dev exited (code ${code}) before it was ready`)),
    );
    setTimeout(
      () => reject(new Error("convex dev was not ready after 180s")),
      180_000,
    ).unref();
  });
  try {
    await ready;
  } catch (err) {
    await stop();
    const tail = output.trim().split("\n").slice(-15).join("\n");
    throw new Error(
      `${(err as Error).message}. Last output (full log: ${logPath}):\n${tail}`,
    );
  }

  const envLocal = readFileSync(path.join(projectDir, ".env.local"), "utf8");
  const url = envLocal.match(/^VITE_CONVEX_URL=(.+)$/m)?.[1]?.trim();
  if (!url) {
    await stop();
    throw new Error(`convex dev did not write VITE_CONVEX_URL (${projectDir})`);
  }
  return { url, stop };
}

/** Starts Vite in this process for the tree, pointed at `convexUrl`. */
export async function startVite(
  treeRoot: string,
  convexUrl: string,
  workDir: string,
  label: string,
  port: number,
): Promise<{ baseURL: string; stop: () => Promise<void> }> {
  const { createServer } = await import("vite");
  const envDir = path.join(workDir, `env-${label}`);
  await mkdir(envDir, { recursive: true });
  // Vite gives process.env priority over .env files; envDir is empty so the
  // tree's own .env.local (maybe a cloud deployment) is not read either.
  process.env.VITE_CONVEX_URL = convexUrl;
  const configFile = path.join(treeRoot, "vite.config.ts");
  const server = await createServer({
    root: treeRoot,
    configFile: existsSync(configFile) ? configFile : false,
    envDir,
    // Separate dep cache per label, so a --compare worktree never rewrites
    // the cache of a dev server the user is running.
    cacheDir: path.join(treeRoot, "node_modules", ".vite-evidence", label),
    logLevel: "warn",
    clearScreen: false,
    server: { host: "127.0.0.1", port, strictPort: true },
  });
  await server.listen();
  const stop = onCleanup(() => server.close());
  return { baseURL: `http://127.0.0.1:${port}`, stop };
}

/**
 * Reuses a running Vite + backend for the main tree when there is one,
 * otherwise starts both.
 */
export async function getStack(opts: {
  treeRoot: string;
  workDir: string;
  label: string;
  allowReuse: boolean;
  log: (msg: string) => void;
}): Promise<Stack> {
  const { treeRoot, workDir, label, allowReuse, log } = opts;
  if (allowReuse) {
    const running = await findRunningStack(treeRoot);
    if (running) {
      log(
        `Reusing Vite at ${running.baseURL} (Convex ${running.convexUrl}); it is left running.`,
      );
      return { ...running, reused: true, stop: async () => {} };
    }
  }
  log(`Starting local Convex backend for ${label}...`);
  const convex = await startConvex(treeRoot, workDir, label);
  log(`Convex ready at ${convex.url}. Starting Vite...`);
  try {
    const port = await findFreePort(5173);
    const vite = await startVite(treeRoot, convex.url, workDir, label, port);
    log(`Vite ready at ${vite.baseURL}`);
    return {
      baseURL: vite.baseURL,
      convexUrl: convex.url,
      reused: false,
      stop: async () => {
        await vite.stop();
        await convex.stop();
      },
    };
  } catch (err) {
    await convex.stop();
    throw err;
  }
}

function git(repoRoot: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Resolves a ref to a commit SHA, or throws a readable error. */
export function resolveRef(repoRoot: string, ref: string): string {
  try {
    return git(repoRoot, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${ref}^{commit}`,
    ]);
  } catch {
    throw new Error(`--compare: "${ref}" is not a commit in this repository`);
  }
}

export function currentCommit(repoRoot: string): string {
  return git(repoRoot, ["rev-parse", "HEAD"]);
}

/**
 * Checks out `sha` in a detached worktree under .claude/worktrees/ (gitignored)
 * with the main tree's node_modules linked in. Removed at cleanup.
 */
export async function createWorktree(
  repoRoot: string,
  sha: string,
): Promise<string> {
  const dir = path.join(
    repoRoot,
    ".claude",
    "worktrees",
    `evidence-${sha.slice(0, 8)}-${process.pid}`,
  );
  git(repoRoot, ["worktree", "add", "--detach", dir, sha]);
  onCleanup(async () => {
    try {
      git(repoRoot, ["worktree", "remove", "--force", dir]);
    } catch {
      await rm(dir, { recursive: true, force: true });
      git(repoRoot, ["worktree", "prune"]);
    }
  });
  await symlink(
    path.join(repoRoot, "node_modules"),
    path.join(dir, "node_modules"),
  );
  return dir;
}
