# Plan

What to do next, in rough order. [coverage.md](coverage.md) has the full list
of what is and is not supported.

## Fixes

These come before anything new. One commit each, with tests.

- **Ignored constraints, the rest.** `sh:node ex:A, ex:B` uses one of the two
  and says nothing about the other, even when it is not described in the file.
  Constraints passed over inside a member of `sh:or`, or on the members of a
  list, are not named either. Name them all in the doc comment, and report
  every `sh:node` that is not described.
- **Two property shapes on one path.** Splitting constraints over several
  property shapes is ordinary SHACL, but it gives `dc:title` and `dc:title2`.
  A name shared only by property shapes with the same path should stay:
  `title` and `title2`.
- **Size of the JSON.** `toJSON` stops at a node that is already being written
  further up, so shared nodes are written once for every route to them. Five
  people who wrote five books together come to 4 MB. Stop at a shape that is
  already being written instead: a book's authors are in full, and their
  books are only `$shape` and `$node`. A blank node is still written in full,
  since a reference to one says nothing. The cost is that a widget's parts,
  being widgets, are references too.
- **`INF` in `sh:in`.** `sh:in ( "INF"^^xsd:double )` gives the type `NaN`,
  which does not exist. Use `number`.
- **README.** Shorten the Shapes section.

## Small steps

Each of these builds on code that already exists and fits in one commit.

1. **Nested `sh:property` in general.** It is recognised only for list
   members. A property shape with its own `sh:property` describes its values,
   which is what an inline shape already is in the model.
2. **List length.** Enforce `sh:minCount` and `sh:maxCount` on the member
   shape of a list. A minimum of 1 can be typed as `readonly [T, ...T[]]`.
3. **`sh:equals`, `sh:disjoint`, `sh:hasValue`.** All three compare the value
   nodes of a path, which the runtime can now compute. Check them when the
   property is read.
4. **`sh:description`** in doc comments, the remaining `sh:nodeKind` values,
   and a node type (IRI or blank node) so `sh:class` accepts blank nodes.

## Larger steps

5. **`validate(dataset)`.** Hand the embedded shapes to a SHACL engine and
   return its report. This covers value ranges, string constraints and
   property pairs without typing them. It is also where a property shape
   that only constrains, and so has no accessor, gets checked.
6. **Union discrimination.** When no target class matches, check each
   member structurally. This is where the runtime is stricter than SHACL.
7. **Shapes in several files.** Follow `owl:imports` and report the files
   as `watchedFiles`.
8. **Options**, starting with the naming strategy. The loader needs a way
   to read what the compiler passes to the mapper.
9. **A Vite plugin**, then an editor extension that hands `.ttl` files to
   the TypeScript language server.
10. `sh:and`, `sh:not`, `sh:closed`, constraints on node shapes, the other
    target types.
11. **Subclasses.** Not done: only a node's own `rdf:type` is compared with
    `sh:targetClass`, while SHACL also counts instances of subclasses. Follow
    `rdfs:subClassOf` in the dataset, both in `all()` and when telling union
    members apart, so that the two agree. A node can then match two members
    of a union: a `bibo:EditedBook` is also a `bibo:Book`. The member that
    targets the node's own type should win over one that matches through a
    superclass.

Value ranges, string constraints, `sh:not`, qualified value shapes and
SPARQL constraints will not become types. Step 5 is the answer for those.

## org_website

The site is the first real user. Before its code can move over:

**Shapes**

- Add property shapes for `bibo:authorList` and `bibo:editorList` to
  `shape.ttl`.
- Add a report shape and list it in `MeetingShape`. Three readings are
  typed `bibo:Report` and match no shape.
- Add `sh:maxCount 1` where a value is single, so those properties are not
  arrays. `sh:optional` has no effect on a property shape and can go.
- Describe the parts of a meeting that `MeetingShape` ignores: the schedule
  and posted links (lists), and the date, a sequence path over
  `lode:atTime`, `time:hasBeginning`, `time:inXSDDateTimeStamp`.
- Replace `:ListMatchConstraintComponent` with core SHACL:

  ```turtle
  sh:property [
    sh:path ( bibo:authorList [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ;
    sh:equals dc:creator
  ]
  ```

**Data**

- `reading:Askey2017`, `reading:Wakkary2017` and `reading:Poitou1997` are
  typed only `:Reading`; the last two have no other properties.
- An inline `bibo:Issue` near line 5186 of `readings.ttl` has a
  `bibo:editorList` but no `bibo:editor`.

**Code**

- Move to TypeScript 7.1 and ES modules, and run the build with
  `--import shacl-content-mapper/register`.
- Replace the `getFirstObject` helpers in `rdf.js` with property reads.
- Rewrite the converters in `bibliography.js` as direct code over typed
  objects. The field tables and the interpreter for them go away.
- Keep `makeSubgraphFrom`. It answers a question about the graph, not about
  a shape.

## Open questions

- How to name a property whose path is not a single predicate when the
  shape gives no `sh:name`. Today it is left out.
