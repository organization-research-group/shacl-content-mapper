import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PREFIXES } from "./helpers.ts";
import { rpcClient } from "./rpc.ts";

/** Starts the mapper process, which is stopped when the test ends. */
function start(t: test.TestContext) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../src/server.ts", import.meta.url))],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  t.after(() => void child.kill());
  return { child, ...rpcClient(child) };
}

const shapes = {
  fileName: "/project/x.shapes.ttl",
  projectHandle: "p1",
  content: `${PREFIXES}ex:ThingShape a sh:NodeShape .\n`,
};

test("speaks the content mapper protocol over stdio", async (t) => {
  const { child, request } = start(t);

  const initialized = await request("initialize", { positionEncodings: ["utf-8", "utf-16"] });
  assert.deepEqual(initialized.result, { positionEncoding: "utf-16", diagnosticSource: "shacl" });

  const opened = await request("openProject", {
    configFileName: "",
    projectHandle: "p1",
    compilerOptions: {},
  });
  assert.deepEqual(opened.result, {});

  const transformed = await request("transform", shapes);
  assert.equal(transformed.result.extension, ".ts");
  assert.match(transformed.result.text, /export interface ThingShape \{/);
  assert.equal(transformed.result.mappings.length, 2);

  assert.equal((await request("closeProject", { projectHandle: "p1" })).result, null);
  assert.equal((await request("nope", {})).error.code, -32601);

  child.stdin.end();
  await once(child, "exit");
});

test("a request that is refused or fails has the error code for its reason, and the next one is answered", async (t) => {
  const { request } = start(t);
  await request("initialize", { positionEncodings: ["utf-16"] });

  // Shapes nested deeper than the stack is a limit of the mapper. Nothing is wrong with the request.
  const depth = 20_000;
  const nested = `${"[ sh:path ex:p ; sh:property ".repeat(depth)}[ sh:path ex:p ]${" ]".repeat(depth)}`;
  const failed = await request("transform", {
    ...shapes,
    content: `${PREFIXES}ex:S a sh:NodeShape ; sh:property ${nested} .\n`,
  });
  assert.equal(failed.result, undefined);
  assert.equal(failed.error.code, -32603);
  assert.match(failed.error.message, /RangeError/);

  // Params that are not what the method takes are the request's fault, whatever is wrong with them.
  for (const [method, params, named] of [
    ["transform", { ...shapes, content: 42 }, /content/],
    ["transform", { ...shapes, content: undefined }, /content/],
    ["transform", { ...shapes, fileName: ["x.shapes.ttl"] }, /fileName/],
    ["transform", null, /params/],
    ["transform", "x.shapes.ttl", /params/],
    ["transform", [shapes], /params/],
    ["initialize", {}, /positionEncodings/],
    ["initialize", { positionEncodings: "utf-16" }, /positionEncodings/],
    // Offsets in an encoding the host did not offer would be read as another.
    ["initialize", { positionEncodings: [] }, /positionEncodings/],
    ["initialize", { positionEncodings: ["utf-32"] }, /positionEncodings/],
    ["initialize", { positionEncodings: [16, null, "UTF-16"] }, /positionEncodings/],
    ["initialize", undefined, /params/],
  ] as const) {
    const refused = await request(method, params);
    const sent = `${method} ${JSON.stringify(params)}`;
    assert.equal(refused.result, undefined, sent);
    assert.equal(refused.error.code, -32602, sent);
    assert.match(refused.error.message, named, sent);
  }
  // An encoding the mapper does not know is passed over, and the fields it does not read are not checked.
  assert.deepEqual(
    (await request("initialize", { positionEncodings: [16, "utf-32", "utf-8"], locale: 7 })).result,
    { positionEncoding: "utf-8", diagnosticSource: "shacl" },
  );
  assert.deepEqual((await request("initialize", { positionEncodings: ["utf-16"] })).result, {
    positionEncoding: "utf-16",
    diagnosticSource: "shacl",
  });
  assert.equal(
    (await request("transform", { fileName: shapes.fileName, content: shapes.content })).error,
    undefined,
  );

  // Turtle that does not parse is not a failure of the mapper: it is a diagnostic.
  const unparsed = await request("transform", { ...shapes, content: `${PREFIXES}ex:Thing a .` });
  assert.equal(unparsed.error, undefined);
  assert.equal(unparsed.result.diagnostics.length, 1);

  // Another kind of file is not guessed at. The request is what is wrong.
  for (const fileName of ["/project/x.ttl", "/project/shapes.ttl.bak", ""]) {
    const refused = await request("transform", { ...shapes, fileName });
    assert.equal(refused.result, undefined, fileName);
    assert.equal(refused.error.code, -32602, fileName);
  }
  assert.match(
    (await request("transform", { ...shapes, fileName: "x.ttl" })).error.message,
    /x\.ttl/,
  );

  assert.match((await request("transform", shapes)).result.text, /export interface ThingShape \{/);
  // Only a method that does not exist is reported as one.
  assert.equal((await request("nope", {})).error.code, -32601);
});
