#!/usr/bin/env node
// The mapper process: JSON-RPC 2.0 over stdio with Content-Length framing.
// The host sends requests and the mapper answers them; nothing else flows.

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

/**
 * A request that is refused, with the code that says why. Anything else
 * thrown is a fault of the mapper: an internal error.
 */
class RequestError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const invalid = (message: string) => new RequestError(INVALID_PARAMS, message);

/** The params of a request as an object. What its fields hold is still to be checked. */
function fields(method: string, params: unknown): Record<string, unknown> {
  if (typeof params !== "object" || params === null || Array.isArray(params))
    throw invalid(`The params of ${method} are not an object`);
  return { ...params };
}

// The params are whatever the host sent. Each method checks the fields it reads, and no others.

/**
 * The encoding to give positions in, of those that `initialize` offers.
 * With none that this mapper knows there is no answer: positions in an
 * encoding the host did not offer would be read as another.
 */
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
      // The host only sends files with a claimed extension, so another one is a mistake in the request.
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
