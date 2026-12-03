// tsc never removes stale output, so a deleted module would still be published.
import { rmSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
