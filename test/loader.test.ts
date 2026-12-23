import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "../src/compile/loader.ts";
import { SchemaError } from "../src/compile/declarations.ts";
import { ShapeError } from "../src/runtime.ts";
import { shapesModuleSource } from "../src/compile/transform.ts";
import { data, PREFIXES } from "./helpers.ts";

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

test("a shapes file with a count that is not one fails to load, before any data is mapped", () => {
  const source = `${PREFIXES}ex:S a sh:NodeShape ;\n  sh:property [ sh:path ex:p ; sh:minCount "few" ] .`;
  assert.throws(
    () => shapesModuleSource(source, "x"),
    (error) => {
      assert.ok(error instanceof SchemaError);
      // A fault of the shapes, so not what a node that does not fit raises.
      assert.ok(!(error instanceof ShapeError));
      assert.equal(error.message, `sh:minCount "few" is not a non-negative integer (line 7)`);
      return true;
    },
  );
});

test("the module evaluates to working shape objects", async () => {
  const runtime = new URL("../src/runtime.ts", import.meta.url).href;
  const module = await import(
    `data:text/javascript,${encodeURIComponent(shapesModuleSource(shapes, runtime))}`
  );
  assert.deepEqual(module.MakerShape.targetClasses, ["http://example.org/Maker"]);

  const store = data(`ex:ada a ex:Maker ; ex:name "Ada" . ex:anon a ex:Maker .`);
  const { MakerShape } = module;
  assert.equal(MakerShape.from(store, "http://example.org/ada").fullName, "Ada");
  assert.throws(
    () => MakerShape.all(store),
    /MakerShape\.fullName of <http:\/\/example\.org\/anon>/,
  );
  assert.equal(MakerShape.safeFrom(store, "http://example.org/ada").value.fullName, "Ada");
  assert.equal(MakerShape.safeFrom(store, "http://example.org/anon").success, false);
  const { values, errors } = MakerShape.safeAll(store);
  assert.deepEqual(
    values.map((maker: { fullName: string }) => maker.fullName),
    ["Ada"],
  );
  assert.deepEqual(
    errors.map((error: Error) => error.name),
    ["ShapeError"],
  );
});

test("a file with another extension is left to the next loader", () => {
  const context = { format: undefined, conditions: [], importAttributes: {} };
  for (const url of ["file:///project/data.ttl", "file:///project/x.shapes.ttl.js"]) {
    const next = { format: "module", source: url };
    assert.equal(
      load(url, context, () => next),
      next,
    );
  }
});
