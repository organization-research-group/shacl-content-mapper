// The parts of the content mapper protocol this mapper uses. The full
// description is node_modules/@typescript/native/schemas/contentmapper.schema.json.

export type PositionEncoding = "utf-8" | "utf-16";

export interface InitializeParams {
  locale?: string;
  positionEncodings: PositionEncoding[];
}

export interface InitializeResult {
  positionEncoding: PositionEncoding;
  diagnosticSource: string;
}

export interface OpenProjectParams {
  configFileName: string;
  projectHandle: string;
  options?: Record<string, unknown>;
  compilerOptions: Record<string, unknown>;
}

export interface OpenProjectResult {
  configIdentity?: string;
  watchedFiles?: string[];
}

export interface CloseProjectParams {
  projectHandle: string;
}

export interface TransformParams {
  fileName: string;
  content: string;
  projectHandle: string;
}

/** How positions inside a mapped span relate to the original. */
export const SpanMapKind = {
  /** Identical text with a one-to-one mapping of interior positions. */
  Verbatim: 0,
  /** Map the entire span as a unit and clamp interior positions to its endpoints. */
  Atom: 1,
  /** Atom geometry, and both texts name the same logical entity. */
  Alias: 2,
} as const;

/** Bitmask of language-service features a segment takes part in. */
export const SpanMapFeature = {
  Hover: 1,
  Definition: 8,
  TypeDefinition: 16,
  Implementation: 32,
  References: 64,
  DocumentHighlights: 128,
  Rename: 256,
  DocumentSymbols: 262144,
} as const;

/** [virtualStart, virtualLength, originalStart, originalLength, kind, features?] */
export type SpanMapSegment = [number, number, number, number, number, number?];

export interface Diagnostic {
  messageText: string;
  start: number;
  length: number;
  code: number;
}

export interface TransformResult {
  text: string;
  extension: ".ts";
  mappings?: SpanMapSegment[];
  diagnostics?: Diagnostic[];
}
