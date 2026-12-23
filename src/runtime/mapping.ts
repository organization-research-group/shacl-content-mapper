// One call to a method of a shape: the objects it makes, the queue they are
// filled from, what it notes of the values that do not fit, and the
// conversion of each term to a value.
//
// A node is mapped in full before it is returned: every property, and every
// node those refer to. What a type claims is checked on the way: cardinality,
// term kind, class, datatype, lexical form. Data that does not fit raises a
// ShapeError; it never produces a value of the wrong type. Constraints that
// types cannot express (sh:pattern, ranges, SPARQL) are not checked.

import type { DatasetCore, Term } from "@rdfjs/types";
import { shapeOf } from "../ir.ts";
import type {
  Bounds,
  Cardinality,
  Model,
  NamedShape,
  Property,
  Shape as ShapeModel,
  UnionShape,
  ValueType,
} from "../ir.ts";
import {
  ShapeError,
  describeBounds,
  describeInstance,
  describeKinds,
  describeTerm,
  describeTypes,
  expected,
} from "./errors.ts";
import type { Fail, PathSegment, Result } from "./errors.ts";
import { literalValue } from "./literals.ts";
import { TYPE, follow, isNode, isOfKind, listMembers, sameTerm, termKey } from "./paths.ts";
import { missing } from "./classes.ts";
import { choose } from "./unions.ts";

/** What a shape makes of a node: the two fields every such object has, then one per property. */
type Mapped = { $shape: string | null; $node: Term; [property: string]: unknown };

/** The shape that made each object, which is also how `toJSON` tells them from other values. */
const makers = new WeakMap<object, ShapeModel>();
const isMapped = (value: unknown): value is Mapped =>
  typeof value === "object" && value !== null && makers.has(value);

/** What was read of one node with one shape. */
interface Reading {
  readonly shape: ShapeModel | UnionShape;
  /** The object, or for a union that was asked for, only its name and the node. */
  readonly object: Mapped;
  /** What does not fit, of the values of the node itself. */
  readonly flaws: { readonly path: readonly PathSegment[]; readonly reason: string }[];
  /** The other nodes it leads to, in the order they were come to. */
  readonly links: { readonly path: readonly PathSegment[]; readonly to: Reading }[];
  /** Whether nothing is wrong with it, or with anything it leads to. Known once all of that is read. */
  sound: boolean;
}

/** Where a value is: what has it, and the property and list positions that lead to it from there. */
interface Place {
  readonly from: Reading;
  readonly path: readonly PathSegment[];
}

/** Thrown where a value does not fit, and caught where the next one can be read. */
class Flaw {
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}
const fail: Fail = (reason) => {
  throw new Flaw(reason);
};

/**
 * One call to a method of a shape. It reads a node once for each shape that
 * describes it, so nodes that share a value share the object, and a cycle in
 * the data is a cycle of objects.
 *
 * A value that does not fit is noted and the reading goes on, so that a root
 * has an error for each. An object with a flaw, or that leads to one, is left
 * as it is and never returned.
 */
export class Mapping {
  private readonly model: Model;
  private readonly dataset: DatasetCore;
  /** By shape and node. */
  private readonly readings = new Map<ShapeModel, Map<string, Reading>>();
  /** What the current root led to that no root before it did, in the order it was found, which is the order it is read in. */
  private found: { shape: ShapeModel; reading: Reading }[] = [];

  constructor(model: Model, dataset: DatasetCore) {
    this.model = model;
    this.dataset = dataset;
  }

  /** Maps a node that was asked for. */
  root(shape: NamedShape, node: Term): Result<Mapped> {
    this.found = [];
    const { reading, value } = this.start(shape, node);
    // An object is filled after the one that led to it, not inside it, so
    // the stack is no deeper for data that is. The loop takes in what it adds.
    for (const each of this.found) this.fill(each.reading, each.shape);
    settle([reading, ...this.found.map((each) => each.reading)]);
    const [first, ...others] = errorsOf(reading);
    return first
      ? { success: false, errors: [first, ...others] }
      : { success: true, value: value as Mapped };
  }

  /** The reading of a root, and its object. A union has none of its own, and gives the one that a member makes. */
  private start(shape: NamedShape, node: Term): { reading: Reading; value: unknown } {
    if (shape.kind === "object") {
      const reading = this.reading(shape, shape.name, node);
      return { reading, value: reading.object };
    }
    const reading = newReading(shape, { $shape: shape.name, $node: node });
    // A union has a name only if each member is an object.
    return { reading, value: this.value(node, shape.value, { from: reading, path: [] }) };
  }

  /** What `shape` makes of `node`. If it is new, its properties are read later. */
  private reading(shape: ShapeModel, name: string | null, node: Term): Reading {
    const ofShape = this.readings.get(shape) ?? new Map<string, Reading>();
    this.readings.set(shape, ofShape);
    const key = termKey(node);
    const existing = ofShape.get(key);
    if (existing) return existing;

    const object: Mapped = { $shape: name, $node: node };
    // Not enumerable, so a copy of the object does not carry it.
    Object.defineProperty(object, "toJSON", { value: () => plain(object, []) });
    makers.set(object, shape);
    const reading = newReading(shape, object);
    ofShape.set(key, reading);
    this.found.push({ shape, reading });
    return reading;
  }

  private fill(reading: Reading, { classes, properties }: ShapeModel): void {
    const { object } = reading;
    const node = object.$node;
    this.attempt({ from: reading, path: [] }, () => {
      const lacking = missing(this.dataset, node, classes);
      // Of something else than the shape is for, the properties say nothing.
      if (lacking.length > 0) fail(this.isNot(node, describeInstance(lacking)));
      for (const property of properties)
        object[property.name] = this.read(property, { from: reading, path: [property.name] });
    });
    // Roots share objects, so no caller may change what another one sees.
    Object.freeze(object);
  }

  /** Does the work, or notes at the place why it cannot be done. */
  private attempt<Value>({ from, path }: Place, work: () => Value): Value | undefined {
    try {
      return work();
    } catch (thrown) {
      if (!(thrown instanceof Flaw)) throw thrown;
      from.flaws.push({ path, reason: thrown.reason });
      return undefined;
    }
  }

  /** What a term is as a type, or nothing, with the reason noted, if it does not fit. */
  private value(term: Term, type: ValueType, place: Place): unknown {
    return this.attempt(place, () => this.convert(term, type, place));
  }

  /** That a term is not what it should be, where its type is what tells. */
  private isNot(term: Term, what: string): string {
    const types = isNode(term) ? follow(this.dataset, TYPE, [term]) : [];
    return `${describeTerm(term)} is not ${what}${describeTypes(term, types)}`;
  }

  private read({ path, cardinality, value }: Property, place: Place): unknown {
    const terms = follow(this.dataset, path, [place.from.object.$node]);
    this.attempt(place, () => checkCount(terms.length, boundsOf(cardinality), "value"));
    const values = terms.map((term) => this.value(term, value, place));
    return cardinality.kind === "many" ? Object.freeze(values) : values[0];
  }

  private convert(term: Term, type: ValueType, place: Place): unknown {
    const mismatch = () => fail(`${describeTerm(term)} is not ${expected(this.model, type)}`);
    switch (type.kind) {
      case "literal":
        if (term.termType !== "Literal" || term.datatype.value !== type.datatype) return mismatch();
        return literalValue(term, type.as, fail);
      case "nodeKind":
        if (!isOfKind(term, type.of)) return mismatch();
        return term.termType === "NamedNode" ? term.value : term;
      case "only":
        if (!isOfKind(term, type.of))
          return fail(`${describeTerm(term)} is not ${describeKinds(type.of)}`);
        return this.convert(term, type.value, place);
      case "instance": {
        const lacking = missing(this.dataset, term, type.classes);
        if (lacking.length > 0) return fail(this.isNot(term, describeInstance(lacking)));
        return this.convert(term, type.value, place);
      }
      case "term":
        return term;
      case "enum": {
        const match = type.values.find((value) => sameTerm(term, value));
        if (!match) return mismatch();
        return term.termType === "Literal" && match.kind === "literal"
          ? literalValue(term, match.as, fail)
          : term.value;
      }
      case "shape":
      case "inline": {
        if (!isNode(term)) return mismatch();
        const { union, shape, name } = shapeOf(this.model, type);
        if (union) return this.convert(term, union.value, place);
        const reading = this.reading(shape, name, term);
        place.from.links.push({ path: place.path, to: reading });
        return reading.object;
      }
      case "undescribed":
        // Nothing says what the value should be, so no term fits.
        return mismatch();
      case "list": {
        const members = listMembers(this.dataset, term);
        if (!members) return fail(`${describeTerm(term)} is not a well-formed RDF list`);
        // SHACL counts value nodes, which are a set: a member that is repeated is one.
        const distinct = new Set(members.map(termKey)).size;
        this.attempt(place, () => checkCount(distinct, type, "distinct list member"));
        return Object.freeze(
          members.map((member, position) =>
            this.value(member, type.member, { from: place.from, path: [...place.path, position] }),
          ),
        );
      }
      case "union": {
        // The choice is not gone back on: a value that then does not fit the member fails.
        const chosen = choose(this.model, this.dataset, term, type.members);
        if (!chosen) return fail(this.isNot(term, expected(this.model, type)));
        return this.convert(term, chosen.member, place);
      }
    }
  }
}

const newReading = (shape: ShapeModel | UnionShape, object: Mapped): Reading => ({
  shape,
  object,
  flaws: [],
  links: [],
  sound: true,
});

/**
 * Finds out which readings are sound, once everything they lead to is read:
 * those with no flaw that lead to none. What an earlier root led to is settled.
 */
function settle(readings: readonly Reading[]): void {
  const leadingTo = new Map<Reading, Reading[]>();
  for (const reading of readings)
    for (const { to } of reading.links) {
      const others = leadingTo.get(to);
      if (others) others.push(reading);
      else leadingTo.set(to, [reading]);
    }
  const unsound = [...leadingTo.keys(), ...readings].filter(
    (reading) => !reading.sound || reading.flaws.length > 0,
  );
  for (const reading of unsound) reading.sound = false;
  // The loop takes in what it adds. Each is marked as it is added, so it is added once.
  for (const reading of unsound)
    for (const other of leadingTo.get(reading) ?? [])
      if (other.sound) {
        other.sound = false;
        unsound.push(other);
      }
  // Only the way to a flaw is asked for again.
  for (const reading of readings) if (reading.sound) reading.links.length = 0;
}

/** An error for each flaw that a root leads to, with the first way there. The nearest come first. */
function errorsOf(root: Reading): ShapeError[] {
  const ways = new Map<Reading, Place | undefined>([[root, undefined]]);
  const errors: ShapeError[] = [];
  // The loop takes in what it adds.
  for (const [reading] of ways) {
    const { $node: node, $shape: shape } = reading.object;
    for (const { path: own, reason } of reading.flaws) {
      const steps = [own];
      for (let way = ways.get(reading); way; way = ways.get(way.from)) steps.push(way.path);
      const path = steps.reverse().flat();
      errors.push(new ShapeError(root.object.$node, { node, shape, path, reason }, own));
    }
    for (const { path, to } of reading.links)
      if (!to.sound && !ways.has(to)) ways.set(to, { from: reading, path });
  }
  return errors;
}

function boundsOf(cardinality: Cardinality): Bounds {
  switch (cardinality.kind) {
    case "one":
      return { min: 1, max: 1 };
    case "optional":
      return { min: 0, max: 1 };
    case "many":
      return cardinality;
  }
}

/** Fails unless what was found is within the bounds. `of` names what was counted. */
function checkCount(found: number, bounds: Bounds, of: string): void {
  if (found < bounds.min || found > (bounds.max ?? Infinity))
    fail(`expected ${describeBounds(bounds, of)}, found ${found}`);
}

/**
 * What `toJSON` returns: the same values, with each mapped object copied.
 * One that is already being written further up has only `$shape` and
 * `$node`, so a cycle ends there. So has a named node whose shape is being
 * written further up, for whatever node: its name says which it is, and
 * without this a node is written once for every way to it.
 */
function plain(value: unknown, above: readonly Mapped[]): unknown {
  if (Array.isArray(value)) return value.map((each) => plain(each, above));
  if (!isMapped(value)) return value;
  const shape = makers.get(value);
  const stop =
    value.$node.termType === "BlankNode"
      ? above.includes(value)
      : above.some((each) => makers.get(each) === shape);
  if (stop) return { $shape: value.$shape, $node: value.$node };
  const below = [...above, value];
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, plain(each, below)]));
}
