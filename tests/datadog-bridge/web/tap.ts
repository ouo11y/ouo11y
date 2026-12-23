// Starts one datadogtap per scenario, so every scenario has its own capture folder.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(`${root}/node_modules/@datadog/browser-rum/package.json`, "utf8")).version;
const out = process.env.CAPTURE_DIR ?? `${root}/captures`;
// The bridge under test (README "Through a bridge"); its upstream is the tap on TAP_PORT.
const bridge = process.env.BRIDGE_URL;
const frontPort = Number(process.env.FRONT_PORT ?? 4590);

export interface Tap {
  /** What the app uses as proxy: the tap, or with BRIDGE_URL a second tap in front of the bridge. */
  host: string;
  fault(f: { status?: number; hang?: boolean; count?: number; paths?: string[] }): Promise<void>;
  /** The fake intake stops listening, then comes back and goes on in the same folder. */
  down(): Promise<void>;
  up(): Promise<void>;
  stop(): void;
}

async function listen(port: number, dir: string, mode: string[]): Promise<ChildProcess> {
  const child = spawn(`${root}/.build/datadogtap`, ["-listen", `127.0.0.1:${port}`, "-dir", dir, ...mode], { stdio: "ignore" });
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`datadogtap exited with ${child.exitCode} (is port ${port} in use?)`);
    try {
      await fetch(`http://127.0.0.1:${port}/__tap/fault`, { method: "POST", body: "{}" });
      return child;
    } catch (e) {
      if (i > 50) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
const exit = (child: ChildProcess) => new Promise<void>((done) => {
  child.once("exit", () => done());
  child.kill();
});

export async function startTap(scenario: string, worker: number): Promise<Tap> {
  const port = Number(process.env.TAP_PORT ?? 4600) + worker;
  const folder = `web-browser-sdk-${version}/${scenario}`;
  const sink = ["-sink"];
  rmSync(`${out}/${folder}`, { recursive: true, force: true });
  let intake = await listen(port, `${out}/${folder}`, sink);
  let front: ChildProcess | undefined;
  if (bridge) {
    rmSync(`${out}/sdk-side/${folder}`, { recursive: true, force: true });
    front = await listen(frontPort, `${out}/sdk-side/${folder}`, ["-forward", bridge]);
  }
  return {
    host: `http://127.0.0.1:${bridge ? frontPort : port}`,
    fault: async (f) => void (await fetch(`http://127.0.0.1:${port}/__tap/fault`, { method: "POST", body: JSON.stringify(f) })),
    down: () => exit(intake),
    up: async () => void (intake = await listen(port, `${out}/${folder}`, sink)),
    stop: () => {
      front?.kill();
      intake.kill();
    },
  };
}
