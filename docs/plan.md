# Plan

> **A successful mapping gives you a fully materialized, type-safe object.**
> The mapper checks everything it needs to construct the generated TypeScript
> representation. Follow SHACL semantics wherever possible and document
> any differences. Mapping success makes no claim about SHACL conformance.

The checks are made where RDF enters the application: `from`, `all`,
`safeFrom` and `safeAll` map a node in full. The rest of step 1 is still
to do. Whole-graph validation and SHACL-SPARQL stay outside the library.
Keep the mapper independent of any validation engine.

See the [README comparison](../README.md#mapping-and-shacl-validation) and
[current coverage](coverage.md). Work through these steps in order, one
change per commit with tests.

## 1. Map eagerly at the API boundary

All four methods are synchronous. They construct the same objects and
differ only in how they select roots and handle mapping failures.

| Method                            | Success                    | Mapping failure                                                       |
| --------------------------------- | -------------------------- | --------------------------------------------------------------------- |
| `BookShape.from(store, node)`     | One `BookShape`            | Throw `ShapeError`                                                    |
| `BookShape.all(store)`            | All matching books         | Throw `ShapeError` and return no partial result                       |
| `BookShape.safeFrom(store, node)` | `{ success: true, value }` | `{ success: false, errors }`                                          |
| `BookShape.safeAll(store)`        | `{ values, errors: [] }`   | Return the successfully mapped books and errors for every failed root |

```ts
type Result<T> = { success: true; value: T } | { success: false; errors: readonly ShapeError[] };

interface MappingResult<T> {
  values: readonly T[];
  errors: readonly ShapeError[];
}
```

Expose `safeFrom` and `safeAll` on `Shape<T>` with these return types.
The single-node methods map the supplied node directly. The batch methods
select the same distinct targets, including any that will fail to map.
No targets means an empty result. With 99 good books and one malformed
book, `all` throws and `safeAll` returns 99 books plus errors for the other.

### Construction and errors

- Replace getters in `runtime.ts` with ordinary properties. Reuse the
  existing path, cardinality and conversion logic. Materialize every mapped
  property, including nested shapes and list members, before returning
  the root. A bad publisher fails the book even if the caller only wants
  its title. Keep `$shape` and `$node`.
- Within one call, key the cache by shape identity and RDF term. Register
  an object before descending so cycles can point back to it. Reuse a
  root's new objects across roots only after the whole root succeeds.
  Discard unfinished objects on failure.
- Cache mapping failures for the failing pair and each pair that depends
  on it along the active path. Store the cause and relative path so a
  later root gets its own error with the right prefix. Leave unrelated
  siblings alone. Test two roots sharing a broken child, a cycle through
  it and a third root sharing only a good sibling. Check that the broken
  child is mapped once and a fresh call can succeed after a repair.
- Give each `ShapeError` the requested root, offending node, shape,
  property path and reason. Include list positions where useful. The safe
  methods return mapping failures as data. Let unexpected exceptions
  propagate. Collecting one error per failed root is sufficient initially.
- Freeze completed shape objects, nested arrays and language strings
  before sharing them. Test that one root cannot modify a shared author's
  name or list through another. Leave RDF/JS terms alone. A JavaScript
  `Date` remains mutable even when frozen. Document that callers should
  copy dates before changing them.
- A snapshot captures the dataset at mapping time. Later dataset changes
  affect only subsequent calls. Property access, spreading and JSON
  serialization must perform no queries or conversions. Measure the cost
  of mapping a dense graph with shared nodes, including a shared failure.

### Examples and tests

Update the README, coverage notes and runtime tests when the API lands.
Show `all` for a build that must stop on a bad record. Use `safeAll` in
`example/main.ts` to keep the deliberately broken record visible without
catching errors around rendering.

```ts
const { values: books, errors } = BookShape.safeAll(store);
for (const error of errors) console.warn(error.message);
for (const book of books) renderBook(book);
```

Test all four methods through the loader. Compile a consumer that narrows
`safeFrom` by `success` and rejects access to `value` before narrowing.
Include both directions of the distinction in the README. A title can
map to a string despite a failed pattern. A node can conform to a union
member yet lack the target class the mapper uses to identify it.

## 2. Fix the model and the types it produces

First replace the separate `valueType()` and `ignored()` walks with one
traversal returning the type and omitted constraints together. Both the
recursion guard and documentation depend on making each decision once.

- **Property names.** Keep the existing fallbacks for different paths.
  Reserve every resulting name before numbering duplicates. For paths
  `ex:title`, `ex:title`, `ex:title2`, the second copy gets `title3`.
  Reordering the declarations must leave `title2` pointing at `ex:title2`.
  Use numbers only when the names still collide. Distinct `sh:name` values
  on the same path already give authors a way to avoid them.
- **Recursive constraints.** Keep named shape references as they are. A
  reference to a shape already registered by name ends the expansion.
  The gap is in expressions such as `_:a sh:or ( _:a ex:Book )`, which can
  recurse through both `valueType()` and `ignored()` without ever calling
  `reference()`.

  Extend the `inProgress` guard in `reference()` to cover blank-node shapes
  and constraint expressions. Track active expansions by RDF term kind
  and value. On re-entry, stop that branch, use `Term` for
  the unresolved value and mention the recursive constraint in the
  property's doc comment. Remove the key on return, including on error.
  A shared expression used by two siblings must expand twice.
  Test direct and mutual recursion, reuse by siblings and ordinary
  recursive `sh:node` references.

- **Union order.** Match explicit enum members, datatypes and target
  classes before broader cases. Then try a list candidate (`rdf:nil` or a
  node with `rdf:first`), a bare IRI, a targetless shape and finally
  `Term`. Respect node-kind restrictions throughout. Test a typed book
  against each applicable fallback in both orders, including
  `sh:or ( [ sh:minLength 3 ] ex:Book )`.
- **Selection is final.** Choose the member before constructing it. A
  failed book must fail the root even if a later member accepts any term.
  Include the chosen member and its failing property in the error. This
  also makes it safe to reuse failures across roots within a call.
- **Deactivation.** Select active property shapes in one place. Use it for
  ordinary properties, list recognition and the nested properties in step 5.
  A deactivated member constraint must neither turn a value into a list nor
  reject a member.
- **Numbers in `sh:in`.** Share numeric conversion with the runtime. Emit
  a numeric literal type for a finite result and `number` otherwise. Compile
  examples with `INF`, `-INF`, `NaN` and overflow. Keep checking membership
  against the original RDF terms.
- **Omitted constraints.** Record what was actually used at each level.
  Today the doc comment silently drops unsupported `sh:nodeKind` values and
  list-member counts because those predicates are handled elsewhere.
  Remove each warning when the corresponding check is implemented.

## 3. Keep JSON small and stop cycles

Five people who wrote five books together come to about 4 MB because
`toJSON` expands a shared node once for every route to it. Serialize the
objects built in step 1. Keep the ancestor stack local to serialization
and use two stopping rules, in order.

1. If the same shape and RDF node are already on the stack, write only
   `$shape` and `$node`. This also stops cycles through blank nodes.
2. For a named RDF node, stop at any earlier occurrence of the same shape.
   Expand a new blank node in full, since its identifier alone says little.

A book's authors appear in full and their books are references. A widget's
named parts are references too, even in a tree. Document that tradeoff
when shortening the README's Shapes section. Update the widget test, cover
a blank node pointing to itself and two pointing to each other, and put a
size limit on the five-book example with named nodes. Accept that a dense
graph of blank nodes can still grow just as large. The first rule guarantees
termination on cycles, with no general bound on output size.

## 4. Test the complete mapping flow with small shapes

Use [small.shapes.ttl](../test/fixtures/small.shapes.ttl) and
synthetic data. Compile a TypeScript consumer through the mapper and run
it with the Node loader against the same fixture. Add small, isolated
shapes for cases that need different constraints. Keep the existing
`org.shapes.ttl` emitter tests independent of this work.

- Map a widget with a maker, an inline origin and ordered steps. Check
  that the maker's name agrees with the sequence path and repeated steps
  stay in order. A lowercase label still maps despite the pattern.
- Use `part` and its inverse `partOf` to check that following the cycle
  returns the same object. Keep an unrelated valid widget in the batch.
- Give two widgets a shared maker with no required name. Expect
  `safeAll()` to return the unrelated widget and identify both failed
  roots. Repair the maker and confirm that a new call maps all three.
- Add cases for nested fields, node kinds and class hierarchies as the
  following steps land. No site checkout or data cleanup is required.

## 5. Finish nested properties and list counts

- Keep the current precedence for list members, `sh:node`, `sh:or`,
  `sh:xone`, `sh:in`, `sh:datatype` and `sh:class`. Use general nested
  `sh:property` as the final choice before falling back to `Term`. Group
  all active nested properties into one inline shape. Beside `sh:node`,
  keep the referenced interface and report the extra `sh:property` in
  the doc comment. Test both cases.
- Apply `sh:minCount` and `sh:maxCount` on the member shape to the
  [distinct value nodes](https://www.w3.org/TR/shacl/#value-nodes) reached
  by `rdf:rest*/rdf:first`. Count RDF terms before conversion. The list
  `( ex:ada ex:ada )` returns two entries, passes `sh:maxCount 1` and fails
  `sh:minCount 2`. A positive minimum permits `readonly [T, ...T[]]`.
  Test an absent list and an empty list separately.

## 6. Improve property types and documentation

- Add `sh:description` to doc comments and support the remaining
  `sh:nodeKind` values. Keep the emitter and omitted-constraint notes
  in agreement with the runtime.
- For `sh:class` with exactly one target shape, keep the existing shape
  type. Otherwise widen the current `IRI` string to `IRI | BlankNode`,
  preserving strings for named nodes and RDF/JS terms for blank nodes.
  Keep `IRI` when `sh:nodeKind sh:IRI` restricts that fallback. Test both
  zero and multiple target shapes. Flag the widening in the README so
  callers know when to narrow before using a string.
- Leave `sh:hasValue` to external validation for now. A required member
  does not determine the other members of an array. Revisit it alongside
  `sh:maxCount 1` if we want a required literal type for a single value.

## 7. Resolve unions and subclasses together

Share class matching across `all()`, `safeAll()` and union selection. Follow
`rdfs:subClassOf` in the dataset, stop on cycles and return each node once.
For a union of shapes, try direct type matches first, then inherited
matches. Keep the fallbacks from step 2. If no member accepts the value,
fail the root with a `ShapeError` at that property.

Use the same selection rules for `sh:or` and `sh:xone`. Selecting a type
does not establish how many shapes the node conforms to. Leave that check
to an external validator.

In a test shape, put `WidgetShape` and `GearShape` in a union. With
`ex:Gear rdfs:subClassOf ex:Widget`, an instance of `ex:Gear` should appear
in `WidgetShape.all()` and map to `GearShape` in either union order.
Test ties and missing matches separately.

## 8. Files, configuration and tooling

- Follow `owl:imports` and report dependencies as `watchedFiles`. Make the
  same shapes available to the compiler and loader.
- Start options with the naming strategy. The loader needs a way to read
  what the compiler passes to the mapper.
- Add a Vite plugin, then an editor extension that hands `.ttl` files to
  the TypeScript language server.
- Revisit `sh:and`, constraints on node shapes and the other target types
  for what they can add to generated types and mapped values.

## Open questions

- When several `sh:or` members tie at the same priority, should declaration
  order decide or should the caller disambiguate?
- Should an unnamed complex path ever get a field automatically?

## Later migration of org_website

These notes are for the site migration. None of the mapper steps depends
on completing it. When the migration starts, use a small extract of the
site data and a copy of its shapes to reproduce the cases below. Compare
the output with `src/meetings.js` and `src/bibliography.js`.

Port the tested shapes from the fixture. Keep validation in the site's
`make check` using its existing SHACL CLI. Run it on the joined `graph.ttl`
so references across files resolve, and update the shapes filename when
renaming it for the mapper.

**Shapes**

- Add `:AuthorList` and `:EditorList` to the site's shapes file, for
  `bibo:authorList` and `bibo:editorList`.
- Add a report shape to `MeetingShape`'s union for `Bajohr2025`,
  `DSouza2026` and `Liu2026`.
- Add `sh:maxCount 1` where a value is single. Remove `sh:optional`, which
  has no effect on a property shape.
- Describe the schedule and posted links as lists. Allow schedule entries
  such as `[ dc:description "No meeting." ]` alongside readings. Give the
  meeting date the name `date` and the path
  `( lode:atTime time:hasBeginning time:inXSDDateTimeStamp )`.
- Include reports in the schedule union. Put the targetless note shape
  last and require one `dc:description`. Limit the schedule and posted
  links to one list each. Keep `lode:atTime` in `sh:ignoredProperties` on
  the closed meeting shape because the date field uses a sequence path.

**Acceptance cases**

- For 2026-05-29 in `meetings.ttl`, expect 14:00 UTC and a schedule with
  the report `:reading:DSouza2026` and its eight authors in citation order.
- With both declarations of 2020-08-21, expect `safeFrom` to report two
  schedules where only one is allowed. In a separate case with a single
  schedule, check that the six posted links retain their order.
- Follow `:reading:Collier2008` from `readings.ttl` to
  `:volume:Adriaans2008` in `volumes.ttl`. Check the edited volume and the
  order of its two editors.
- Map a meeting involving `:reading:Wakkary2017`. Its only type is
  `org:Reading`, so no member of the `lode:involved` union matches.
  Check that the error identifies the meeting and the failing property.
  Test the schedule separately with that reading only in the list. The
  targetless note shape wins by default, so expect an error identifying
  the reading, the selected note shape and the missing `dc:description`.
- For the inline issue in `:reading:Verhoeven2014`, expect two people in
  `editorList` and an empty `editor` array. Both fields are well typed.
  The site checks agreement between the properties separately.

**Site validation**

Keep the author and editor list checks on `org:Reading`. Also check editor
lists on every shape using `:Editor`, including edited volumes, issues and
proceedings that lack the `org:Reading` type. The site can express the
checks in Core SHACL with `sh:equals`. For example, the following property
compares the set of list members with the creators. It adds no field to
the mapped object.

```turtle
sh:property [
  sh:path ( bibo:authorList [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ;
  sh:equals dc:creator
]
```

**Data prerequisites for the site build**

Before switching the build to `MeetingShape.all()`, run `safeAll()` on
the joined graph and report every failed meeting. Fix the data and repeat
until all meetings map. One broken shared node can fail several meetings.
Keep the negative test cases in the fixture.

At `68bda4b`, checking the schedules and `lode:involved` types of 465
meetings identifies at least seven that would fail under the proposed
shapes, even with `:ReportShape` added.

- Reconcile duplicate schedules on 2018-06-15, 2020-08-21, 2022-02-11
  and 2022-06-03. Even the repeated entry for 2018-06-15 creates two list
  heads. On 2022-02-11 one entry says "No meeting." and the other lists
  two readings.
- Resolve `:reading:Askey2017`, `:reading:Wakkary2017` and
  `:reading:Poitou1997` for the meetings on June 2, 23 and 30 of 2017,
  respectively. All three are typed only `:Reading` and the last two have
  no other properties.

The separate site validation check also needs the missing editors on the
issue in `:reading:Verhoeven2014`. This does not block mapping.

**Code**

- Move to TypeScript 7.1 and ES modules. Use the `.shapes.ttl` extension,
  register the mapper in `tsconfig.json`, check with `--runExternalCode`
  and run the build with `--import shacl-content-mapper/register`.
- Replace the `getFirstObject` helpers in `src/rdf.js` with mapped fields.
- Use mapped dates, schedules and links in `src/meetings.js`.
  Keep `makeSubgraphFrom` for queries about the graph.
- Rewrite the converters in `src/bibliography.js` as direct code over typed
  objects. Compare the citation fields with the fixture before removing
  the field tables and their interpreter.
