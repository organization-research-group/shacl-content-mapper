// Turtle parsing with source positions.
//
// N3.js does not attach positions to quads. This module recovers the ones
// the mapper needs from two public hooks: the parser's token callbacks, and
// a data factory that notes which token was being processed when a blank
// node or quad was created.

import { DataFactory, Parser, Store, type Token } from "n3";
import type {
  BlankNode,
  Quad,
  Quad_Graph,
  Quad_Object,
  Quad_Predicate,
  Quad_Subject,
  Term,
} from "@rdfjs/types";
import type { Range } from "../ir.ts";

export interface TurtleError {
  message: string;
  range: Range;
}

export interface ParsedTurtle {
  /** The source that the ranges are offsets into. */
  content: string;
  store: Store;
  /** Where a node is declared: its token as a statement's subject, or the `[` of a blank node. */
  nodeRange(node: Term): Range | undefined;
  /** Where the object of a triple is written. For a `[ ... ]` object, its opening bracket. */
  objectRange(subject: Term, predicate: string, object: Term): Range | undefined;
}

/** Where a range starts, to sort by: what has no place in the file comes after everything that has. */
export const position = (range: { start: number } | undefined) => range?.start ?? Infinity;

export type ParseResult = { ok: true; turtle: ParsedTurtle } | { ok: false; error: TurtleError };

/** What N3.js throws. Lexer errors carry a line but no token. */
interface N3Error extends Error {
  context: { token?: Token; line: number };
}

const key = (term: Term) => `${term.termType} ${term.value}`;
const tripleKey = (subject: Term, predicate: string, object: Term) =>
  `${key(subject)} ${predicate} ${key(object)}`;

export function parseTurtle(content: string): ParseResult {
  const lineStarts = [
    0,
    ...Array.from(content.matchAll(/\r\n|\r|\n/g), (eol) => eol.index + eol[0].length),
  ];
  const lineStart = (line: number) => lineStarts[line - 1] ?? content.length;
  // A long string can end on another line than it starts on.
  const rangeOf = (token: Token): Range => ({
    start: lineStart(token.line) + token.start,
    end: lineStart(token.endLine ?? token.line) + token.end,
  });

  const nodeRanges = new Map<string, Range>();
  const objectRanges = new Map<string, Range>();

  let subjectToken: Token | undefined; // first token of the current statement
  let atStatementStart = true;
  let directiveTokens = 0; // tokens left in a PREFIX or BASE directive
  let lastTermToken: Token | undefined; // last IRI, prefixed name or literal
  let lastBlankNode: BlankNode | undefined; // made while processing the current token

  const hooks = {
    onToken(token: Token) {
      lastBlankNode = undefined;
      if (directiveTokens > 0) {
        // SPARQL-style directives have no closing dot, so count their tokens.
        if (--directiveTokens === 0) atStatementStart = true;
        return;
      }
      switch (token.type) {
        case "@prefix":
        case "PREFIX":
          directiveTokens = 2;
          return;
        case "@base":
        case "BASE":
          directiveTokens = 1;
          return;
        case ".":
          atStatementStart = true;
          return;
        case "(":
        case ")":
          // `()` and the end of a list are rdf:nil, which no term token stands for.
          lastTermToken = undefined;
          break;
        case "IRI":
        case "prefixed":
        case "literal":
          lastTermToken = token;
      }
      if (atStatementStart) {
        subjectToken = token;
        atStatementStart = false;
      }
    },
    onTokenEnd(token: Token) {
      // A `[` inside a list creates the list cell first and the node last.
      if (token.type === "[" && lastBlankNode) nodeRanges.set(key(lastBlankNode), rangeOf(token));
    },
  };

  const factory = {
    ...DataFactory,
    blankNode(name?: string) {
      return (lastBlankNode = DataFactory.blankNode(name));
    },
    quad(
      subject: Quad_Subject,
      predicate: Quad_Predicate,
      object: Quad_Object,
      graph?: Quad_Graph,
    ): Quad {
      // In Turtle, a named subject is always the subject of the statement itself.
      if (subject.termType === "NamedNode" && subjectToken && !nodeRanges.has(key(subject)))
        nodeRanges.set(key(subject), rangeOf(subjectToken));
      // A triple with an IRI or literal object is created no later than the
      // punctuation after it, so the last term token is that object.
      if (object.termType !== "BlankNode" && lastTermToken)
        objectRanges.set(tripleKey(subject, predicate.value, object), rangeOf(lastTermToken));
      return DataFactory.quad(subject, predicate, object, graph);
    },
  };

  let quads: Quad[];
  try {
    quads = new Parser({ factory }).parse(content, hooks);
  } catch (thrown) {
    const { message, context } = thrown as N3Error;
    const range = context.token
      ? rangeOf(context.token)
      : { start: lineStart(context.line), end: lineStart(context.line + 1) };
    return { ok: false, error: { message, range } };
  }

  return {
    ok: true,
    turtle: {
      content,
      store: new Store(quads),
      nodeRange: (node) => nodeRanges.get(key(node)),
      objectRange: (subject, predicate, object) =>
        object.termType === "BlankNode"
          ? nodeRanges.get(key(object))
          : objectRanges.get(tripleKey(subject, predicate, object)),
    },
  };
}
