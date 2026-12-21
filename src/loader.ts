// Node.js module hooks, so `import { BookShape } from "./x.shapes.ttl"` also
// works at runtime. A content mapper only covers type checking.

import { readFile } from "node:fs/promises";
import type { LoadHook } from "node:module";
import { fileURLToPath } from "node:url";
import { isShapesFile, shapesModuleSource } from "./compile/transform.ts";

// Resolved from here, so the importing project need not resolve it itself.
const runtime = new URL(
  import.meta.url.endsWith(".ts") ? "./runtime.ts" : "./runtime.js",
  import.meta.url,
).href;

export const load: LoadHook = async (url, context, nextLoad) => {
  if (!isShapesFile(new URL(url).pathname)) return nextLoad(url, context);
  const content = await readFile(fileURLToPath(url), "utf8");
  return { format: "module", shortCircuit: true, source: shapesModuleSource(content, runtime) };
};
