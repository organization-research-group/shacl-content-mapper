// Load `.shapes.ttl` files as ES modules at runtime.

import { readFileSync } from "node:fs";
import type { LoadHookSync } from "node:module";
import { fileURLToPath } from "node:url";
import { isShapesFile, shapesModuleSource } from "./transform.ts";

// Resolve the runtime relative to the loader so both come from the same installation.
const runtime = new URL(
  import.meta.url.endsWith(".ts") ? "../runtime.ts" : "../runtime.js",
  import.meta.url,
).href;

export const load: LoadHookSync = (url, context, nextLoad) => {
  if (!isShapesFile(new URL(url).pathname)) return nextLoad(url, context);
  const content = readFileSync(fileURLToPath(url), "utf8");
  return { format: "module", shortCircuit: true, source: shapesModuleSource(content, runtime) };
};
