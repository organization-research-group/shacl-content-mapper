#!/usr/bin/env node
// The TypeScript host sends JSON-RPC requests over stdio with Content-Length framing.

import type {
  InitializeResult,
  OpenProjectResult,
  PositionEncoding,
  TransformParams,
} from "./protocol.ts";
import { isShapesFile, transformShapes } from "./compile/transform.ts";

interface Request {
  id: string | number;
  method: string;
  params: unknown;
}

// JSON-RPC error codes.
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/** Protocol error with a JSON-RPC status code. Other exceptions become internal errors. */
class RequestError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const invalid = (message: string) => new RequestError(INVALID_PARAMS, message);

/** Check the params object before individual methods validate the fields they use. */
function fields(method: string, params: unknown): Record<string, unknown> {
  if (typeof params !== "object" || params === null || Array.isArray(params))
    throw invalid(`The params of ${method} are not an object`);
  return { ...params };
}

/** Reject initialization if the host and mapper share no position encoding. */
function offeredEncoding(params: unknown): PositionEncoding {
  const { positionEncodings } = fields("initialize", params);
  if (!Array.isArray(positionEncodings))
    throw invalid("positionEncodings of initialize is not an array");
  // JavaScript strings are UTF-16, so prefer it and convert otherwise.
  for (const known of ["utf-16", "utf-8"] as const)
    if (positionEncodings.includes(known)) return known;
  throw invalid("positionEncodings of initialize has neither utf-8 nor utf-16");
}

function transformParams(params: unknown): Pick<TransformParams, "fileName" | "content"> {
  const { fileName, content } = fields("transform", params);
  if (typeof fileName !== "string") throw invalid("fileName of transform is not a string");
  if (typeof content !== "string") throw invalid("content of transform is not a string");
  return { fileName, content };
}

let encoding: PositionEncoding = "utf-16";

function handle({ method, params }: Request): unknown {
  switch (method) {
    case "initialize":
      encoding = offeredEncoding(params);
      return { positionEncoding: encoding, diagnosticSource: "shacl" } satisfies InitializeResult;
    case "openProject":
      // Mapper options from tsconfig.json arrive here. None are defined yet.
      return {} satisfies OpenProjectResult;
    case "closeProject":
      return null;
    case "transform": {
      const { fileName, content } = transformParams(params);
      if (!isShapesFile(fileName)) throw invalid(`Not a .shapes.ttl file: ${fileName}`);
      return transformShapes(content, encoding);
    }
    default:
      throw new RequestError(METHOD_NOT_FOUND, `Method not found: ${method}`);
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
      const code = error instanceof RequestError ? error.code : INTERNAL_ERROR;
      send({ id: request.id, error: { code, message: String(error) } });
    }
  }
});
