# Plan

What to do next, in rough order. [coverage.md](coverage.md) has the full list
of what is and is not supported.

## Fixes

These come before anything new. One commit each, with tests.

- **Own properties.** Accessors are on the prototype, so `{ ...book }.title`
  has a type but is `undefined`. Define the getters on each object. Copying
  an object then reads every property, and throws if one breaks the shape.
  Add a `toJSON` in the same commit: each read makes a new object, so
  `JSON.stringify` would otherwise recurse on cyclic data until the stack
  overflows. It writes nested shapes in full, and only `$shape` and `$node`
  for a node that is already being written further up.
- **Colliding names.** When `dc:title` and `schema:title` are in one shape,
  the first written becomes `title` and the other `title2`, so reordering the
  Turtle swaps them. Name each by its predicate as written in `sh:path`
  instead: `book["dc:title"]`, `book["schema:title"]`, and no `title`. That
  cannot clash with a camel-cased name. A predicate written as a full IRI is
  named by that IRI. Two property shapes with the same path still need a
  number.
- **Undefined shapes.** `sh:node ex:PersonShap` exports an empty interface
  when nothing in the file describes `ex:PersonShap`. Emit a type name that
  does not resolve, mapped to the reference, so that TypeScript reports it
  there. The same goes for members of `sh:or` and `sh:xone`. A mapper
  diagnostic will not do: it hides every other type error in the project.
  The name must be one that cannot exist, such as
  `PersonShap_is_not_described_in_this_file`, because `Event` or `Text` would
  resolve to the DOM type. Until shapes can span files (step 7), a shape
  described in another file is reported too.
- **Drop `dash:ListShape`.** The nested property shape with the list-member
  path already marks a list, in core SHACL. Do this before the error above,
  so that it needs no exception.
- **`sh:nodeKind` beside other constraints.** It is ignored next to `sh:node`
  or `sh:or`, so a blank node is accepted where the shape says `sh:IRI`. Five
  property shapes in `org.shapes.ttl` do this, `:Author` and `:Publisher`
  among them. Check it when the property is read.
- **Ignored constraints.** Only one kind of constraint decides a property's
  type. With both `sh:node` and `sh:class`, `sh:class` is ignored without a
  word. List what was ignored in the doc comment, as unsupported constraints
  already are. `sh:nodeKind` is not listed once it is checked.
- **Lexical forms.** The README says these are checked, but `"1.5"` and
  `"0x10"` are accepted as `xsd:integer` and `"March 7"` as `xsd:dateTime`,
  while `"INF"`, a valid `xsd:double`, is rejected. Check a literal against
  the lexical form of its datatype before converting it. A dateTime without a
  timezone is read in the machine's local zone; read it as UTC, so that the
  result is repeatable.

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
