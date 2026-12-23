// The compiler serializes this model as JSON for the runtime. Both the
// type emitter and the runtime use the literal conversions defined here.

/** Half-open range of UTF-16 offsets into the Turtle source. */
export interface Range {
  start: number;
  end: number;
}

/**
 * Exported name of a node shape. Only the model builder creates these, so
 * every ShapeName found in a model is a key of that model's `shapes`.
 */
export type ShapeName = string & { readonly __brand: "ShapeName" };

/**
 * Selects the TypeScript type and runtime conversion for a literal.
 * `term` preserves the original RDF/JS Literal.
 */
export type Representation =
  | "string"
  | "integer"
  | "decimal"
  | "double"
  | "boolean"
  | "dateTime"
  | "dateTimeStamp"
  | "langString"
  | "term";

/** The lexical forms of the XSD numeric types. */
const NUMBER = {
  integer: /^[+-]?\d+$/,
  decimal: /^[+-]?(\d+(\.\d*)?|\.\d+)$/,
  double: /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/,
};

/**
 * Parse a numeric literal for both `sh:in` types and runtime values.
 * Invalid lexical forms return `undefined`. `NaN` is a valid double.
 */
export function numberOf(lexical: string, as: keyof typeof NUMBER): number | undefined {
  // XSD writes the infinities as INF.
  return NUMBER[as].test(lexical) ? Number(lexical.replace("INF", "Infinity")) : undefined;
}

/** Parse the four `xsd:boolean` lexical forms, returning `undefined` for anything else. */
export function booleanOf(lexical: string): boolean | undefined {
  if (lexical === "true" || lexical === "1") return true;
  if (lexical === "false" || lexical === "0") return false;
  return undefined;
}

export type EnumValue =
  | { kind: "iri"; value: string }
  | {
      kind: "literal";
      value: string;
      datatype: string;
      language: string;
      /** Base direction (`ltr` or `rtl`), or the empty string if unspecified. */
      direction: string;
      as: Representation;
    };

/** RDF/JS term kinds used by `sh:nodeKind`. */
export type NodeKind = "NamedNode" | "BlankNode" | "Literal";

export type ValueType =
  /** `sh:datatype` */
  | { kind: "literal"; datatype: string; as: Representation }
  /**
   * Convert IRIs to strings and preserve blank nodes and literals as RDF/JS terms.
   * Also used when `sh:class` cannot identify a unique shape.
   */
  | { kind: "nodeKind"; of: NodeKind[] }
  /** Check `sh:nodeKind` before converting the term according to `value`. */
  | { kind: "only"; of: NodeKind[]; value: ValueType }
  /** Require membership in every listed class before converting the term. */
  | { kind: "instance"; classes: string[]; value: ValueType }
  /** Fallback when the compiler cannot infer a narrower type. */
  | { kind: "term" }
  /** Reference to a named shape. */
  | { kind: "shape"; name: ShapeName }
  /** Inline object type for a blank-node shape. */
  | { kind: "inline"; shape: Shape }
  /**
   * Unresolved shape reference. The emitter uses the expected export name
   * and source range to report a TypeScript error at the reference.
   */
  | { kind: "undescribed"; iri: string; name: string; source?: Range }
  /** Ordered RDF list. Bounds apply to distinct members. */
  | ({ kind: "list"; member: ValueType } & Bounds)
  /** `sh:or`, `sh:xone` */
  | { kind: "union"; members: ValueType[] }
  /** `sh:in` */
  | { kind: "enum"; values: EnumValue[] };

/** A SHACL property path. */
export type Path =
  | { kind: "predicate"; iri: string }
  | { kind: "inverse"; path: Path }
  | { kind: "sequence"; paths: Path[] }
  | { kind: "alternative"; paths: Path[] }
  | { kind: "zeroOrMore" | "oneOrMore" | "zeroOrOne"; path: Path };

/** Cardinality limits from `sh:minCount` and `sh:maxCount`. */
export interface Bounds {
  min: number;
  /** `null` means unbounded. */
  max: number | null;
}

export type Cardinality =
  /** `sh:minCount 1`, `sh:maxCount 1` */
  | { kind: "one" }
  /** `sh:maxCount 1` */
  | { kind: "optional" }
  | ({ kind: "many" } & Bounds);

export interface Property {
  name: string;
  path: Path;
  cardinality: Cardinality;
  value: ValueType;
  /** `sh:description` */
  description?: string;
  /** Property constraints omitted from the generated type. */
  untyped: string[];
  /** Source range of the predicate in `sh:path` or the `sh:name` literal for a complex path. */
  source?: Range;
}

export interface Shape {
  targetClasses: string[];
  /** Classes required by `sh:class` on every mapped node. */
  classes: string[];
  properties: Property[];
  /** Reasons for skipping property shapes during compilation. */
  skipped: string[];
}

/** Metadata shared by named object shapes and unions. */
interface Declaration {
  name: ShapeName;
  iri: string;
  label?: string;
  /** Target classes for `all` and `safeAll`. */
  targetClasses: string[];
  /** Shape constraints and targets omitted from the generated type. */
  untyped: string[];
  /** Where the shape is declared. */
  source?: Range;
}

/** A shape that describes nodes by their properties. */
export interface ObjectShape extends Declaration, Shape {
  kind: "object";
}

/** A named `sh:or` or `sh:xone` that returns the selected member's object. */
export interface UnionShape extends Declaration {
  kind: "union";
  value: ValueType;
}

export type NamedShape = ObjectShape | UnionShape;

export interface Model {
  /** In source order. */
  shapes: Record<ShapeName, NamedShape>;
}

/** Names that support unquoted property keys and dot notation in error paths. */
export const IDENTIFIER = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;

/** The model builder registers every referenced `ShapeName` before returning the model. */
export function shapeNamed(model: Model, name: ShapeName): NamedShape {
  return model.shapes[name] as NamedShape;
}

/** Resolve a reference to a union or an object shape. Inline objects have a `null` name. */
export function shapeOf(
  model: Model,
  type: Extract<ValueType, { kind: "shape" | "inline" }>,
):
  | { union: UnionShape; shape?: never; name?: never }
  | { union?: never; shape: Shape; name: ShapeName | null } {
  if (type.kind === "inline") return { shape: type.shape, name: null };
  const shape = shapeNamed(model, type.name);
  return shape.kind === "union" ? { union: shape } : { shape, name: shape.name };
}
