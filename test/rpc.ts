// A JSON-RPC 2.0 client for a child process that speaks it over stdio with
// Content-Length framing: the mapper, and TypeScript's language server.
//
// The framing is written here apart from the one in src/server.ts, so that a
// fault in that one is not repeated on this side and passed.

import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

type Child = ChildProcess & { stdin: Writable; stdout: Readable };

export interface RpcClient {
  /** Resolves with the whole response, which has a `result` or an `error`. */
  request(method: string, params: unknown): Promise<any>;
  notify(method: string, params: unknown): void;
}

/**
 * `answer` gives the result of a request that the child makes of the client.
 * Without it every such request is answered with `null`.
 */
export function rpcClient(
  child: Child,
  answer: (method: string, params: any) => unknown = () => null,
): RpcClient {
  const pending = new Map<
    number,
    { method: string; resolve: (response: any) => void; reject: (reason: Error) => void }
  >();
  let lastId = 0;
  /** Why no more responses will come, once that is so. */
  let ended: string | undefined;

  const send = (message: object) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };

  const end = (why: string) => {
    ended ??= why;
    for (const { method, reject } of pending.values())
      reject(new Error(`${method}: ${ended}, before it replied`));
    pending.clear();
  };
  child.on("error", (error) => end(`the process failed (${error.message})`));
  child.on("close", (code, signal) =>
    end(`the process exited with ${signal ? `signal ${signal}` : `code ${code}`}`),
  );
  // Writing to a process that is gone fails on the stream, not on the process.
  child.stdin.on("error", (error) => end(`its input closed (${error.message})`));

  const receive = (message: any) => {
    if (message.method !== undefined) {
      // A notification from the child has no id and needs no answer.
      if (message.id !== undefined)
        send({ id: message.id, result: answer(message.method, message.params) });
      return;
    }
    const waiting = pending.get(message.id);
    pending.delete(message.id);
    waiting?.resolve(message);
  };

  let received = Buffer.alloc(0);
  child.stdout.on("data", (chunk: Buffer) => {
    received = Buffer.concat([received, chunk]);
    for (;;) {
      const separator = received.indexOf("\r\n\r\n");
      if (separator === -1) return;
      const headers = received.subarray(0, separator).toString("ascii").split("\r\n");
      const length = headers
        .map((header) => header.split(":"))
        .find(([name]) => name?.trim().toLowerCase() === "content-length")?.[1];
      const bodyStart = separator + 4;
      const bodyEnd = bodyStart + Number(length);
      if (length === undefined || Number.isNaN(bodyEnd))
        return end(`it sent a message without a Content-Length (${headers.join(", ")})`);
      if (received.length < bodyEnd) return;
      const body = received.subarray(bodyStart, bodyEnd).toString("utf8");
      received = received.subarray(bodyEnd);
      receive(JSON.parse(body));
    }
  });

  return {
    request: (method, params) =>
      new Promise((resolve, reject) => {
        if (ended !== undefined) return reject(new Error(`${method}: ${ended}`));
        const id = ++lastId;
        pending.set(id, { method, resolve, reject });
        send({ id, method, params });
      }),
    notify: (method, params) => send({ method, params }),
  };
}
