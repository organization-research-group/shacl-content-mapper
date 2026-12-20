// The model that both the type emitter and the runtime are generated from.
// Plain JSON with no imports, so the runtime does not pull in a parser.

/** Half-open range of UTF-16 offsets into the Turtle source. */
export interface Range {
  start: number;
  end: number;
}
