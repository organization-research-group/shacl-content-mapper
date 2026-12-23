// N3.js emits quads without source positions. Token callbacks track the
// current input, and the data factory records the corresponding ranges
// when the parser creates blank nodes and quads.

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
  /** Original Turtle source for all ranges. */
  content: string;
  store: Store;
  /** Subject token of a named node or opening `[` of an anonymous blank node. */
  nodeRange(node: Term): Range | undefined;
  /** Object token or opening `[` of an inline blank node. */
  objectRange(subject: Term, predicate: string, object: Term): Range | undefined;
}

/** Sort declarations without a source range last. */
export const position = (range: { start: number } | undefined) => range?.start ?? Infinity;

export type ParseResult = { ok: true; turtle: ParsedTurtle } | { ok: false; error: TurtleError };

/** N3.js lexer errors include a line number but no token. */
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
  const rangeOf = (token: Token): Range => ({
    start: lineStart(token.line) + token.start,
    end: lineStart(token.endLine ?? token.line) + token.end,
  });

  const nodeRanges = new Map<string, Range>();
  const objectRanges = new Map<string, Range>();

  let subjectToken: Token | undefined; // first token of the current statement
  let atStatementStart = true;
  let directiveTokens = 0; // tokens left in a PREFIX or BASE directive
  // N3.js can emit two list triples while processing one token. In `("x" ex:y)`,
  // the parser waits for a possible language tag or datatype after `"x"`, then
  // emits both triples when it sees `ex:y`. Keep both token ranges available.
  let currentTerm: Token | undefined; // the IRI, prefixed name or literal being processed
  let waitingTerm: Token | undefined; // previous term awaiting its quad callback
  let lastBlankNode: BlankNode | undefined; // made while processing the current token

  const hooks = {
    onToken(token: Token) {
      lastBlankNode = undefined;
      currentTerm = undefined;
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
        case "IRI":
        case "prefixed":
        case "literal":
          currentTerm = token;
      }
      if (atStatementStart) {
        subjectToken = token;
        atStatementStart = false;
      }
    },
    onTokenEnd(token: Token) {
      // A `[` inside a list creates the list cell first and the node last.
      if (token.type === "[" && lastBlankNode) nodeRanges.set(key(lastBlankNode), rangeOf(token));
      // An opening bracket starts a new object. In `ex:p ()`, for example,
      // the implicit `rdf:nil` must never inherit the range of `ex:p`.
      if (token.type === "(" || token.type === "[") waitingTerm = undefined;
      else if (currentTerm) waitingTerm = currentTerm;
      currentTerm = undefined;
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
      if (object.termType !== "BlankNode") {
        // Consume the pending token first. Each token locates at most one object,
        // and the implicit `rdf:nil` at the end of a list has no source token.
        const token = waitingTerm ?? currentTerm;
        if (waitingTerm) waitingTerm = undefined;
        else currentTerm = undefined;
        // Preserve the first occurrence of a repeated triple.
        const triple = tripleKey(subject, predicate.value, object);
        if (token && !objectRanges.has(triple)) objectRanges.set(triple, rangeOf(token));
      }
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
