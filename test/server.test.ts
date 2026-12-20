import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("speaks the content mapper protocol over stdio", async (t) => {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../src/server.ts", import.meta.url))],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  t.after(() => void child.kill());

  let buffer = Buffer.alloc(0);
  const waiting: ((message: any) => void)[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const length = Number(
        /Content-Length: (\d+)/.exec(buffer.subarray(0, headerEnd).toString())![1],
      );
      if (buffer.length < headerEnd + 4 + length) return;
      waiting.shift()?.(
        JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8")),
      );
      buffer = buffer.subarray(headerEnd + 4 + length);
    }
  });
  let nextId = 1;
  const request = (method: string, params: unknown) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }));
    child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    child.stdin.write(body);
    return new Promise<any>((resolve) => waiting.push(resolve));
  };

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
    content: `@prefix sh: <http://www.w3.org/ns/shacl#> .\n<http://example.org/ThingShape> a sh:NodeShape .\n`,
  });
  assert.equal(transformed.result.extension, ".ts");
  assert.match(transformed.result.text, /export interface ThingShape \{/);
  assert.equal(transformed.result.mappings.length, 2);

  assert.equal((await request("closeProject", { projectHandle: "p1" })).result, null);
  assert.equal((await request("nope", {})).error.code, -32601);

  child.stdin.end();
  await once(child, "exit");
});
