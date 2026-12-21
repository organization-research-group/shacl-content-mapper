# shacl-content-mapper

A TypeScript 7.1 [content mapper](https://www.typescriptlang.org/docs/handbook/content-mappers/introduction.html)
for RDF. Import SHACL shapes written in Turtle and get types for them, plus a
runtime built from the same model. Nothing is generated on disk.

> **Our goal is for every successful mapping to return a fully materialized,
> type-safe object.** The mapper checks what it needs to construct the
> generated TypeScript representation, following SHACL semantics wherever
> possible. Mapping success makes no claim about SHACL conformance.

A node is mapped in full, with every node it leads to, before it is
returned. `from()` and `all()` throw a `ShapeError` if one does not fit;
`safeFrom()` and `safeAll()` return it. [docs/plan.md](docs/plan.md) has
what comes next.

<!-- prettier-ignore -->
```ts
import { RecordShape } from "./music.shapes.ttl";

for (const record of RecordShape.all(store)) {
  record.title;   // string                 sh:datatype xsd:string, sh:minCount 1, sh:maxCount 1
  record.artist;  // GroupShape             sh:node :GroupShape
  record.tracks;  // readonly TrackShape[]  sh:node :TrackShape, sh:minCount 1
  record.titel;   // compile error
}
```

## Mapping and SHACL validation

The mapper answers “Can I represent this data as the generated TypeScript
type?” A separate validator answers “Does the data conform to the shapes?”
The mapper runs without a validation engine.

| Constraint                   | Mapper today                                      | [SHACL validator](https://www.w3.org/TR/shacl/)                |
| ---------------------------- | ------------------------------------------------- | -------------------------------------------------------------- |
| `sh:minCount`, `sh:maxCount` | Counts distinct value nodes for mapped properties | Counts distinct value nodes for all applicable property shapes |
| `sh:datatype`                | Checks datatype and converts supported literals   | Checks datatype and applicable lexical rules                   |
| `sh:nodeKind`                | Checks all six kinds                              | Checks all six kinds                                           |
| `sh:in`                      | Checks membership and converts the value          | Checks membership                                              |
| `sh:node`                    | Maps the node with the referenced shape           | Checks conformance to the referenced shape                     |
| `sh:or`                      | Selects a union member                            | Requires at least one conforming member                        |
| `sh:xone`                    | Selects a union member                            | Requires exactly one conforming member                         |
| `sh:pattern`, `sh:closed`    | Leaves these unchecked                            | Checks the pattern or allowed predicates                       |
| `sh:sparql`                  | Outside scope                                     | Requires SHACL-SPARQL support                                  |

A title can map to a string even if it fails a pattern. Conversely, a
publisher can satisfy a union member's constraints yet lack the `rdf:type`
the mapper uses to select that member. See [coverage](docs/coverage.md)
for supported constraints and limitations.

## Run it

Needs Node.js 22.18 or later.

```sh
npm install
npm test            # builds the mapper, then runs the tests
npm run typecheck   # tsc --runExternalCode on example/, through the mapper
npm start           # runs example/main.ts with the runtime loader
npm run lint        # ESLint
npm run format      # rewrites files with Prettier
```

typescript-eslint reads code through the TypeScript 6 API, so `typescript` is
an alias for `@typescript/typescript6` here, and TypeScript 7 is installed as
`@typescript/native`. `tsc` is TypeScript 7.

In a project of your own, register the mapper in `tsconfig.json` (see
`example/tsconfig.json`), pass `--runExternalCode` to `tsc`, and start Node
with `--import shacl-content-mapper/register`.

The example uses two Turtle files:

- `music.shapes.ttl` describes records, tracks and songwriters with the
  [Music Ontology](http://musicontology.com/), FOAF and Dublin Core Terms.
- `data.ttl` has _Surf's Up_ and one record that breaks its shape.

## Layout

A Turtle file is compiled to a model, and the model is used twice.

```
x.shapes.ttl
    │  compile/turtle.ts            N3.js parse, with source positions
    ▼
  quads + positions
    │  compile/shacl.ts      the only code that interprets SHACL
    ▼
  model (ir.ts)                    plain JSON
    ├─ compile/emit.ts             virtual .ts module + span mappings   (type checking)
    └─ runtime/                    objects over an RDF/JS dataset        (execution)
```

The source is in `src/`.

```text
ir.ts                  model types and the helpers both halves share
namespaces.ts          RDF, RDFS, SH, XSD
protocol.ts            the content mapper protocol of tsc

server.ts              the process that tsc starts
register.ts, loader.ts Node module hooks
runtime.ts             what a consumer imports, exported by name from runtime/

compile/               Turtle to virtual declarations, or to the source of a module
  turtle.ts            parsing, with source positions
  n3-tokens.d.ts       declarations for the token hooks of N3.js
  graph.ts             queries on the store, list cells, property paths
  declarations.ts      what the shapes declare: active properties, counts, targets
  shacl.ts             buildModel: what those declarations come to
  names.ts             names of properties and exports
  emit.ts              shape model to TypeScript
  fragment.ts          text with span mappings, quoted keys and doc comments
  transform.ts         entry points for the server and the loader

runtime/               model and dataset to application objects
  shape.ts             Shape<T>, instantiate, and which nodes are targets
  mapping.ts           one call: the queue, what it remembers, conversion, toJSON
  errors.ts            ShapeError, result types, the wording of a failure
  unions.ts            which member of a union a term is read as
  paths.ts             following a path, RDF lists, questions of one term
  literals.ts          literal to value, and the types of those values
```

A mapper only covers type checking, so the Node hooks provide the value at
runtime. Both go through `compile/transform.ts`, which a bundler plugin could
call as well.

Only `compile/` imports the Turtle parser. The runtime does not import
`compile/`, and neither do `ir.ts`, `namespaces.ts` and `protocol.ts`, which
both halves use. `npm run lint` fails on an import that breaks this.

### Reading order

Start with `ir.ts`, the model that everything else makes or reads. Then
follow an import one of two ways.

1. **Type checking.** `server.ts` calls `compile/transform.ts`. For shapes
   that runs `parseTurtle` in `turtle.ts`, `buildModel` in `shacl.ts` and
   `emitTypes` in `emit.ts`. Look in `graph.ts` for how a path is parsed,
   `declarations.ts` for what is read of a shape before its type is decided,
   `names.ts` for how a property is named, and `fragment.ts` for how a
   generated identifier maps back to the Turtle.
2. **Execution.** `register.ts` installs `loader.ts`, which calls
   `compile/transform.ts` as well. The module it emits embeds the model and
   calls `instantiate`. `runtime.ts` lists the public API.
   `runtime/shape.ts` has the four methods, and `runtime/mapping.ts` the
   queue, the caching and the serialization. `runtime/paths.ts` shows how a
   path is followed.

The types and the runtime come from one model, and choices both must agree
on (cardinality, how a literal is represented) are stored in the model as
tags that both switch over. Mapping a node checks what each type claims, so
the types do not depend on a separate validator. Data that does not fit
raises a `ShapeError` at the property that is wrong.

## Shapes

| SHACL                                          | Type                                                       | Checked                                        |
| ---------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| `sh:minCount 1`, `sh:maxCount 1`               | `T`                                                        | exactly one value                              |
| `sh:maxCount 1`                                | `T \| undefined`                                           | at most one value                              |
| otherwise                                      | `readonly T[]`                                             | `sh:minCount`, `sh:maxCount`                   |
| `sh:datatype`, common XSD types                | `string`, `number`, `boolean`, `Date`                      | datatype, lexical form                         |
| `sh:datatype rdf:langString`                   | `LangString`                                               | datatype                                       |
| `sh:datatype`, anything else                   | RDF/JS `Literal`                                           | datatype                                       |
| `sh:node`                                      | the shape's interface                                      | value is an IRI or blank node                  |
| `sh:or`, `sh:xone`                             | union                                                      | the member with the closest claim to the value |
| nested `sh:property` with the list-member path | `readonly T[]`, in list order                              | well-formed list, members, their count         |
| `sh:in`                                        | union of literal types                                     | membership                                     |
| `sh:class`                                     | the one shape targeting the class, else `IRI \| BlankNode` | term kind                                      |
| `sh:nodeKind`                                  | `IRI`, `BlankNode`, `Literal`, or two of them              | kind of term                                   |
| `sh:nodeKind` beside one of the above          | that type                                                  | also the kind of term                          |
| any other nested `sh:property`                 | an object type with those properties                       | value is an IRI or blank node, each property   |
| none of these                                  | RDF/JS `Term`                                              | nothing                                        |

A literal must have the lexical form of its datatype: `"1.5"` is not an
`xsd:integer`, and `"INF"` is an `xsd:double`, read as `Infinity`. An
`xsd:dateTime` without a timezone is read as UTC.

A named node shape becomes an interface and a value of the same name. A
blank-node shape is written inline. Every object has `$node` (the RDF/JS
term) and `$shape` (the shape's name, or `null`), which narrows unions.

The value has four methods. All are synchronous and make the same objects.

| Method                              | Maps                              | A node that does not fit                                      |
| ----------------------------------- | --------------------------------- | ------------------------------------------------------------- |
| `BookShape.from(dataset, node)`     | the node given, whatever its type | throws `ShapeError`                                           |
| `BookShape.all(dataset)`            | each node of a target class, once | throws the `ShapeError` of the first                          |
| `BookShape.safeFrom(dataset, node)` | as `from`                         | `{ success: false, errors }`, else `{ success: true, value }` |
| `BookShape.safeAll(dataset)`        | as `all`                          | `{ values, errors }`, with one error for each target left out |

Use `all` in a build that must stop at a bad record, and `safeAll` to go on
with the rest:

```ts
const { values: books, errors } = BookShape.safeAll(store);
for (const error of errors) console.warn(error.message);
for (const book of books) renderBook(book);
```

A node fits only if every node it leads to fits, so a publisher with two
names fails each book it published. Within a call it is read once, and
each of those books gets its own error. A `ShapeError` has the `root` that was
asked for, the `node` and `shape` with the value that does not fit, the
`path` from the root to it (property names, and positions in RDF lists) and
the `reason`:

```
PublisherShape.name of <…publisher:Example>: expected at most 1 value(s), found 2 (publisher.name of <…reading:Doe2020>)
```

A reference to a named shape that the file says nothing about, in `sh:node`,
`sh:or` or `sh:xone`, is a type error at the reference:

```
x.shapes.ttl(5,47): error TS2304: Cannot find name 'PersonShap_is_not_described_in_this_file'.
```

A shape described in another file is reported too, because shapes cannot yet
span files. At runtime, a value of such a property fails the mapping.

Properties are plain values on the object itself, so `{ ...book }` copies
them and nothing is read from the dataset afterwards. Within one call, a
node that several objects refer to is one object, and a cycle in the data is
a cycle of objects. Objects, their arrays and language strings are frozen.
A `Date` cannot be, so copy one before changing it, and RDF/JS terms are
left as the dataset gave them.

`JSON.stringify` writes a nested object in full, with two exceptions. A named
node has only `$shape` and `$node` when an object of its shape is already
being written further up: a book's authors are whole, and the books of each
author are named. This keeps a node from being written once for every way to
it, at a price: a widget's named parts are only named too, even in a tree, so
serialize a part by itself to have it whole. A blank node is written in full,
since its identifier says little, unless that same node is being written
further up. Both rules end a cycle. A dense graph of blank nodes can still
come out very large.

One constraint decides a property's type: the first that is present of a
nested list-member property, `sh:node`, `sh:or`, `sh:xone`, `sh:in`,
`sh:datatype` and `sh:class`, and after those, all other nested `sh:property`
together. With both `sh:node` and `sh:class`, `sh:class` is not checked, and
beside `sh:node` nested properties are not read. Only one value of the
constraint is used: `sh:node ex:A, ex:B` gives the type of one shape. What is left out like this, and `sh:` constraints
that are not supported, are named in the property's doc comment, so they show on
hover. The comment starts with the property's `sh:description`, if it has one.

`sh:nodeKind` alone gives the term as it is. An IRI is a string, typed `IRI`.
A blank node or a literal is the RDF/JS term, so with `sh:BlankNodeOrIRI` test
for a string before using one.

`sh:class` is the interface of the shape that targets the class when exactly
one does. With none, or several, the value is known only to be a node, so it is
typed `IRI | BlankNode` in the same way, and its class is not checked. This
used to be `IRI` alone, which rejected blank nodes. Add `sh:nodeKind sh:IRI`
to keep a plain string.

### Names and paths

A property is named by `sh:name`, camel-cased, or else by the local name of
its path. All seven forms of SHACL property path are supported. One that is
not a single predicate has no local name, so it needs `sh:name`:

```turtle
sh:property [
  sh:path ( lode:atTime time:hasBeginning time:inXSDDateTimeStamp ) ;
  sh:name "date" ;
  sh:datatype xsd:dateTimeStamp ;
  sh:minCount 1 ; sh:maxCount 1
]
```

That gives `meeting.date: Date`. A path yields each node it reaches once.

Two paths in a shape that would get the same name both take the local
name of the path. If those are the same too, as with `dc:title` and
`schema:title`, each is named by its predicate as the Turtle writes it:
`book["dc:title"]` and `book["schema:title"]`, with no `book.title`. Renaming
the prefix renames the property. A predicate written as `<...>` is named by
the IRI. Property shapes with the same path are told apart by a number:
`title` and `title2`.

### Lists

Paths yield sets, so they cannot keep the order of an RDF list. A list is
recognised by a nested property shape with the list-member path, which also
types the members, and is read cell by cell:

```turtle
sh:property [
  sh:path bibo:authorList ;
  sh:maxCount 1 ;
  sh:property [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:node :PersonShape ]
]
```

That gives `authorList: readonly PersonShape[] | undefined`, in list order.

`sh:minCount` and `sh:maxCount` on the nested property shape count the
distinct members of the list, as SHACL counts value nodes. `( :ada :ada )`
comes back as two entries and counts as one: it passes `sh:maxCount 1` and
fails `sh:minCount 2`. A property with no list is not checked this way. An
empty list is. With a minimum of one or more the type is
`readonly [T, ...T[]]`, so the first member needs no check.

### Unions

In a union, the mapper uses `sh:targetClass` to distinguish shapes. It
takes the member with the closest claim to a value, wherever that member
is written. A literal of the member's datatype, one of its `sh:in` values
and a node whose `rdf:type` is its target class come first. Next is a node
whose type is a subclass of the target class, by `rdfs:subClassOf` in the
data. Then come a list, a kind of term, a shape with no target class and a
`Term`, in that order. Of two members with as close a claim, the first is
taken: a node with the types of both, or one whose type is below both, gets
the shape written first. How far below is not compared.

`all()` and `safeAll()` find their targets the same way, so they include the
instances of subclasses, each node once.

The choice is final. A node of a book's class that does not fit `BookShape`
fails, even if a later member would take any term.

## Editor support

Shape and property names are mapped back to the Turtle for hover,
go-to-definition and references. Rename is excluded: `BookShape` and
`:BookShape` are spelled differently, so a mapped rename would corrupt the
source.

`test/editor.test.ts` checks this against `tsc --lsp --stdio`. The
language server only runs a mapper when `initialize` carries
`initializationOptions: { runExternalCode: true }` and the mapper package is
inside an open workspace folder. No editor extension is included; for
VS Code, see `dhtml-vscode` in the sample mapper below.

## Protocol notes

- The schema is `node_modules/@typescript/native/schemas/contentmapper.schema.json`.
  See also the
  [implementation guide](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html)
  and Daniel Rosenwasser's
  [sample mapper](https://github.com/DanielRosenwasser/content-mapper-sample).
- Compound extensions work, so `.shapes.ttl` leaves other `.ttl` files alone.
- While a mapper reports a diagnostic, `tsc` reports no type errors for the
  project at all. Diagnostics are therefore used only for a file that cannot
  be read as shapes: a Turtle syntax error (`error shacl1`), and a
  `sh:minCount` or `sh:maxCount` that is not a non-negative integer
  (`error shacl2`), each at its Turtle position. The loader throws for the
  same two, a `SyntaxError` or a `SchemaError`, when the file is imported.
  Anything else wrong in a shapes file becomes a type error in the generated
  module, mapped back to the Turtle.
- Several virtual spans may map to one original span.
- With `--incremental`, output is cached by package name and version. While
  changing the mapper, bump the version or pass `--force`.
- N3.js has no positions on quads. `compile/turtle.ts` gets them from the parser's
  `onToken` callbacks (N3.js 2.11) and a data factory that records what it
  creates.
