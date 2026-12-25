// Builds collector/tools/datadogtap into .build/datadogtap.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const out = fileURLToPath(new URL("../.build/datadogtap", import.meta.url));
const cwd = fileURLToPath(new URL("../../../collector/tools/datadogtap", import.meta.url));
execFileSync("go", ["build", "-o", out, "."], { cwd, stdio: "inherit" });
