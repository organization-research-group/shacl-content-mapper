// SHACL shapes graph -> model. The only place that interprets SHACL.
//
// `reference` builds a named shape, and `shapeBody` its properties. What the
// values of a property are is worked out by `describeValue`, in four steps:
//
//   selectConstraint    which of the constraints decides the type
//   typeFromConstraint  the type that one gives
//   applyNodeKind       what `sh:nodeKind` makes of that type
//   omittedConstraints  the constraints that the type does not express
//
// The second step calls back into `reference`, `shapeBody` and
// `describeValue` for the shapes and constraints nested in the one selected.

import type { Term } from "@rdfjs/types";
import { booleanOf, numberOf } from "../ir.ts";
import type {
  Bounds,
  Cardinality,
  EnumValue,
  Model,
  NamedShape,
  NodeKind,
  Path,
  Property,
  Range,
  Representation,
  Shape,
  ShapeName,
  ValueType,
} from "../ir.ts";
import { RDF, RDFS, SH, XSD } from "../namespaces.ts";
import { reader, samePath, termKey } from "./graph.ts";
import { camelCase, localName, pascalCase, propertyNames, unique } from "./names.ts";
import type { NameCandidate } from "./names.ts";
import type { ParsedTurtle } from "./turtle.ts";

/** How SHACL addresses the members of an RDF list: `( [ sh:zeroOrMorePath rdf:rest ] rdf:first )`. */
const LIST_MEMBERS: Path = {
  kind: "sequence",
  paths: [
    { kind: "zeroOrMore", path: { kind: "predicate", iri: RDF + "rest" } },
    { kind: "predicate", iri: RDF + "first" },
  ],
};

// Looked up by IRIs from the file, so these are maps: an object would answer to `constructor`.
const REPRESENTATIONS = new Map<string, Representation>(
  Object.entries({
    [RDF + "langString"]: "langString",
    [XSD + "string"]: "string",
    [XSD + "anyURI"]: "string",
    [XSD + "boolean"]: "boolean",
    [XSD + "dateTime"]: "dateTime",
    [XSD + "dateTimeStamp"]: "dateTimeStamp",
    [XSD + "decimal"]: "decimal",
    [XSD + "double"]: "double",
    [XSD + "float"]: "double",
    ...Object.fromEntries(
      ["integer", "int", "long", "short", "nonNegativeInteger", "positiveInteger"].map((type) => [
        XSD + type,
        "integer",
      ]),
    ),
  } satisfies Record<string, Representation>),
);
const representation = (datatype: string): Representation =>
  REPRESENTATIONS.get(datatype) ?? "term";

/** The values of `sh:nodeKind`. */
const NODE_KINDS = new Map<string, NodeKind[]>([
  [SH + "IRI", ["NamedNode"]],
  [SH + "BlankNode", ["BlankNode"]],
  [SH + "Literal", ["Literal"]],
  [SH + "BlankNodeOrIRI", ["NamedNode", "BlankNode"]],
  [SH + "IRIOrLiteral", ["NamedNode", "Literal"]],
  [SH + "BlankNodeOrLiteral", ["BlankNode", "Literal"]],
]);

/** Predicates that constrain nothing. */
const INERT = [
  "name",
  "description",
  "order",
  "group",
  "message",
  "severity",
  "defaultValue",
  "deactivated",
];
/** What is read of a property shape beside its value type: where its values are, and how many there may be. */
const OF_PROPERTY = ["path", "minCount", "maxCount"];

/**
 * A declaration in the shapes file that cannot be used. It is a fault of the
 * file, found while the model is built, so no data is involved: a node that
 * does not fit its shape raises the runtime's `ShapeError`, never this.
 */
export class SchemaError extends Error {
  override name = "SchemaError";
  /** Where the declaration is written, if that is known. */
  readonly range: Range | undefined;

  constructor(message: string, range: Range | undefined) {
    super(message);
    this.range = range;
  }
}

export function buildModel({ content, store, nodeRange, objectRange }: ParsedTurtle): Model {
  const { objects, object, has, subjects, predicates, cells, list, path } = reader(store);
  const position = (range: { start: number } | undefined) => range?.start ?? Infinity;

  const named = new Map<string, NamedShape>(); // by IRI
  const exportNames = new Set<string>();
  /**
   * The blank-node shapes and constraints being worked out within one named
   * shape, each of which contains the next.
   */
  let expanding = new Set<string>();
  /** Works out what `node` says, unless that is already being done further up: then it has no finite type. */
  function expand(node: Term, work: () => Described): Described {
    const key = termKey(node);
    if (expanding.has(key)) return { type: { kind: "term" }, omitted: [RECURSIVE] };
    expanding.add(key);
    try {
      return work();
    } finally {
      expanding.delete(key);
    }
  }
  /**
   * The body of a named shape, worked out apart from whatever led to it. A
   * way back to the shape ends in a reference to its name, which is a finite
   * type, so nothing further up can make a constraint in it contain itself.
   */
  function apart(node: Term): Shape {
    const outer = expanding;
    expanding = new Set();
    try {
      return shapeBody(node);
    } finally {
      expanding = outer;
    }
  }

  /** The property shapes of a node shape, or nested in a property shape, that are in force. */
  const properties = (node: Term) =>
    objects(node, SH + "property").filter((each) => {
      const deactivated = object(each, SH + "deactivated");
      return !deactivated || booleanOf(deactivated.value) !== true;
    });
  /** How many values a property shape allows. */
  const counts = (node: Term): Bounds => ({
    min: count(node, "minCount") ?? 0,
    max: count(node, "maxCount") ?? null,
  });
  /**
   * A count that a property shape states. It has to be a non-negative
   * integer, and one that is not is refused here: read as a number it would
   * be `NaN`, which bounds nothing and is `null` in the embedded model. So is
   * a count with two values, since which of them bounds the property would
   * depend on the order they come out of the store.
   */
  function count(node: Term, local: "minCount" | "maxCount"): number | undefined {
    const [value, ...others] = objects(node, SH + local)
      .map((value) => ({ value, range: objectRange(node, SH + local, value) }))
      .sort((a, b) => position(a.range) - position(b.range));
    if (!value) return undefined;
    const [second] = others;
    // A value that is not located itself is reported at the property shape.
    const at = (found: typeof value) => found.range ?? nodeRange(node);
    if (second)
      throw refused(`sh:${local} has ${others.length + 1} values, and can have one`, at(second));
    const { value: term, range } = value;
    const number = term.termType === "Literal" ? numberOf(term.value, "integer") : undefined;
    if (number !== undefined && number >= 0 && Number.isSafeInteger(number)) return number;
    const kind = unwritten(term);
    const written = range ? content.slice(range.start, range.end) : term.value;
    throw refused(
      kind
        ? `sh:${local} is ${kind}, not a non-negative integer`
        : `sh:${local} ${written} is not a non-negative integer`,
      at(value),
    );
  }
  /** What a term is, if it is not written as one token. The label of a blank node is the parser's and not in the file. */
  function unwritten(term: Term): string | undefined {
    if (term.termType === "BlankNode") return has(term, RDF + "first") ? "a list" : "a blank node";
    if (term.termType === "NamedNode" && term.value === RDF + "nil") return "an empty list";
  }
  /** What is wrong with the shapes at `range`. */
  function refused(message: string, range: Range | undefined): SchemaError {
    // Syntax errors say which line as well, and the loader has nothing else to go by.
    const line = range ? ` (line ${content.slice(0, range.start).split(/\r\n|\r|\n/).length})` : "";
    return new SchemaError(message + line, range);
  }
  /** The values of a constraint that count. */
  const values = (node: Term, predicate: string) =>
    predicate === SH + "property" ? properties(node) : objects(node, predicate);

  const isNodeShape = (node: Term) =>
    has(node, RDF + "type", SH + "NodeShape") ||
    has(node, SH + "property") ||
    has(node, SH + "targetClass");

  /** The classes whose instances a shape is for: those it names, and itself if it is also a class. */
  const targetClasses = (node: Term): string[] => {
    // A class is an IRI. A literal that spells one is not it.
    const stated = objects(node, SH + "targetClass")
      .filter((cls) => cls.termType === "NamedNode")
      .map((cls) => cls.value);
    const implicit =
      node.termType === "NamedNode" && isNodeShape(node) && has(node, RDF + "type", RDFS + "Class");
    return [...new Set(implicit ? [...stated, node.value] : stated)];
  };
  /** The shapes that target each class, once each. */
  const shapesTargeting = new Map<string, Term[]>();
  for (const subject of [
    ...subjects(SH + "targetClass"),
    ...subjects(RDF + "type", RDFS + "Class"),
  ])
    for (const cls of targetClasses(subject)) {
      const shapes = shapesTargeting.get(cls) ?? [];
      if (!shapes.some((shape) => shape.equals(subject)))
        shapesTargeting.set(cls, [...shapes, subject]);
    }

  /** A reference to the shape at `node`, building it on first use. */
  function reference(node: Term): Described {
    if (node.termType === "NamedNode") {
      const existing = named.get(node.value);
      if (existing) return exactly({ kind: "shape", name: existing.name });
      const shape: NamedShape = {
        name: unique(pascalCase(localName(node.value)), exportNames) as ShapeName,
        iri: node.value,
        label: object(node, RDFS + "label")?.value,
        source: nodeRange(node),
        targetClasses: [],
        properties: [],
        skipped: [],
      };
      // Registered before its properties are built, so recursive shapes resolve.
      named.set(node.value, shape);
      Object.assign(shape, apart(node));
      return exactly({ kind: "shape", name: shape.name });
    }
    // A blank-node shape cannot be referred to by name.
    return expand(node, () => exactly({ kind: "inline", shape: shapeBody(node) }));
  }

  /** Whether a named node is the subject of no triple, so the file does not say what shape it is. */
  const isUndescribed = (node: Term) =>
    node.termType === "NamedNode" && predicates(node).length === 0;

  function undescribed(node: Term, source: Range | undefined): ValueType | undefined {
    if (!isUndescribed(node)) return undefined;
    return {
      kind: "undescribed",
      iri: node.value,
      name: pascalCase(localName(node.value)),
      source,
    };
  }

  /** A predicate as the Turtle at `range` writes it: `dc:title`, or the IRI itself where that is written out. */
  function written(range: Range | undefined, iri: string): string {
    const token = range && content.slice(range.start, range.end);
    return token && !token.startsWith("<") ? token : iri;
  }

  /** The properties of a shape, in the order they are written, and the property shapes left out. */
  function shapeBody(node: Term): Shape {
    const read = properties(node)
      .sort(
        (a, b) =>
          position(objectRange(node, SH + "property", a)) -
          position(objectRange(node, SH + "property", b)),
      )
      .map(candidate);
    const settled = propertyNames(read.flatMap((each) => ("skipped" in each ? [] : [each])));
    return {
      targetClasses: targetClasses(node),
      properties: settled.map(property),
      skipped: read.flatMap((each) => ("skipped" in each ? [each.skipped] : [])),
    };
  }

  /**
   * What a property shape says of its path and name, before the names of a
   * shape are settled against each other. One with no path that can be read,
   * or no name to go by, is left out, with the reason.
   */
  function candidate(propertyShape: Term): Candidate | { skipped: string } {
    const pathNode = object(propertyShape, SH + "path");
    const parsed = pathNode && path(pathNode);
    const given = object(propertyShape, SH + "name");
    // Only a single predicate implies a name. Any other path needs sh:name.
    const name = given?.value ?? (parsed?.kind === "predicate" ? localName(parsed.iri) : undefined);
    if (pathNode && parsed && name !== undefined) {
      const source =
        parsed.kind === "predicate"
          ? objectRange(propertyShape, SH + "path", pathNode)
          : given && objectRange(propertyShape, SH + "name", given);
      // The local name of the path, then the predicate as the Turtle writes it.
      const fallbacks =
        parsed.kind === "predicate"
          ? [camelCase(localName(parsed.iri)), written(source, parsed.iri)]
          : [];
      return { propertyShape, path: parsed, name: camelCase(name), fallbacks, source };
    }
    const label =
      propertyShape.termType === "NamedNode"
        ? localName(propertyShape.value)
        : "anonymous property shape";
    const reason = parsed
      ? "a path that is not a single predicate needs sh:name"
      : "no usable sh:path";
    return { skipped: `${label}: ${reason}` };
  }

  /** The property that a candidate becomes under the name it ended up with. */
  function property({ propertyShape, path, name, source }: Candidate): Property {
    const { type, omitted } = describeValue(propertyShape, OF_PROPERTY);
    return {
      name,
      path,
      cardinality: cardinality(counts(propertyShape)),
      value: type,
      description: object(propertyShape, SH + "description")?.value,
      untyped: [...new Set(omitted)].sort(),
      source,
    };
  }

  /**
   * What the constraints on a property shape, or on a member of `sh:or`, come
   * to. Each is looked at once, so the type and the list of what it leaves
   * out cannot disagree. `read` names what the caller reads of the node itself.
   */
  function describeValue(node: Term, read: readonly string[] = []): Described {
    return expand(node, () => {
      const selected = selectConstraint(node);
      // A node kind that SHACL does not define is not checked, so it is left among the omitted.
      const nodeKinds = NODE_KINDS.get(object(node, SH + "nodeKind")?.value ?? "");
      const own = omittedConstraints(node, selected, nodeKinds ? [...read, "nodeKind"] : read);
      // With no constraint to decide it, a value is any term.
      const { type, omitted } = selected
        ? typeFromConstraint(node, selected)
        : exactly({ kind: "term" });
      return {
        type: nodeKinds ? applyNodeKind(type, nodeKinds) : type,
        omitted: [...own, ...omitted],
      };
    });
  }

  /**
   * The constraint that decides the value type of a property shape or a member
   * of `sh:or`: the first one present, in this order. The others are not read.
   */
  function selectConstraint(node: Term): Deciding | undefined {
    const nested = properties(node);
    // Paths yield sets, so a list is recognised by its shape and read in order.
    const members = nested.find((each) => {
      const nestedPath = object(each, SH + "path");
      return nestedPath && samePath(path(nestedPath), LIST_MEMBERS);
    });
    if (members) return { by: "members", constraint: members };
    const shapes = objects(node, SH + "node");
    // One that is not described comes first, so that it is reported.
    const shape = shapes.find(isUndescribed) ?? shapes[0];
    if (shape) return { by: "node", constraint: shape };
    for (const by of ["or", "xone", "in", "datatype", "class"] as const) {
      const constraint = object(node, SH + by);
      if (constraint) return { by, constraint };
    }
    // Last, since each of the others says more about a value than its properties do.
    if (nested.length > 0) return { by: "properties" };
  }

  /**
   * The `sh:` predicates of a node that are left unused at this level: not
   * inert, not read by the caller, and with more values than the selected
   * constraint accounts for. What is nested in the selected constraint
   * reports its own.
   */
  function omittedConstraints(
    node: Term,
    selected: Deciding | undefined,
    read: readonly string[],
  ): string[] {
    const used = new Set([...INERT, ...read].map((local) => SH + local));
    return predicates(node)
      .filter((predicate) => predicate.startsWith(SH) && !used.has(predicate))
      .filter(
        (predicate) =>
          values(node, predicate).length > (selected ? consumedCount(selected, predicate) : 0),
      )
      .map((predicate) => `sh:${predicate.slice(SH.length)}`);
  }

  /**
   * The value type that the selected constraint gives, without regard to
   * `sh:nodeKind`, and what the shapes and constraints nested in it leave out.
   */
  function typeFromConstraint(node: Term, selected: Deciding): Described {
    // Every nested property shape that is in force, as one anonymous shape.
    if (selected.by === "properties") return exactly({ kind: "inline", shape: shapeBody(node) });
    const { by, constraint } = selected;
    switch (by) {
      case "members": {
        const member = describeValue(constraint, OF_PROPERTY);
        return {
          type: { kind: "list", member: member.type, ...counts(constraint) },
          omitted: member.omitted,
        };
      }
      case "node": {
        const missing = undescribed(constraint, objectRange(node, SH + "node", constraint));
        return missing ? exactly(missing) : reference(constraint);
      }
      case "or":
      case "xone": {
        const members = cells(constraint).flatMap((cell) =>
          objects(cell, RDF + "first").map((member) => {
            const missing = undescribed(member, objectRange(cell, RDF + "first", member));
            if (missing) return exactly(missing);
            // A nested property may be there to make the member a list, not a shape.
            const shape = isNodeShape(member) && selectConstraint(member)?.by !== "members";
            // A node shape has properties of its own to say what they leave out.
            return shape ? reference(member) : describeValue(member);
          }),
        );
        const [only, ...others] = members.map((member) => member.type);
        return {
          type:
            only && others.length === 0
              ? only
              : { kind: "union", members: members.map((member) => member.type) },
          omitted: members.flatMap((member) => member.omitted),
        };
      }
      case "in":
        return exactly({ kind: "enum", values: list(constraint).flatMap(enumValue) });
      case "datatype":
        return exactly({
          kind: "literal",
          datatype: constraint.value,
          as: representation(constraint.value),
        });
      case "class": {
        // Narrowed to a shape only when exactly one shape targets the class.
        const targeting =
          constraint.termType === "NamedNode" ? shapesTargeting.get(constraint.value) : [];
        const [only, ...others] = targeting ?? [];
        // An instance of a class is a node of either kind, and nothing else is known of it.
        return only && others.length === 0
          ? reference(only)
          : exactly({ kind: "nodeKind", of: ["NamedNode", "BlankNode"] });
      }
    }
  }

  function enumValue(term: Term): EnumValue[] {
    if (term.termType === "NamedNode") return [{ kind: "iri", value: term.value }];
    if (term.termType !== "Literal") return [];
    const { value, language, datatype } = term;
    return [
      {
        kind: "literal",
        value,
        language,
        datatype: datatype.value,
        as: representation(datatype.value),
      },
    ];
  }

  // Declared node shapes are the entry points; the rest are reached by reference.
  for (const node of subjects(RDF + "type", SH + "NodeShape")) reference(node);

  const inSourceOrder = [...named.values()].sort((a, b) => position(a.source) - position(b.source));
  return { shapes: Object.fromEntries(inSourceOrder.map((shape) => [shape.name, shape])) };
}

/** The constraint that decides a value type. `properties` stands for every nested property shape together. */
type Deciding =
  | { by: "members" | "node" | "or" | "xone" | "in" | "datatype" | "class"; constraint: Term }
  | { by: "properties" };

/**
 * How many values of a predicate the selected constraint accounts for. Any
 * more than that are left out of the type.
 */
function consumedCount(selected: Deciding, predicate: string): number {
  switch (selected.by) {
    case "properties":
      // All of them make up the one inline shape.
      return predicate === SH + "property" ? Infinity : 0;
    case "members":
      // The property shape that types the members, and no other.
      return predicate === SH + "property" ? 1 : 0;
    default:
      // Only one value of the deciding predicate is used.
      return predicate === SH + selected.by ? 1 : 0;
  }
}

/**
 * What `sh:nodeKind` makes of a value type. Alone, it makes the value the
 * term itself. A type that is already a kind of term keeps the kinds that
 * both allow. Beside any other constraint the type stays as it is, and the
 * kind of term is checked when a value is read.
 */
function applyNodeKind(type: ValueType, kinds: NodeKind[]): ValueType {
  switch (type.kind) {
    case "term":
      return { kind: "nodeKind", of: kinds };
    case "nodeKind":
      return { kind: "nodeKind", of: type.of.filter((each) => kinds.includes(each)) };
    default:
      return { kind: "only", of: kinds, value: type };
  }
}

/** A property shape that has a path and a name to go by, and where that name is written. */
interface Candidate extends NameCandidate {
  propertyShape: Term;
  source: Range | undefined;
}

/** A value type, and the `sh:` constraints written beside it that it leaves out. */
interface Described {
  type: ValueType;
  omitted: string[];
}

const exactly = (type: ValueType): Described => ({ type, omitted: [] });

/** Stands among the omitted constraints for one that contains itself. */
const RECURSIVE = "a constraint that refers to itself";

function cardinality(bounds: Bounds): Cardinality {
  if (bounds.max === 1 && bounds.min === 1) return { kind: "one" };
  if (bounds.max === 1 && bounds.min === 0) return { kind: "optional" };
  return { kind: "many", ...bounds };
}
