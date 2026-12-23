// The model that both the type emitter and the runtime are generated from.
// Plain JSON with no imports, so the runtime does not pull in a parser.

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
 * How a literal is read: the lexical form it must have, and so what it is in
 * TypeScript. `term` keeps the RDF/JS Literal.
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
 * The number a numeric literal stands for, if its lexical form is valid. The
 * emitter and the runtime both use it, so that a literal type is the value
 * that is returned.
 */
export function numberOf(lexical: string, as: keyof typeof NUMBER): number | undefined {
  // XSD writes the infinities as INF.
  return NUMBER[as].test(lexical) ? Number(lexical.replace("INF", "Infinity")) : undefined;
}

/**
 * The boolean an `xsd:boolean` literal stands for, if its lexical form is
 * valid. Shared for the same reason as `numberOf`.
 */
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
      /** The base direction, `ltr` or `rtl`, or empty if there is none. */
      direction: string;
      as: Representation;
    };

/** The kinds of term that `sh:nodeKind` tells apart, as RDF/JS names them. */
export type NodeKind = "NamedNode" | "BlankNode" | "Literal";

export type ValueType =
  /** `sh:datatype` */
  | { kind: "literal"; datatype: string; as: Representation }
  /**
   * A term of which only the kind is known: `sh:nodeKind` alone, or beside a
   * `sh:class` that no shape targets. An IRI is its string. A blank node or a literal is
   * the RDF/JS term.
   */
  | { kind: "nodeKind"; of: NodeKind[] }
  /** `sh:nodeKind` beside another constraint: typed as `value`, and a term of another kind is rejected */
  | { kind: "only"; of: NodeKind[]; value: ValueType }
  /** `sh:class`: typed as `value`, and a term that is not an instance of every class is rejected */
  | { kind: "instance"; classes: string[]; value: ValueType }
  /** Any RDF term: nothing narrower could be derived */
  | { kind: "term" }
  /** A node described by a named shape (`sh:node`, a member of `sh:or`, ...) */
  | { kind: "shape"; name: ShapeName }
  /** A node described by a blank-node shape, which has no name to refer to */
  | { kind: "inline"; shape: Shape }
  /**
   * A reference, written at `source`, to a named shape that the file does not
   * describe. `name` is what the shape would have been exported as.
   */
  | { kind: "undescribed"; iri: string; name: string; source?: Range }
  /** An `rdf:List`, read in order. The bounds are on how many distinct members it has. */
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

/** How many values there may be: `sh:minCount` and `sh:maxCount`. */
export interface Bounds {
  min: number;
  /** `null` where there is no maximum. */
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
  /** `sh:` constraints on the property shape that the type does not express. */
  untyped: string[];
  /** Where the name comes from: the predicate in `sh:path`, or the `sh:name` literal. */
  source?: Range;
}

export interface Shape {
  targetClasses: string[];
  /** `sh:class` on the shape: what every node it describes is an instance of. */
  classes: string[];
  properties: Property[];
  /** Property shapes that were left out, with the reason. */
  skipped: string[];
}

/** What every shape with a name has, whatever it describes. */
interface Declaration {
  name: ShapeName;
  iri: string;
  label?: string;
  /** The classes whose instances `all` maps. */
  targetClasses: string[];
  /** `sh:` constraints on the shape itself that the type does not express. */
  untyped: string[];
  /** Where the shape is declared. */
  source?: Range;
}

/** A shape that describes nodes by their properties. */
export interface ObjectShape extends Declaration, Shape {
  kind: "object";
}

/** A shape that is an `sh:or` or `sh:xone` of others: a name for a type, with no object of its own. */
export interface UnionShape extends Declaration {
  kind: "union";
  value: ValueType;
}

export type NamedShape = ObjectShape | UnionShape;

export interface Model {
  /** In source order. */
  shapes: Record<ShapeName, NamedShape>;
}

/**
 * A property name that is written without quotes: as a key in the generated
 * type, and after a dot in the path of an error.
 */
export const IDENTIFIER = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;

/** Total, because a ShapeName can only come from the model it is looked up in. */
export function shapeNamed(model: Model, name: ShapeName): NamedShape {
  return model.shapes[name] as NamedShape;
}

/**
 * What describes the nodes of a `shape` or `inline` value type: a named
 * union, or a shape with properties and its name. A blank-node shape has
 * none, so its name is `null`.
 */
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
