// Starts one posthogtap per scenario, so every scenario has its own capture folder.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(`${root}/node_modules/posthog-js/package.json`, "utf8")).version;
const out = process.env.CAPTURE_DIR ?? `${root}/captures`;

export interface Tap {
  /** What the app uses as api_host: the tap, or PH_HOST (a bridge whose upstream is the tap). */
  host: string;
  fault(f: { status?: number; hang?: boolean; count?: number; paths?: string[] }): Promise<void>;
  stop(): void;
}

export async function startTap(scenario: string, worker: number): Promise<Tap> {
  const port = Number(process.env.TAP_PORT ?? 4500) + worker;
  const dir = `${out}/web-posthog-js-${version}/${scenario}`;
  rmSync(dir, { recursive: true, force: true });
  const child: ChildProcess = spawn(`${root}/.build/posthogtap`, ["-listen", `127.0.0.1:${port}`, "-dir", dir, "-sink", "-asset-cache", `${root}/.build/assets`], { stdio: "ignore" });
  const self = `http://127.0.0.1:${port}`;
  const fault: Tap["fault"] = async (f) => void (await fetch(`${self}/__tap/fault`, { method: "POST", body: JSON.stringify(f) }));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`posthogtap exited with ${child.exitCode} (is port ${port} in use?)`);
    try {
      await fault({});
      break;
    } catch (e) {
      if (i > 50) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return { host: process.env.PH_HOST ?? self, fault, stop: () => void child.kill() };
}
