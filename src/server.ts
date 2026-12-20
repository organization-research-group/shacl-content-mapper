#!/usr/bin/env node
// The mapper process: JSON-RPC 2.0 over stdio with Content-Length framing.
// The host sends requests and the mapper answers them; nothing else flows.

import type {
  InitializeParams,
  InitializeResult,
  OpenProjectResult,
  PositionEncoding,
  TransformParams,
} from "./protocol.ts";
import { transformShapes } from "./transform.ts";

interface Request {
  id: string | number;
  method: string;
  params: unknown;
}

let encoding: PositionEncoding = "utf-16";

function handle({ method, params }: Request): unknown {
  switch (method) {
    case "initialize":
      // JavaScript strings are UTF-16, so prefer it and convert otherwise.
      encoding = (params as InitializeParams).positionEncodings.includes("utf-16")
        ? "utf-16"
        : "utf-8";
      return { positionEncoding: encoding, diagnosticSource: "shacl" } satisfies InitializeResult;
    case "openProject":
      // Mapper options from tsconfig.json arrive here. None are defined yet.
      return {} satisfies OpenProjectResult;
    case "closeProject":
      return null;
    case "transform":
      return transformShapes((params as TransformParams).content, encoding);
    default:
      throw new Error(`Method not found: ${method}`);
  }
}

function send(message: object): void {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;
    const length = Number(
      /Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1],
    );
    const end = headerEnd + 4 + length;
    if (buffer.length < end) return;
    const request = JSON.parse(buffer.subarray(headerEnd + 4, end).toString()) as Request;
    buffer = buffer.subarray(end);
    try {
      send({ id: request.id, result: handle(request) });
    } catch (error) {
      send({ id: request.id, error: { code: -32601, message: String(error) } });
    }
  }
});
