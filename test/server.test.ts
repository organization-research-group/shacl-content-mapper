import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PREFIXES } from "./helpers.ts";
import { rpcClient } from "./rpc.ts";

test("speaks the content mapper protocol over stdio", async (t) => {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../src/server.ts", import.meta.url))],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  t.after(() => void child.kill());

  const { request } = rpcClient(child);

  const initialized = await request("initialize", { positionEncodings: ["utf-8", "utf-16"] });
  assert.deepEqual(initialized.result, { positionEncoding: "utf-16", diagnosticSource: "shacl" });

  const opened = await request("openProject", {
    configFileName: "",
    projectHandle: "p1",
    compilerOptions: {},
  });
  assert.deepEqual(opened.result, {});

  const transformed = await request("transform", {
    fileName: "/project/x.shapes.ttl",
    projectHandle: "p1",
    content: `${PREFIXES}ex:ThingShape a sh:NodeShape .\n`,
  });
  assert.equal(transformed.result.extension, ".ts");
  assert.match(transformed.result.text, /export interface ThingShape \{/);
  assert.equal(transformed.result.mappings.length, 2);

  assert.equal((await request("closeProject", { projectHandle: "p1" })).result, null);
  assert.equal((await request("nope", {})).error.code, -32601);

  child.stdin.end();
  await once(child, "exit");
});
