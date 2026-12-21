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
  // Which token an object was written as. An IRI or a number in a list makes
  // its triple while its own token is processed. Everything else makes it
  // later: at the punctuation that follows, or for a string, at the next
  // token, which may be the next member of a list and make a triple too.
  let currentTerm: Token | undefined; // the IRI, prefixed name or literal being processed
  let waitingTerm: Token | undefined; // the last one that made no triple while it was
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
      // What comes before a bracket is a predicate, or a member whose triple is made by now.
      // Neither is where a later object is: `ex:p ()` is rdf:nil, which no token stands for.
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
        // A term that has waited is the older, so its triple is the first to be
        // made. A token locates one object, and rdf:nil at the end of a list none.
        const token = waitingTerm ?? currentTerm;
        if (waitingTerm) waitingTerm = undefined;
        else currentTerm = undefined;
        // A triple written again is still where it was first written.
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
