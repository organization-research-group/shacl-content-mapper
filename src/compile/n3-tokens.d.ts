// N3.js 2.11 added token callbacks to the parser. @types/n3 does not
// describe them yet.

import type { BaseQuad, Quad } from "n3";

declare module "n3" {
  interface Token {
    type: string;
    /** One-based. */
    line: number;
    /** Zero-based UTF-16 columns. The end offset is exclusive. */
    start: number;
    end: number;
    /** For multiline tokens, `end` is relative to this line. */
    endLine?: number;
  }

  interface TokenHooks {
    /** Called before the parser processes a token. */
    onToken(token: Token): void;
    /** Called after it has. */
    onTokenEnd(token: Token): void;
  }

  interface Parser<Q extends BaseQuad = Quad> {
    /** Without `onQuad`, a string is parsed synchronously. */
    parse(input: string, hooks: TokenHooks): Q[];
  }
}
