# Plan

The mapper turns shapes into TypeScript types and accessors. Each getter
checks the data it needs to return a value of the promised type or throws
`ShapeError`. Keep these checks lazy and synchronous. For example, a list
getter checks the list structure and converts each member. Whether that
list contains exactly the same people as a separate creator property is
a question for the application's SHACL validator.

Whole-graph validation and SHACL-SPARQL are outside the mapper's scope.
Keep the runtime model focused on reading values and document constraints
that the mapping leaves out.

Work through these in order, one change per commit with tests. See
[coverage.md](coverage.md) for what works today.

## 1. Fix the model and the types it produces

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
  A shared expression used by two siblings must expand twice. Return the
  type and the omitted constraints from one walk so the guard covers both.
  Test direct and mutual recursion, reuse by siblings and ordinary
  recursive `sh:node` references.

- **Union order.** Try specific matches before catch-alls, whatever
  produced them. A targetless shape accepts any node and `Term` accepts
  anything. Try those in that order after specific matches. Test
  `sh:or ( [ sh:minLength 3 ] ex:Book )` in both orders. An instance of
  the book's target class should get the book wrapper in either case.
- **Deactivation.** Select active property shapes in one place. Use it for
  ordinary properties, list recognition and the nested properties in step 4.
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

## 2. Keep JSON small and stop cycles

Five people who wrote five books together come to about 4 MB because
`toJSON` expands a shared node once for every route to it. Keep the ancestor
stack in `runtime.ts` and use two stopping rules, in order.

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

## 3. Make the website an acceptance test

Use `test/fixtures/org.shapes.ttl` for the acceptance test. It starts
as a copy of `org_website`'s `shape.ttl` at `68bda4b`. Evolve that fixture
in place and update the source order and mapping tests in `emit.test.ts`.
Keep a small extract of the site's data beside it so tests run without
the sibling checkout. Leave the example independent.

Write the shapes in the migration checklist below now. Add `:ReportShape`
to both `lode:involved` and the schedule member union. Put the targetless
shape for "No meeting." last in the schedule union and require one
`dc:description` on it. Test that a report still resolves to `:ReportShape`
and a note exposes its text.
Give the schedule and posted links each a maximum of one list. Keep
`lode:atTime` in `sh:ignoredProperties` on the closed meeting shape because
the date accessor follows a sequence path.

Use the site's `src/meetings.js` and `src/bibliography.js` to establish the
expected dates, ordering and citation fields. Compile a consumer through
the mapper and run it through the Node loader. Start with the reads that
work today and add assertions as each feature lands.

- For 2026-05-29 in `meetings.ttl`, expect 14:00 UTC and a schedule with
  the report `:reading:DSouza2026` and its eight authors in citation order.
- Keep both declarations of 2020-08-21. Its six posted links should be
  readable in order. Reading the schedule with `sh:maxCount 1` should
  throw because the meeting has two different lists.
- Follow `:reading:Collier2008` from `readings.ttl` to
  `:volume:Adriaans2008` in `volumes.ttl`. Check the edited volume and the
  order of its two editors. Add a subclass triple for the test in step 6.
- Read `:reading:Wakkary2017` through `lode:involved`. Its only type is
  `org:Reading`, so no member matches and the getter should throw.
- For the inline issue in `:reading:Verhoeven2014`, expect two people in
  `editorList` and an empty `editor` array. Both reads are well typed.
  The site checks agreement between the properties separately.

## 4. Finish nested properties and list counts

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

## 5. Improve property types and documentation

Add `sh:description` to doc comments, support the remaining `sh:nodeKind`
values and introduce a node type that can represent an IRI or a blank node
for `sh:class`. Keep the emitter, runtime and omitted-constraint notes in
agreement.

## 6. Resolve unions and subclasses together

Share class matching between `all()` and union selection. Follow
`rdfs:subClassOf` in the dataset, stop on cycles and return each node once.
For a union of shapes, try direct type matches first, then inherited
matches. Ordinary getters keep the fallbacks from step 1 and throw
`ShapeError` if no member accepts the value.

Use the same selection rules for `sh:or` and `sh:xone`. Choosing a wrapper
does not establish how many shapes the node conforms to. Leave that check
to an external validator.

With `bibo:EditedBook rdfs:subClassOf bibo:Book`, the edited volume in the
fixture should appear in `BookShape.all()` and resolve to
`EditedVolumeShape` in the chapter's `inBook` union, in either member order.
Test ties and missing matches separately.

## 7. Files, configuration and tooling

- Follow `owl:imports` and report dependencies as `watchedFiles`. Make the
  same shapes available to the compiler and loader.
- Start options with the naming strategy. The loader needs a way to read
  what the compiler passes to the mapper.
- Add a Vite plugin, then an editor extension that hands `.ttl` files to
  the TypeScript language server.
- Revisit `sh:and`, constraints on node shapes and the other target types
  for what they can add to generated types and accessors.

## Migrating org_website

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

**Site validation**

Keep the author and editor list checks on `org:Reading`. Also check editor
lists on every shape using `:Editor`, including edited volumes, issues and
proceedings that lack the `org:Reading` type. The site can express the
checks in Core SHACL with `sh:equals`. For example, the following property
compares the set of list members with the creators. It needs no accessor.

```turtle
sh:property [
  sh:path ( bibo:authorList [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ;
  sh:equals dc:creator
]
```

**Data**

- Reconcile duplicate schedules on 2018-06-15, 2020-08-21, 2022-02-11
  and 2022-06-03. Even the repeated entry for 2018-06-15 creates two list
  heads. On 2022-02-11 one entry says "No meeting." and the other lists
  two readings.
- Resolve `:reading:Askey2017`, `:reading:Wakkary2017` and
  `:reading:Poitou1997`. All three are typed only `:Reading` and the last
  two have no other properties.
- Supply the missing editors on the issue in `:reading:Verhoeven2014`.

**Code**

- Move to TypeScript 7.1 and ES modules. Use the `.shapes.ttl` extension,
  register the mapper in `tsconfig.json`, check with `--runExternalCode`
  and run the build with `--import shacl-content-mapper/register`.
- Replace the `getFirstObject` helpers in `src/rdf.js` with property reads.
- Read dates, schedules and links in `src/meetings.js` through the shapes.
  Keep `makeSubgraphFrom` for queries about the graph.
- Rewrite the converters in `src/bibliography.js` as direct code over typed
  objects. Compare the citation fields with the fixture before removing
  the field tables and their interpreter.

## Open questions

- When several `sh:or` members tie at the same priority, should declaration
  order decide or should the caller disambiguate?
- Should an unnamed complex path ever get an accessor automatically?
