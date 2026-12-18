// Builds collector/tools/posthogtap into .build/posthogtap.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const out = fileURLToPath(new URL("../.build/posthogtap", import.meta.url));
const cwd = fileURLToPath(new URL("../../../collector/tools/posthogtap", import.meta.url));
execFileSync("go", ["build", "-o", out, "."], { cwd, stdio: "inherit" });
