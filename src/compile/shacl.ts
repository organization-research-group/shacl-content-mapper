// SHACL shapes graph -> model. What the graph declares is read in
// declarations.ts. What that means for the model is decided here, and only here.
//
// `reference` builds a named shape, and `shapeBody` its properties. One that is
// only an `sh:or` or `sh:xone` of shapes has none, and names a union. What the
// values of a property are is worked out by `describeValue`, in four steps:
//
//   selectConstraint    which of the constraints decides the type
//   typeFromConstraint  the type that one gives
//   applyNodeKind       what `sh:nodeKind` makes of that type
//                       (`sh:class` is then checked beside whatever it is)
//   omittedConstraints  the constraints that the type does not express
//
// The second step calls back into `reference`, `shapeBody` and
// `describeValue` for the shapes and constraints nested in the one selected.

import type { Term } from "@rdfjs/types";
import type {
  Bounds,
  Cardinality,
  EnumValue,
  Model,
  NamedShape,
  NodeKind,
  ObjectShape,
  Path,
  Property,
  Range,
  Representation,
  Shape,
  ShapeName,
  UnionShape,
  ValueType,
} from "../ir.ts";
import { shapeOf } from "../ir.ts";
import { RDF, RDFS, SH, XSD } from "../namespaces.ts";
import { declarations } from "./declarations.ts";
import type { Candidate } from "./declarations.ts";
import { reader, samePath, termKey } from "./graph.ts";
import { localName, pascalCase, propertyNames, unique } from "./names.ts";
import { position } from "./turtle.ts";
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
/** What a property shape may have beside its path and counts, and still say nothing else of its values. */
const OF_COUNT = [...OF_PROPERTY, "message", "severity", "order", "group"];
/**
 * What is not a constraint on the nodes of a named shape: the target that is
 * read, and what `sh:closed` leaves alone. No other target is read, so those
 * are left among the omitted.
 */
const OF_SHAPE = ["targetClass", "ignoredProperties"];

export function buildModel(turtle: ParsedTurtle): Model {
  const { nodeRange, objectRange } = turtle;
  const graph = reader(turtle.store);
  const { objects, object, subjects, predicates, cells, list, path } = graph;
  /** What the graph declares. What that means for the model is worked out below. */
  const declared = declarations(turtle, graph);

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
  function apart<Body>(build: () => Body): Body {
    const outer = expanding;
    expanding = new Set();
    try {
      return build();
    } finally {
      expanding = outer;
    }
  }

  /** A reference to the shape at `node`, building it on first use. */
  function reference(node: Term): Described {
    const union = isUnion(node);
    // Only a union of objects can be mapped by name, as the methods of a shape map nodes.
    if (union && (node.termType !== "NamedNode" || !describesObjects(node)))
      return describeValue(node, OF_SHAPE);
    if (node.termType === "NamedNode") {
      const existing = named.get(node.value);
      if (existing) return exactly({ kind: "shape", name: existing.name });
      const declaration = {
        name: unique(pascalCase(localName(node.value)), exportNames) as ShapeName,
        iri: node.value,
        label: object(node, RDFS + "label")?.value,
        source: nodeRange(node),
        targetClasses: declared.targetClasses(node),
        classes: declared.classes(node),
        untyped: [],
      };
      // Registered before what is in it is built, so recursive shapes resolve.
      if (union) {
        const shape: UnionShape = { kind: "union", ...declaration, value: { kind: "term" } };
        named.set(node.value, shape);
        const { type, omitted } = apart(() => describeValue(node, OF_SHAPE));
        Object.assign(shape, { value: type, untyped: sorted(omitted) });
      } else {
        const shape: ObjectShape = { kind: "object", ...declaration, properties: [], skipped: [] };
        named.set(node.value, shape);
        Object.assign(
          shape,
          apart(() => shapeBody(node)),
          { untyped: omittedFromObject(node) },
        );
      }
      return exactly({ kind: "shape", name: declaration.name });
    }
    // A blank-node shape cannot be referred to by name.
    return expand(node, () => ({
      type: { kind: "inline", shape: shapeBody(node) },
      omitted: omittedFromObject(node),
    }));
  }

  /** What a shape with properties says beside them that its type does not express. */
  const omittedFromObject = (node: Term) =>
    sorted(omittedConstraints(node, { by: "properties" }, [...OF_SHAPE, ...classRead(node)]));

  /** `class`, if each value of `sh:class` is one. Any other value cannot be checked, so it is left among the omitted. */
  const classRead = (node: Term) =>
    declared.classes(node).length === objects(node, SH + "class").length ? ["class"] : [];

  /** Whether a shape is an `sh:or` or `sh:xone` and nothing more. With properties it is an object. */
  function isUnion(node: Term): boolean {
    const by = selectConstraint(node)?.by;
    return (by === "or" || by === "xone") && declared.properties(node).length === 0;
  }

  /**
   * Whether every value of a shape, or of a member of `sh:or`, is an object.
   * Asked before a union is given a name, since what is in it may refer to it.
   */
  function describesObjects(node: Term, seen = new Set<string>()): boolean {
    const key = termKey(node);
    if (seen.has(key) || declared.isUndescribed(node)) return true;
    seen.add(key);
    const selected = selectConstraint(node);
    if (selected?.by === "members") return false;
    if (selected && "constraint" in selected && isUnion(node))
      return list(selected.constraint).every((member) => describesObjects(member, seen));
    if (declared.isNodeShape(node)) return true;
    if (selected?.by === "node") return describesObjects(selected.constraint, seen);
    if (selected?.by !== "class") return false;
    const shape = shapeForClass(selected.constraint);
    return shape !== undefined && describesObjects(shape, seen);
  }

  /** The shape that says what the instances of a class are, when exactly one targets it. */
  function shapeForClass(cls: Term): Term | undefined {
    const [only, ...others] =
      cls.termType === "NamedNode" ? declared.shapesTargeting(cls.value) : [];
    return others.length === 0 ? only : undefined;
  }

  function undescribed(node: Term, source: Range | undefined): ValueType | undefined {
    if (!declared.isUndescribed(node)) return undefined;
    return {
      kind: "undescribed",
      iri: node.value,
      name: pascalCase(localName(node.value)),
      source,
    };
  }

  /** The properties of a shape, in the order they are written, and the property shapes left out. */
  function shapeBody(node: Term): Shape {
    const written = declared
      .properties(node)
      .sort(
        (a, b) =>
          position(objectRange(node, SH + "property", a)) -
          position(objectRange(node, SH + "property", b)),
      );
    const counted: Counted[] = [];
    const skipped: string[] = [];
    for (const propertyShape of written) {
      const { describing, bounds } = together(propertyShape, written);
      const candidate = declared.candidate(propertyShape);
      if (describing.includes(propertyShape)) {
        if ("skipped" in candidate) skipped.push(candidate.skipped);
        else counted.push({ ...candidate, bounds });
      } else if ("skipped" in candidate && describing.every(isSkipped)) {
        // Its counts are on no property.
        skipped.push(candidate.skipped);
      }
    }
    return {
      targetClasses: declared.targetClasses(node),
      classes: declared.classes(node),
      properties: propertyNames(counted).map(property),
      skipped,
    };
  }

  const isSkipped = (propertyShape: Term) => "skipped" in declared.candidate(propertyShape);

  /**
   * What the property shapes with the path of `propertyShape` say together.
   * SHACL applies each of them to the same values, so the counts of one bound
   * them all. One that only counts, as in
   * `sh:property :Author , [ sh:path ex:author ; sh:minCount 1 ]`, describes
   * nothing itself. If they all only count, the first stands for them.
   */
  function together(propertyShape: Term, among: readonly Term[]): Together {
    const own = pathOf(propertyShape);
    const others = among.filter((each) => {
      const other = pathOf(each);
      return each !== propertyShape && own && other && samePath(own, other);
    });
    const onPath = among.filter((each) => each === propertyShape || others.includes(each));
    const describing = onPath.filter((each) => !onlyCounts(each));
    return {
      describing: describing.length > 0 ? describing : onPath.slice(0, 1),
      counting: onPath.filter(onlyCounts),
      bounds: others.map(declared.counts).reduce(narrower, declared.counts(propertyShape)),
    };
  }

  function pathOf(propertyShape: Term): Path | undefined {
    const node = object(propertyShape, SH + "path");
    return node && path(node);
  }

  /** Whether a property shape says how many values its path has, and nothing of what they are. */
  const onlyCounts = (node: Term) =>
    predicates(node).every(
      (each) => each === RDF + "type" || OF_COUNT.some((local) => each === SH + local),
    );

  /** The property that a candidate becomes under the name it ended up with. */
  function property({ propertyShape, path, name, source, bounds }: Counted): Property {
    const { type, omitted } = describeValue(propertyShape, OF_PROPERTY);
    return {
      name,
      path,
      cardinality: cardinality(bounds),
      value: type,
      description: object(propertyShape, SH + "description")?.value,
      untyped: sorted(omitted),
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
      const own = omittedConstraints(node, selected, [
        ...read,
        ...(nodeKinds ? ["nodeKind"] : []),
        ...classRead(node),
      ]);
      // With no constraint to decide it, a value is any term.
      const { type, omitted } = selected
        ? typeFromConstraint(node, selected)
        : exactly({ kind: "term" });
      const value = nodeKinds ? applyNodeKind(type, nodeKinds) : type;
      const classes = declared.classes(node);
      return {
        type: classes.length > 0 ? { kind: "instance", classes, value } : value,
        omitted: [...own, ...omitted],
      };
    });
  }

  /**
   * The constraint that decides the value type of a property shape or a member
   * of `sh:or`: the first one present, in this order. The others are not read.
   */
  function selectConstraint(node: Term): Deciding | undefined {
    const nested = declared.properties(node);
    // Paths yield sets, so a list is recognised by its shape and read in order.
    const onMembers = nested.find((each) => samePath(pathOf(each), LIST_MEMBERS));
    if (onMembers) {
      const { describing, counting, bounds } = together(onMembers, nested);
      const constraint = describing[0] ?? onMembers;
      const read = new Set([constraint, ...counting]).size;
      return { by: "members", constraint, bounds, read };
    }
    const shapes = objects(node, SH + "node");
    // One that is not described comes first, so that it is reported.
    const shape = shapes.find(declared.isUndescribed) ?? shapes[0];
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
          declared.values(node, predicate).length >
          (selected ? consumedCount(selected, predicate) : 0),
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
    if (selected.by === "members") {
      const { type: member, omitted } = describeValue(selected.constraint, OF_PROPERTY);
      return { type: { kind: "list", member, ...selected.bounds }, omitted };
    }
    const { by, constraint } = selected;
    switch (by) {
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
            const shape =
              (declared.isNodeShape(member) || isUnion(member)) &&
              selectConstraint(member)?.by !== "members";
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
        const shape = shapeForClass(constraint);
        // An instance of a class is a node of either kind, and nothing else is known of it.
        return shape
          ? reference(shape)
          : exactly({ kind: "nodeKind", of: ["NamedNode", "BlankNode"] });
      }
    }
  }

  // Declared node shapes are the entry points; the rest are reached by reference.
  for (const node of subjects(RDF + "type", SH + "NodeShape")) reference(node);

  const inSourceOrder = [...named.values()].sort((a, b) => position(a.source) - position(b.source));
  const model: Model = {
    shapes: Object.fromEntries(inSourceOrder.map((shape) => [shape.name, shape])),
  };
  for (const shape of inSourceOrder)
    if (shape.kind === "union" && standsFor(model, shape.value).has(shape.name))
      throw declared.refused(
        `${shape.name} is a union that contains itself, so nothing says what its values are`,
        shape.source,
      );
  return model;
}

/** The named unions that a type comes down to, without going into the properties of any object. */
function standsFor(model: Model, type: ValueType, found = new Set<ShapeName>()): Set<ShapeName> {
  switch (type.kind) {
    case "only":
    case "instance":
      return standsFor(model, type.value, found);
    case "union":
      for (const member of type.members) standsFor(model, member, found);
      return found;
    case "shape": {
      const { union } = shapeOf(model, type);
      if (!union || found.has(union.name)) return found;
      return standsFor(model, union.value, found.add(union.name));
    }
    default:
      return found;
  }
}

function enumValue(term: Term): EnumValue[] {
  if (term.termType === "NamedNode") return [{ kind: "iri", value: term.value }];
  if (term.termType !== "Literal") return [];
  const { value, language, direction, datatype } = term;
  return [
    {
      kind: "literal",
      value,
      language,
      direction: direction ?? "",
      datatype: datatype.value,
      as: representation(datatype.value),
    },
  ];
}

/** The constraint that decides a value type. `properties` stands for every nested property shape together. */
type Deciding =
  /** The property shape that types the members of a list, the counts of all that are on them, and how many of those are read. */
  | { by: "members"; constraint: Term; bounds: Bounds; read: number }
  | { by: "node" | "or" | "xone" | "in" | "datatype" | "class"; constraint: Term }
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
      // The property shape that types the members, and those that only count them.
      return predicate === SH + "property" ? selected.read : 0;
    case "class":
      // Every class is checked, so `classRead` accounts for them all.
      return 0;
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

/** A candidate with the counts of every property shape on its path. */
type Counted = Candidate & { bounds: Bounds };

/** The property shapes on one path: those that describe its values, those that only count them, and the counts of all. */
interface Together {
  describing: Term[];
  counting: Term[];
  bounds: Bounds;
}

/** A value type, and the `sh:` constraints written beside it that it leaves out. */
interface Described {
  type: ValueType;
  omitted: string[];
}

const exactly = (type: ValueType): Described => ({ type, omitted: [] });
const sorted = (omitted: readonly string[]) => [...new Set(omitted)].sort();

/** Stands among the omitted constraints for one that contains itself. */
const RECURSIVE = "a constraint that refers to itself";

/** The counts that two property shapes allow together. */
const narrower = (a: Bounds, b: Bounds): Bounds => ({
  min: Math.max(a.min, b.min),
  max: a.max === null || b.max === null ? (a.max ?? b.max) : Math.min(a.max, b.max),
});

function cardinality(bounds: Bounds): Cardinality {
  if (bounds.max === 1 && bounds.min === 1) return { kind: "one" };
  if (bounds.max === 1 && bounds.min === 0) return { kind: "optional" };
  return { kind: "many", ...bounds };
}
