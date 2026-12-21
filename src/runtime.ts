// The runtime half: the types the generated module refers to, and the code
// that maps an RDF/JS dataset to objects of those types, according to the
// model the types came from.
//
// A node is mapped in full before it is returned: every property, and every
// node those refer to. What a type claims is checked on the way: cardinality,
// term kind, datatype, lexical form. Data that does not fit raises a
// ShapeError; it never produces a value of the wrong type. Constraints that
// types cannot express (sh:pattern, ranges, SPARQL) are not checked.

import type { DatasetCore, Literal, NamedNode, Term } from "@rdfjs/types";
import { shapeNamed } from "./ir.ts";
import type {
  EnumValue,
  Model,
  NamedShape,
  Path,
  Property,
  Representation,
  Shape as ShapeModel,
  ValueType,
} from "./ir.ts";

export type { Literal, Model, Term };

/** An IRI, as a string. */
export type IRI = string;
/** Value of an `xsd:dateTime` literal. One without a timezone is read as UTC. */
export type DateValue = Date;
/** Value of an `rdf:langString` literal. */
export interface LangString {
  readonly value: string;
  readonly language: string;
}

export interface Shape<T> {
  readonly name: string;
  readonly iri: IRI;
  readonly targetClasses: readonly IRI[];
  /** Maps a node, whatever its type. Throws a `ShapeError` if it, or a node it leads to, does not fit. */
  from(dataset: DatasetCore, node: Term | IRI): T;
  /** Maps every node whose `rdf:type` is one of the target classes. Throws the `ShapeError` of the first that does not fit. */
  all(dataset: DatasetCore): T[];
  /** As `from`, with a node that does not fit returned as an error. */
  safeFrom(dataset: DatasetCore, node: Term | IRI): Result<T>;
  /** As `all`, with the targets that fit beside an error for each of the others. */
  safeAll(dataset: DatasetCore): MappingResult<T>;
}

export type Result<T> =
  | { readonly success: true; readonly value: T }
  | { readonly success: false; readonly errors: readonly [ShapeError, ...ShapeError[]] };

export interface MappingResult<T> {
  readonly values: readonly T[];
  /** One for each target that could not be mapped. */
  readonly errors: readonly ShapeError[];
}

/** A step from an object to one of its values: a property name, or a position in an RDF list. */
export type PathSegment = string | number;

/** A value that does not fit its shape. */
interface Cause {
  /** The node that has the value. */
  readonly node: Term;
  /** The shape that describes `node`: its name, or `null` for a blank-node shape. */
  readonly shape: string | null;
  /** The way to the value from the node that was to be mapped. It ends in a property of `node`, or a list position in one. */
  readonly path: readonly PathSegment[];
  readonly reason: string;
}

/** Why a node could not be mapped. */
export class ShapeError extends Error implements Cause {
  override name = "ShapeError";
  /** The node that was to be mapped. */
  readonly root: Term;
  readonly node: Term;
  readonly shape: string | null;
  readonly path: readonly PathSegment[];
  readonly reason: string;

  constructor(root: Term, { node, shape, path, reason }: Cause) {
    // What is wrong is said from the node that has the value, then from the root where that is another.
    const own = path.slice(path.map((segment) => typeof segment).lastIndexOf("string"));
    const from =
      own.length < path.length
        ? ` (${pathText(path).replace(/^\./, "")} of ${describeTerm(root)})`
        : "";
    super(
      `${shape ?? "(anonymous shape)"}${pathText(own)} of ${describeTerm(node)}: ${reason}${from}`,
    );
    this.root = root;
    this.node = node;
    this.shape = shape;
    this.path = path;
    this.reason = reason;
  }
}

/** Thrown where a value does not fit, and caught where the node it stops was asked for. */
class Failure {
  readonly cause: Cause;
  constructor(cause: Cause) {
    this.cause = cause;
  }
}

/** `.part[0]["ex:alias"]` */
const pathText = (path: readonly PathSegment[]) =>
  path
    .map((segment) =>
      typeof segment === "string" && IDENTIFIER.test(segment)
        ? `.${segment}`
        : `[${JSON.stringify(segment)}]`,
    )
    .join("");
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDF_TYPE = RDF + "type";
const FIRST: Path = { kind: "predicate", iri: RDF + "first" };
const REST: Path = { kind: "predicate", iri: RDF + "rest" };

/** Stops the mapping: a value of the property being read does not fit. */
type Fail = (reason: string) => never;

/** What a shape makes of a node: the two fields every such object has, then one per property. */
type Mapped = { $shape: string | null; $node: Term; [property: string]: unknown };

/** Every object a shape has made, which is how `toJSON` tells them from other values. */
const mapped = new WeakSet<object>();
const isMapped = (value: unknown): value is Mapped =>
  typeof value === "object" && value !== null && mapped.has(value);

/** Model -> shape objects, keyed by exported name. */
export function instantiate(model: Model): Record<string, Shape<unknown>> {
  return Object.fromEntries(
    Object.values(model.shapes).map((shape): [string, Shape<unknown>] => [
      shape.name,
      {
        name: shape.name,
        iri: shape.iri,
        targetClasses: shape.targetClasses,
        from: (dataset, node) => orThrow(new Mapping(model, dataset).root(shape, asTerm(node))),
        all(dataset) {
          const mapping = new Mapping(model, dataset);
          return targets(shape, dataset).map((node) => orThrow(mapping.root(shape, node)));
        },
        safeFrom: (dataset, node) => new Mapping(model, dataset).root(shape, asTerm(node)),
        safeAll(dataset) {
          const mapping = new Mapping(model, dataset);
          const results = targets(shape, dataset).map((node) => mapping.root(shape, node));
          return {
            values: results.flatMap((result) => (result.success ? [result.value] : [])),
            errors: results.flatMap((result) => (result.success ? [] : result.errors)),
          };
        },
      },
    ]),
  );
}

const asTerm = (node: Term | IRI) => (typeof node === "string" ? namedNode(node) : node);

function orThrow<T>(result: Result<T>): T {
  if (result.success) return result.value;
  throw result.errors[0];
}

/** The nodes whose `rdf:type` is one of the shape's target classes, once each. */
function targets(shape: ShapeModel, dataset: DatasetCore): Term[] {
  const instances = shape.targetClasses.flatMap((cls) => [
    ...dataset.match(null, namedNode(RDF_TYPE), namedNode(cls)),
  ]);
  return distinct(instances.map((quad) => quad.subject));
}

/** Values by the shape and node they belong to. */
class Pairs<Value> {
  private readonly byShape = new Map<ShapeModel, Map<string, Value>>();

  get(shape: ShapeModel, node: Term): Value | undefined {
    return this.byShape.get(shape)?.get(termKey(node));
  }

  set(shape: ShapeModel, node: Term, value: Value): void {
    const ofShape = this.byShape.get(shape) ?? new Map<string, Value>();
    this.byShape.set(shape, ofShape.set(termKey(node), value));
  }

  addAll(others: Pairs<Value>): void {
    for (const [shape, theirs] of others.byShape) {
      const ofShape = this.byShape.get(shape) ?? new Map<string, Value>();
      for (const [node, value] of theirs) ofShape.set(node, value);
      this.byShape.set(shape, ofShape);
    }
  }
}

/**
 * One call to a method of a shape. It maps a node once for each shape that
 * describes it, so nodes that share a value share the object, and a cycle in
 * the data is a cycle of objects.
 */
class Mapping {
  private readonly model: Model;
  private readonly dataset: DatasetCore;
  /** The objects of the roots that were mapped. */
  private readonly finished = new Pairs<Mapped>();
  /** The objects of the root being mapped. Some may lack properties, so they are dropped if it fails. */
  private unfinished = new Pairs<Mapped>();
  /** From the root to the value being read. */
  private readonly path: PathSegment[] = [];

  constructor(model: Model, dataset: DatasetCore) {
    this.model = model;
    this.dataset = dataset;
  }

  /** Maps a node that was asked for. */
  root(shape: NamedShape, node: Term): Result<Mapped> {
    this.path.length = 0;
    this.unfinished = new Pairs();
    try {
      const value = this.object(shape, shape.name, node);
      this.finished.addAll(this.unfinished);
      return { success: true, value };
    } catch (thrown) {
      if (thrown instanceof Failure)
        return { success: false, errors: [new ShapeError(node, thrown.cause)] };
      throw thrown;
    }
  }

  /** The object `shape` makes of `node`, with every property read. */
  private object(shape: ShapeModel, name: string | null, node: Term): Mapped {
    const existing = this.finished.get(shape, node) ?? this.unfinished.get(shape, node);
    if (existing) return existing;

    const made: Mapped = { $shape: name, $node: node };
    // Not enumerable, so a copy of the object does not carry it.
    Object.defineProperty(made, "toJSON", { value: () => plain(made, []) });
    mapped.add(made);
    // Registered before its properties are read, so that a cycle ends here.
    this.unfinished.set(shape, node, made);
    const fail: Fail = (reason) => {
      throw new Failure({ node, shape: name, path: [...this.path], reason });
    };
    for (const property of shape.properties) {
      this.path.push(property.name);
      made[property.name] = this.read(property, node, fail);
      this.path.pop();
    }
    return made;
  }

  private read({ path, cardinality, value }: Property, node: Term, fail: Fail): unknown {
    const terms = follow(this.dataset, path, [node], false);
    const expect = (min: number, max: number) => {
      if (terms.length < min || terms.length > max)
        fail(`expected ${describeCount(min, max)}, found ${terms.length}`);
    };
    const values = () => terms.map((term) => this.convert(term, value, fail));
    switch (cardinality.kind) {
      case "one":
        expect(1, 1);
        return values()[0];
      case "optional":
        expect(0, 1);
        return values()[0];
      case "many":
        expect(cardinality.min, cardinality.max ?? Infinity);
        return values();
    }
  }

  private convert(term: Term, type: ValueType, fail: Fail): unknown {
    const mismatch = () => fail(`${describeTerm(term)} is not ${this.expected(type)}`);
    switch (type.kind) {
      case "literal":
        if (term.termType !== "Literal" || term.datatype.value !== type.datatype) return mismatch();
        return literalValue(term, type.as, fail);
      case "iri":
        if (term.termType !== "NamedNode") return mismatch();
        return term.value;
      case "iriOnly":
        if (term.termType !== "NamedNode") return fail(`${describeTerm(term)} is not an IRI`);
        return this.convert(term, type.value, fail);
      case "term":
        return term;
      case "enum": {
        if (term.termType === "Literal") {
          const literals = type.values.filter((value) => value.kind === "literal");
          const match = literals.find((value) => sameTerm(term, value));
          if (match) return literalValue(term, match.as, fail);
        } else if (type.values.some((value) => sameTerm(term, value))) return term.value;
        return mismatch();
      }
      case "shape":
        if (!isNode(term)) return mismatch();
        return this.object(shapeNamed(this.model, type.name), type.name, term);
      case "inline":
        if (!isNode(term)) return mismatch();
        return this.object(type.shape, null, term);
      case "undescribed":
        // Nothing says what the value should be, so no term fits.
        return mismatch();
      case "list": {
        const members: unknown[] = [];
        const cells = new Set<string>();
        for (let cell = term; !isNil(cell);) {
          const [first, ...otherFirsts] = follow(this.dataset, FIRST, [cell], false);
          const [rest, ...otherRests] = follow(this.dataset, REST, [cell], false);
          if (
            !first ||
            !rest ||
            otherFirsts.length + otherRests.length > 0 ||
            cells.has(termKey(cell))
          )
            return fail(`${describeTerm(term)} is not a well-formed RDF list`);
          cells.add(termKey(cell));
          this.path.push(members.length);
          members.push(this.convert(first, type.member, fail));
          this.path.pop();
          cell = rest;
        }
        return members;
      }
      case "union": {
        const member = type.members.find((candidate) => this.accepts(term, candidate));
        if (!member) return mismatch();
        return this.convert(term, member, fail);
      }
    }
  }

  /**
   * Whether a union member claims a term, judged without reading the term's
   * properties. Shapes are told apart by target class, the only cheap signal.
   * A shape without one accepts any node.
   */
  private accepts(term: Term, type: ValueType): boolean {
    switch (type.kind) {
      case "literal":
        return term.termType === "Literal" && term.datatype.value === type.datatype;
      case "iri":
        return term.termType === "NamedNode";
      case "iriOnly":
        return term.termType === "NamedNode" && this.accepts(term, type.value);
      case "term":
        return true;
      case "enum":
        return type.values.some((value) => sameTerm(term, value));
      case "list":
        return isNil(term) || follow(this.dataset, FIRST, [term], false).length > 0;
      case "union":
        return type.members.some((member) => this.accepts(term, member));
      case "shape":
        return (
          isNode(term) && hasTargetClass(term, shapeNamed(this.model, type.name), this.dataset)
        );
      case "inline":
        return isNode(term) && hasTargetClass(term, type.shape, this.dataset);
      case "undescribed":
        return false;
    }
  }

  private expected(type: ValueType): string {
    switch (type.kind) {
      case "literal":
        return `a literal of datatype <${type.datatype}>`;
      case "iri":
        return "an IRI";
      case "iriOnly":
        return `an IRI that is ${this.expected(type.value)}`;
      case "term":
        return "a term";
      case "enum":
        return `one of ${type.values.map((value) => JSON.stringify(value.value)).join(", ")}`;
      case "list":
        return `an RDF list of ${this.expected(type.member)}`;
      case "union":
        return type.members.map((member) => this.expected(member)).join(", or ");
      case "shape":
        return `a node for ${type.name}${describeTargets(shapeNamed(this.model, type.name))}`;
      case "inline":
        return `a node for an anonymous shape${describeTargets(type.shape)}`;
      case "undescribed":
        return `a node for <${type.iri}>, which the shapes file does not describe`;
    }
  }
}

/**
 * What `toJSON` returns: the same values, with each mapped object copied.
 * One that is already being written further up has only `$shape` and
 * `$node`, so a cycle ends there.
 */
function plain(value: unknown, above: readonly Mapped[]): unknown {
  if (Array.isArray(value)) return value.map((each) => plain(each, above));
  if (!isMapped(value)) return value;
  if (above.includes(value)) return { $shape: value.$shape, $node: value.$node };
  const below = [...above, value];
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, plain(each, below)]));
}

/** The value nodes of a path: every node reached from `starts`, once each. */
function follow(dataset: DatasetCore, path: Path, starts: Term[], backwards: boolean): Term[] {
  switch (path.kind) {
    case "predicate": {
      const predicate = namedNode(path.iri);
      return distinct(
        starts.flatMap((start) =>
          backwards
            ? [...dataset.match(null, predicate, start)].map((quad) => quad.subject)
            : // A literal has no outgoing triples.
              start.termType === "Literal"
              ? []
              : [...dataset.match(start, predicate, null)].map((quad) => quad.object),
        ),
      );
    }
    case "inverse":
      return follow(dataset, path.path, starts, !backwards);
    case "sequence":
      return (backwards ? [...path.paths].reverse() : path.paths).reduce(
        (nodes, part) => follow(dataset, part, nodes, backwards),
        starts,
      );
    case "alternative":
      return distinct(path.paths.flatMap((option) => follow(dataset, option, starts, backwards)));
    case "zeroOrOne":
    case "zeroOrMore":
    case "oneOrMore": {
      const step = (from: Term[]) => follow(dataset, path.path, from, backwards);
      if (path.kind === "zeroOrOne") return distinct([...starts, ...step(starts)]);
      return closure(path.kind === "zeroOrMore" ? starts : step(starts), step);
    }
  }
}

/** `seed` plus everything reachable from it by repeating `step`. Terminates on cycles. */
function closure(seed: Term[], step: (from: Term[]) => Term[]): Term[] {
  const reached = distinct(seed);
  const seen = new Set(reached.map(termKey));
  for (let frontier = reached; frontier.length > 0;) {
    frontier = step(frontier).filter((term) => !seen.has(termKey(term)));
    for (const term of frontier) seen.add(termKey(term));
    reached.push(...frontier);
  }
  return reached;
}

const termKey = (term: Term) =>
  term.termType === "Literal"
    ? `${term.value} ${term.datatype.value} ${term.language}`
    : `${term.termType} ${term.value}`;
const distinct = (terms: Term[]) => [
  ...new Map(terms.map((term) => [termKey(term), term])).values(),
];

function literalValue(term: Literal, as: Representation, fail: Fail): unknown {
  const invalid = (what: string) => fail(`${describeTerm(term)} is not a valid ${what}`);
  switch (as) {
    case "string":
      return term.value;
    case "integer":
    case "decimal":
    case "double":
      if (!NUMBER[as].test(term.value)) return invalid("number");
      // XSD writes the infinities as INF.
      return Number(term.value.replace("INF", "Infinity"));
    case "boolean":
      if (term.value === "true" || term.value === "1") return true;
      if (term.value === "false" || term.value === "0") return false;
      return invalid("boolean");
    case "dateTime":
    case "dateTimeStamp": {
      const date = dateTime(term.value, as === "dateTimeStamp");
      return date ?? invalid("date");
    }
    case "langString":
      return { value: term.value, language: term.language } satisfies LangString;
    case "term":
      return term;
  }
}

/** The lexical forms of the XSD numeric types. */
const NUMBER = {
  integer: /^[+-]?\d+$/,
  decimal: /^[+-]?(\d+(\.\d*)?|\.\d+)$/,
  double: /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/,
};

/**
 * The lexical form of `xsd:dateTime`, except for what depends on another
 * field: the length of the month, and that 24:00:00 and 14:00 are the last
 * time of day and offset. The groups are year, month, day, hour, minute and
 * second, then the timezone, and the sign, hours and minutes of its offset.
 */
const DATE_TIME =
  /^(-?(?:[1-9]\d{3,}|0\d{3}))-(\d\d)-(\d\d)T([01]\d|2[0-4]):([0-5]\d):([0-5]\d(?:\.\d+)?)(Z|([+-])(0\d|1[0-4]):([0-5]\d))?$/;

/**
 * The instant an `xsd:dateTime` names, if it is a valid one. Without a
 * timezone it is read as UTC, so the result does not depend on the machine.
 */
function dateTime(lexical: string, zoneRequired: boolean): Date | undefined {
  const match = DATE_TIME.exec(lexical);
  if (!match || (zoneRequired && match[7] === undefined)) return undefined;
  // The groups of the offset are missing when the timezone is Z, or left out.
  const number = (group: number) => Number(match[group] ?? 0);
  const [month, day, hour, minute, second] = [
    number(2),
    number(3),
    number(4),
    number(5),
    number(6),
  ];
  const offset = (number(9) * 60 + number(10)) * (match[8] === "-" ? -1 : 1);

  const date = new Date(0);
  date.setUTCFullYear(number(1), month - 1, day);
  // A month or day that does not exist rolls over into the next one.
  const exists = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  date.setUTCHours(hour, minute - offset, 0, Math.round(second * 1000));
  const inRange = (hour < 24 || minute + second === 0) && Math.abs(offset) <= 14 * 60;
  return exists && inRange && !Number.isNaN(date.getTime()) ? date : undefined;
}

const isNode = (term: Term) => term.termType === "NamedNode" || term.termType === "BlankNode";
const isNil = (term: Term) => term.termType === "NamedNode" && term.value === RDF + "nil";

function hasTargetClass(node: Term, shape: ShapeModel, dataset: DatasetCore): boolean {
  const { targetClasses } = shape;
  return (
    targetClasses.length === 0 ||
    targetClasses.some((cls) => dataset.match(node, namedNode(RDF_TYPE), namedNode(cls)).size > 0)
  );
}

function sameTerm(term: Term, value: EnumValue): boolean {
  if (value.kind === "iri") return term.termType === "NamedNode" && term.value === value.value;
  return (
    term.termType === "Literal" &&
    term.value === value.value &&
    term.datatype.value === value.datatype &&
    term.language === value.language
  );
}

function describeCount(min: number, max: number): string {
  if (min === max) return `exactly ${min} value(s)`;
  return max === Infinity
    ? `at least ${min} value(s)`
    : min === 0
      ? `at most ${max} value(s)`
      : `${min} to ${max} values`;
}

function describeTerm(term: Term): string {
  if (term.termType === "Literal") return `${JSON.stringify(term.value)}^^<${term.datatype.value}>`;
  return term.termType === "BlankNode" ? `_:${term.value}` : `<${term.value}>`;
}

function describeTargets({ targetClasses }: ShapeModel): string {
  return targetClasses.length > 0
    ? ` (rdf:type ${targetClasses.map((cls) => `<${cls}>`).join(" or ")})`
    : "";
}

/** A minimal RDF/JS NamedNode, so the runtime needs no data factory. */
function namedNode(value: string): NamedNode {
  return {
    termType: "NamedNode",
    value,
    equals: (other) => other?.termType === "NamedNode" && other.value === value,
  };
}
