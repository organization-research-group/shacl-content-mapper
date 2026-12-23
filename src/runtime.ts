// Public exports for `shacl-content-mapper/runtime`. Generated modules use
// the types during type checking and call `instantiate` at runtime.

export type { BlankNode, Literal, Term } from "@rdfjs/types";
export type { Model } from "./ir.ts";
export { ShapeError } from "./runtime/errors.ts";
export type { MappingResult, PathSegment, Result } from "./runtime/errors.ts";
export type { DateValue, LangString } from "./runtime/literals.ts";
export { instantiate } from "./runtime/shape.ts";
export type { IRI, Shape } from "./runtime/shape.ts";
