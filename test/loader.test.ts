import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { shapesModuleSource } from "../src/transform.ts";

const shapes = readFileSync(new URL("./fixtures/small.shapes.ttl", import.meta.url), "utf8");

test("a shapes file becomes a module exporting one shape per named shape", () => {
  const source = shapesModuleSource(shapes, "shacl-content-mapper/runtime");
  assert.match(source, /^import \{ instantiate \} from "shacl-content-mapper\/runtime";/);
  assert.match(source, /^export const WidgetShape = shapes\["WidgetShape"\];$/m);
  assert.match(source, /^export const MakerShape = shapes\["MakerShape"\];$/m);
  assert.doesNotMatch(source, /"source":/);
});

test("a shapes file with a syntax error fails to load", () => {
  assert.throws(
    () => shapesModuleSource("<http://example.org/a> <http://example.org/b> .", "x"),
    SyntaxError,
  );
});

test("the module evaluates to working shape objects", async () => {
  const runtime = new URL("../src/runtime.ts", import.meta.url).href;
  const module = await import(
    `data:text/javascript,${encodeURIComponent(shapesModuleSource(shapes, runtime))}`
  );
  assert.deepEqual(module.MakerShape.targetClasses, ["http://example.org/Maker"]);
});
