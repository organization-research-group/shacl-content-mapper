// One call to a method of a shape: the objects it makes, the queue they are
// filled from, what it remembers of the nodes that fit and that did not, and
// the conversion of each term to a value.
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
  Model,
  NamedShape,
  Property,
  Shape as ShapeModel,
  UnionShape,
  ValueType,
} from "../ir.ts";
import {
  describeBounds,
  describeInstance,
  describeKinds,
  describeTerm,
  describeTypes,
  expected,
  shapeError,
} from "./errors.ts";
import type { Fail, Failed, PathSegment, Result } from "./errors.ts";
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

/** An object, and the shape whose properties it is to have. */
interface Entry extends Origin {
  readonly shape: ShapeModel;
}

/** What a value is found from: an object, or a named union, of which only its name and the node are known. */
interface Origin {
  readonly shape: ShapeModel | UnionShape;
  readonly object: Mapped;
  /** Where the object was first found. A root was not found anywhere. */
  readonly via: Place | undefined;
}

/** Where a value is: what has it, and the property and list positions that lead to it from there. */
interface Place {
  readonly entry: Origin;
  readonly path: readonly PathSegment[];
}

/** Thrown where an object cannot be finished, and caught where its root was asked for. */
class Failure {
  readonly entry: Origin;
  readonly failed: Failed;
  constructor(entry: Origin, failed: Failed) {
    this.entry = entry;
    this.failed = failed;
  }
}

/** Values by the shape and node they belong to. */
class Pairs<Value> {
  private readonly byShape = new Map<ShapeModel | UnionShape, Map<string, Value>>();

  get(shape: ShapeModel | UnionShape, node: Term): Value | undefined {
    return this.byShape.get(shape)?.get(termKey(node));
  }

  set(shape: ShapeModel | UnionShape, node: Term, value: Value): void {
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
export class Mapping {
  private readonly model: Model;
  private readonly dataset: DatasetCore;
  /** The objects of the roots that were mapped. */
  private readonly finished = new Pairs<Mapped>();
  /** Why each node that could not be mapped could not, so that it is read once. */
  private readonly failed = new Pairs<Failed>();
  /** The objects of the root being mapped. Some may lack properties, so they are dropped if it fails. */
  private unfinished = new Pairs<Mapped>();
  /** The same objects in the order they were found, which is the order their properties are read in. */
  private found: Entry[] = [];

  constructor(model: Model, dataset: DatasetCore) {
    this.model = model;
    this.dataset = dataset;
  }

  /** Maps a node that was asked for. */
  root(shape: NamedShape, node: Term): Result<Mapped> {
    const finished = this.finished.get(shape, node);
    if (finished) return { success: true, value: finished };
    const failed = this.failed.get(shape, node);
    if (failed) return { success: false, errors: [shapeError(node, failed)] };

    this.unfinished = new Pairs();
    this.found = [];
    let value: Mapped;
    try {
      value = this.start(shape, node);
      // An object is filled after the one that led to it, not inside it, so
      // the stack is no deeper for data that is. The loop takes in what it adds.
      for (const entry of this.found) this.fill(entry);
    } catch (thrown) {
      if (!(thrown instanceof Failure)) throw thrown;
      // Whatever led to an object that cannot be finished cannot be either.
      let { entry, failed } = thrown;
      this.failed.set(entry.shape, entry.object.$node, failed);
      while (entry.via) {
        failed = { path: entry.via.path, next: failed, flaw: failed.flaw };
        entry = entry.via.entry;
        this.failed.set(entry.shape, entry.object.$node, failed);
      }
      return { success: false, errors: [shapeError(node, failed)] };
    }
    this.finished.addAll(this.unfinished);
    return { success: true, value };
  }

  /** The object of a root: its own, or the one that a member of the union makes of it. */
  private start(shape: NamedShape, node: Term): Mapped {
    if (shape.kind === "object") return this.begin(shape, shape.name, node, undefined);
    const entry: Origin = { shape, object: { $shape: shape.name, $node: node }, via: undefined };
    // A union has a name only if each member is an object.
    return this.convert(node, shape.value, { entry, path: [] }) as Mapped;
  }

  /** An object for `shape` to describe `node`, whose properties are read later. */
  private begin(
    shape: ShapeModel,
    name: string | null,
    node: Term,
    via: Place | undefined,
  ): Mapped {
    const object: Mapped = { $shape: name, $node: node };
    // Not enumerable, so a copy of the object does not carry it.
    Object.defineProperty(object, "toJSON", { value: () => plain(object, []) });
    makers.set(object, shape);
    this.unfinished.set(shape, node, object);
    this.found.push({ shape, object, via });
    return object;
  }

  /** The object that `shape` makes of the node found at `place`. */
  private object(shape: ShapeModel, name: string | null, node: Term, place: Place): Mapped {
    const existing = this.finished.get(shape, node) ?? this.unfinished.get(shape, node);
    if (existing) return existing;
    const failed = this.failed.get(shape, node);
    if (failed)
      throw new Failure(place.entry, { path: place.path, next: failed, flaw: failed.flaw });
    return this.begin(shape, name, node, place);
  }

  private fill(entry: Entry): void {
    const lacking = missing(this.dataset, entry.object.$node, entry.shape.classes);
    if (lacking.length > 0)
      this.fail({ entry, path: [] }, this.isNot(entry.object.$node, describeInstance(lacking)));
    for (const property of entry.shape.properties)
      entry.object[property.name] = this.read(property, { entry, path: [property.name] });
    // Roots share objects, so no caller may change what another one sees.
    Object.freeze(entry.object);
  }

  private fail({ entry, path }: Place, reason: string): never {
    const { $node: node, $shape: shape } = entry.object;
    throw new Failure(entry, { path, flaw: { node, shape, reason } });
  }

  /** That a term is not what it should be, where its type is what tells. */
  private isNot(term: Term, what: string): string {
    const types = isNode(term) ? follow(this.dataset, TYPE, [term]) : [];
    return `${describeTerm(term)} is not ${what}${describeTypes(term, types)}`;
  }

  private read({ path, cardinality, value }: Property, place: Place): unknown {
    const terms = follow(this.dataset, path, [place.entry.object.$node]);
    const expect = (bounds: Bounds) =>
      checkCount(terms.length, bounds, "value", (reason) => this.fail(place, reason));
    const values = () => terms.map((term) => this.convert(term, value, place));
    switch (cardinality.kind) {
      case "one":
        expect({ min: 1, max: 1 });
        return values()[0];
      case "optional":
        expect({ min: 0, max: 1 });
        return values()[0];
      case "many":
        expect(cardinality);
        return Object.freeze(values());
    }
  }

  private convert(term: Term, type: ValueType, place: Place): unknown {
    const fail: Fail = (reason) => this.fail(place, reason);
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
        return this.object(shape, name, term, place);
      }
      case "undescribed":
        // Nothing says what the value should be, so no term fits.
        return mismatch();
      case "list": {
        const members = listMembers(this.dataset, term);
        if (!members) return fail(`${describeTerm(term)} is not a well-formed RDF list`);
        // SHACL counts value nodes, which are a set: a member that is repeated is one.
        checkCount(new Set(members.map(termKey)).size, type, "distinct list member", fail);
        return Object.freeze(
          members.map((member, position) =>
            this.convert(member, type.member, {
              entry: place.entry,
              path: [...place.path, position],
            }),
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

/** Stops the mapping unless what was found is within the bounds. `of` names what was counted. */
function checkCount(found: number, bounds: Bounds, of: string, fail: Fail): void {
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
