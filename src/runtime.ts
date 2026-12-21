// The runtime half: the types the generated module refers to, and the code
// that maps an RDF/JS dataset to objects of those types, according to the
// model the types came from.
//
// The code is in runtime/. This is what a consumer imports, so everything
// public is exported here by name, and nothing else is.

export type { BlankNode, Literal, Term } from "@rdfjs/types";
export type { Model } from "./ir.ts";
export { ShapeError } from "./runtime/errors.ts";
export type { MappingResult, PathSegment, Result } from "./runtime/errors.ts";
export type { DateValue, LangString } from "./runtime/literals.ts";
export { instantiate } from "./runtime/shape.ts";
export type { IRI, Shape } from "./runtime/shape.ts";
