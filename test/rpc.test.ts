import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { rpcClient } from "./rpc.ts";

const node = (script: string) =>
  spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "inherit"] });

test("a child that exits before replying fails the requests it leaves, each by its method", async () => {
  const { request } = rpcClient(node(`process.stdin.once("data", () => process.exit(3));`));
  const [first, second] = await Promise.allSettled([
    request("initialize", {}),
    request("open", {}),
  ]);
  assert.ok(first.status === "rejected" && second.status === "rejected");
  assert.match(
    first.reason.message,
    /^initialize: the process exited with code 3, before it replied$/,
  );
  assert.match(second.reason.message, /^open: the process exited with code 3/);
  // Nothing is left waiting, and nothing more is sent.
  await assert.rejects(
    request("transform", {}),
    /^Error: transform: the process exited with code 3$/,
  );
});

test("a command that cannot be started fails the request", async () => {
  const child = spawn("/nonexistent/mapper", [], { stdio: ["pipe", "pipe", "inherit"] });
  await assert.rejects(rpcClient(child).request("initialize", {}), /^Error: initialize: .*ENOENT/);
});

test("responses are matched by id, and a request from the child is answered", async () => {
  // Answers the first request only after the second, and asks a question of its own in between.
  const child = node(`
    const send = (message) => {
      const body = JSON.stringify({ jsonrpc: "2.0", ...message });
      process.stdout.write("content-length: " + Buffer.byteLength(body) + "\\r\\nX-Other: 1\\r\\n\\r\\n" + body);
    };
    let text = "";
    const seen = [];
    process.stdin.on("data", (chunk) => {
      text += chunk;
      for (let at; (at = text.indexOf("\\r\\n\\r\\n")) !== -1; ) {
        const length = Number(/Content-Length: (\\d+)/.exec(text)[1]);
        if (Buffer.byteLength(text.slice(at + 4)) < length) return;
        const body = Buffer.from(text.slice(at + 4)).subarray(0, length).toString();
        text = text.slice(at + 4 + body.length);
        const message = JSON.parse(body);
        if (message.method === "note") continue;
        if (message.method === undefined) {
          for (const each of seen.reverse()) send({ id: each.id, result: each.params + " " + message.result });
          continue;
        }
        seen.push(message);
        if (seen.length === 2) send({ id: "q1", method: "ask", params: "é" });
      }
    });`);
  const { request, notify } = rpcClient(child, (method, params) => `${method} ${params}`);
  notify("note", {});
  const [first, second] = await Promise.all([request("a", "one"), request("b", "two")]);
  assert.deepEqual([first.result, second.result], ["one ask é", "two ask é"]);
  child.kill();
});
