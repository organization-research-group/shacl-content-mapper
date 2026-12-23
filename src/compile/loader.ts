// The Node.js module hook, so importing a .shapes.ttl file also works at
// runtime. A content mapper only covers type checking.

import { readFileSync } from "node:fs";
import type { LoadHookSync } from "node:module";
import { fileURLToPath } from "node:url";
import { isShapesFile, shapesModuleSource } from "./transform.ts";

// Resolved from here, so the importing project need not resolve it itself.
const runtime = new URL(
  import.meta.url.endsWith(".ts") ? "../runtime.ts" : "../runtime.js",
  import.meta.url,
).href;

export const load: LoadHookSync = (url, context, nextLoad) => {
  if (!isShapesFile(new URL(url).pathname)) return nextLoad(url, context);
  const content = readFileSync(fileURLToPath(url), "utf8");
  return { format: "module", shortCircuit: true, source: shapesModuleSource(content, runtime) };
};
