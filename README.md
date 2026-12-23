# shacl-content-mapper

A TypeScript 7.1 [content mapper](https://www.typescriptlang.org/docs/handbook/content-mappers/introduction.html)
for RDF. Import SHACL shapes written in Turtle, and they give you two things:

- **Compile-time guarantees.** Each shape is a TypeScript type. `tsc` and your
  editor catch code that does not agree with the shapes.
- **Runtime validation.** Each shape is also a schema, much as in
  [Zod](https://zod.dev/), with checks translated from its SHACL constraints.
  Data that does not fit its type is an error, and is never returned.

Both come from one model of the shapes, so they cannot disagree. Nothing is
generated on disk.

This shape from the [example](example/music.shapes.ttl) describes a track on a
record:

```turtle
:TrackShape
    a sh:NodeShape ;
    sh:property :Title ;
    sh:property [ sh:path mo:track_number ; sh:name "number" ; sh:datatype xsd:integer ; sh:minCount 1 ; sh:maxCount 1 ] ;
    sh:property [ sh:path dcterms:creator ; sh:name "songwriters" ; sh:node :PersonShape ; sh:minCount 1 ] .
```

Mistakes in the code are found before it runs, and mistakes in the data when
it is read:

<!-- prettier-ignore -->
```ts
import { RecordShape } from "./music.shapes.ttl";

const record = RecordShape.from(store, "http://example.org/SurfsUp");

for (const track of record.tracks) {
  track.songwriters.map((person) => person.name); // string[]

  track.songwriter;
  //    ~~~~~~~~~~ Property 'songwriter' does not exist on type 'TrackShape'.
  //               Did you mean 'songwriters'?

  track.songwriters.name;
  //                ~~~~ Property 'name' does not exist on type 'readonly PersonShape[]'.

  track.number.toUpperCase();
  //           ~~~~~~~~~~~ Property 'toUpperCase' does not exist on type 'number'.
}

RecordShape.from(store, "http://example.org/Smile");
// ShapeError: RecordShape.issued of <http://example.org/Smile>:
// expected exactly 1 value(s), found 0
```

A record is checked in full before you get it, with every track and
songwriter it leads to. `from()` and `all()` throw a `ShapeError`, and
`safeFrom()` and `safeAll()` return the errors as data.
[example/main.ts](example/main.ts) uses `safeAll()` to print one record and
report the other.

The mapper checks what the types need, and that is not all of SHACL. It leaves
`sh:pattern` and `sh:closed`, for example, to a
[separate validator](#mapping-and-shacl-validation).

## Use it in a project

You need Node.js 22.18 or later, TypeScript 7.1 and ES modules. The mapper is
not on npm yet, so clone this repository beside your project and run
`npm install` in it, which also builds it. Then, in your project:

```sh
npm install ../shacl-content-mapper n3
npm install --save-dev typescript@^7.1.2 @types/n3 @types/node@22
```

Set `"type": "module"` in `package.json`, and name the mapper in
`tsconfig.json`, beside `compilerOptions`:

```json
{
  "compilerOptions": {
    "module": "nodenext",
    "target": "es2023",
    "strict": true,
    "noEmit": true,
    "types": ["node"]
  },
  "contentMappers": [{ "package": "shacl-content-mapper" }]
}
```

Give your shapes a name that ends in `.shapes.ttl`. A mapper is a program that
`tsc` starts, so type checking needs a flag. Running the code needs a hook that
loads the shapes:

```sh
npx tsc --runExternalCode
node --import shacl-content-mapper/register main.ts
```

If you compile to JavaScript, copy the `.shapes.ttl` files into the output as
well. `tsc` leaves them out, and the hook reads them where they are imported.

The data can be in any RDF/JS dataset, such as the `Store` of N3.js 2.x.

typescript-eslint still needs the TypeScript 6 API. This repository installs
both versions, under the names in [package.json](package.json): `typescript` is
an alias for `@typescript/typescript6`, and TypeScript 7 is
`@typescript/native`, which provides `tsc`.

## Mapping and SHACL validation

> **Every successful mapping returns a fully materialized object that satisfies
> its generated TypeScript type.** Mapping success makes no claim about SHACL
> conformance.

The mapper establishes the identity and structure of the objects it returns.
It checks class membership, cardinality, node kinds and the constraints needed
to construct their TypeScript representations. A separate validator establishes
conformance to the complete shapes graph.
The mapper runs without a validation engine.

| Constraint                   | Mapper today                                      | [SHACL validator](https://www.w3.org/TR/shacl/)                |
| ---------------------------- | ------------------------------------------------- | -------------------------------------------------------------- |
| `sh:minCount`, `sh:maxCount` | Counts distinct value nodes for mapped properties | Counts distinct value nodes for all applicable property shapes |
| `sh:datatype`                | Checks datatype and converts supported literals   | Checks datatype and applicable lexical rules                   |
| `sh:nodeKind`                | Checks all six kinds                              | Checks all six kinds                                           |
| `sh:in`                      | Checks membership and converts the value          | Checks membership                                              |
| `sh:class`                   | Checks membership, on shapes and on properties    | Checks membership                                              |
| `sh:node`                    | Maps the node with the referenced shape           | Checks conformance to the referenced shape                     |
| `sh:or`                      | Selects a union member                            | Requires at least one conforming member                        |
| `sh:xone`                    | Selects a union member                            | Requires exactly one conforming member                         |
| `sh:pattern`, `sh:closed`    | Leaves these unchecked                            | Checks the pattern or allowed predicates                       |
| `sh:sparql`                  | Outside scope                                     | Requires SHACL-SPARQL support                                  |

A title can map to a string even if it fails a pattern. Conversely, a
publisher can satisfy a union member's constraints yet lack the `rdf:type`
the mapper uses to select that member.

Checking a class needs its evidence in the dataset. If the people a book
refers to are in another file, load that one too. The mapper reads
`rdfs:subClassOf` from the dataset and never fetches a vocabulary: with
`sh:class foaf:Agent`, a `foaf:Person` fails until the dataset says that a
person is an agent.
See [coverage](docs/coverage.md)
for supported constraints and limitations. The [plan](docs/plan.md)
says what may come next.

## Work on it

```sh
npm install         # also builds the mapper
npm test            # builds the mapper, then runs the tests
npm run typecheck   # tsc --runExternalCode on example/, through the mapper
npm start           # runs example/main.ts with the runtime hook
npm run lint        # ESLint
npm run format      # rewrites files with Prettier
```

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
    │  compile/declarations.ts → shacl.ts   the only code that interprets SHACL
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
register.ts            installs the Node module hook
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
  loader.ts            the hook, which loads a shapes file as a module
  transform.ts         entry points for the server and the loader

runtime/               model and dataset to application objects
  shape.ts             Shape<T>, instantiate, and which nodes are targets
  classes.ts           whether a node is an instance of a class
  mapping.ts           one call: the queue, what it remembers, conversion, toJSON
  errors.ts            ShapeError, result types, the wording of a failure
  unions.ts            which member of a union a term is read as
  paths.ts             following a path, RDF lists, questions of one term
  literals.ts          literal to value, and the types of those values
```

A mapper only covers type checking, so a Node hook provides the value at
runtime. Both go through `compile/transform.ts`, which a bundler plugin could
call as well.

Only `compile/` imports the Turtle parser. The runtime, `ir.ts`,
`namespaces.ts` and `protocol.ts` stay independent of `compile/`.
ESLint checks static imports, including imports between entry points.

### Reading order

Start with `ir.ts`, the model that everything else makes or reads. Then
follow an import one of two ways.

1. **Type checking.** `server.ts` calls `compile/transform.ts`. For shapes
   that runs `parseTurtle` in `turtle.ts`, `buildModel` in `shacl.ts` and
   `emitTypes` in `emit.ts`. Look in `graph.ts` for how a path is parsed,
   `declarations.ts` for what is read of a shape before its type is decided,
   `names.ts` for how a property is named, and `fragment.ts` for how a
   generated identifier maps back to the Turtle.
2. **Execution.** `register.ts` installs `compile/loader.ts`, which calls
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

The examples here are of books and meetings, from the shapes of the
[ORG website](https://github.com/organization-research-group/org_website).
There is an earlier copy of those in
[test/fixtures](test/fixtures/org.shapes.ttl).

| SHACL                                           | Type                                                       | Checked                                        |
| ----------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| `sh:minCount 1`, `sh:maxCount 1`                | `T`                                                        | exactly one value                              |
| `sh:maxCount 1`                                 | `T \| undefined`                                           | at most one value                              |
| otherwise                                       | `readonly T[]`                                             | `sh:minCount`, `sh:maxCount`                   |
| `sh:datatype xsd:string` or `xsd:anyURI`        | `string`                                                   | datatype                                       |
| Common numeric, boolean and date-time datatypes | `number`, `boolean`, `Date`                                | datatype, lexical form                         |
| `sh:datatype rdf:langString`                    | `LangString`                                               | datatype                                       |
| `sh:datatype`, anything else                    | RDF/JS `Literal`                                           | datatype                                       |
| `sh:node`                                       | the shape's interface                                      | IRI or blank node and all mapped fields        |
| `sh:or`, `sh:xone`                              | union, by name if it is a [named union](#unions)           | the member with the closest claim to the value |
| nested `sh:property` with the list-member path  | `readonly T[]`, in list order                              | well-formed list, members, their count         |
| `sh:in`                                         | union of literal types where possible                      | membership and conversion                      |
| `sh:class`                                      | the one shape targeting the class, else `IRI \| BlankNode` | an instance of every class named               |
| `sh:class` beside one of the others             | that type                                                  | also an instance of every class named          |
| `sh:nodeKind`                                   | `IRI`, `BlankNode`, `Literal`, or two of them              | kind of term                                   |
| `sh:nodeKind` beside one of the above           | that type, narrowing the `sh:class` fallback if applicable | also the kind of term                          |
| any other nested `sh:property`                  | an object type with those properties                       | value is an IRI or blank node, each property   |
| none of these                                   | RDF/JS `Term`                                              | nothing                                        |

The mapper checks lexical forms when converting numbers, booleans and
dates. It rejects `"1.5"^^xsd:integer` and reads `"INF"^^xsd:double` as
`Infinity`. An `xsd:dateTime` without a timezone is read as UTC.
`xsd:dateTimeStamp` requires a timezone.

A named node shape becomes an interface and a value of the same name, or a
[union](#unions) and a value. The doc comment lists the constraints on the
shape itself that its type does not express, such as `sh:closed`. A
blank-node shape is written inline. Every object has `$node` (the RDF/JS
term) and `$shape` (the shape's name, or `null`), which narrows unions.

The value has four synchronous methods. The single-node methods accept
an RDF/JS term or an IRI string. The batch methods include instances of
subclasses and return empty results when there are no targets.

| Method                              | Maps                              | A node that does not fit                                         |
| ----------------------------------- | --------------------------------- | ---------------------------------------------------------------- |
| `BookShape.from(dataset, node)`     | the node given, target or not     | throws `ShapeError`                                              |
| `BookShape.all(dataset)`            | each node of a target class, once | throws the `ShapeError` of the first                             |
| `BookShape.safeFrom(dataset, node)` | as `from`                         | `{ success: false, errors }`, else `{ success: true, value }`    |
| `BookShape.safeAll(dataset)`        | as `all`                          | `{ values, errors }`, with every failure of the targets left out |

Use `all` in a build that must stop at a bad record. Use `safeAll` to keep
the successful roots. For one node, narrow the result of `safeFrom` by
`success`. The error list on failure always has a first element.

```ts
const node = "http://example.org/Doe2020";
const result = BookShape.safeFrom(store, node);
if (result.success) console.log(result.value.title);
else console.warn(result.errors[0].message);
```

A node fits only if every node reached through its mapped fields fits.
If a publisher has two names where only one is allowed, every book that
references it fails. In one `safeAll` call, the mapper checks that publisher
once and gives each book its own error.

`safeFrom` and `safeAll` return every failure they come to, so there can be
several errors for one root. The nearest to the root come first, and the
first is what `from` throws. Several ways to the same node give its failures
once. A node of the wrong class, or that no member of a union takes, is one
error, and its properties are not read. There is no limit on the number of
errors. One missing file can fail thousands of records, so group or shorten
the list where you show it:

```ts
const { errors } = BookShape.safeAll(store);
const byNode = Map.groupBy(errors, (error) => error.node.value);
```

A `ShapeError` identifies the requested `root`, the offending `node` and
`shape`, and the `reason`. Its `path` contains property names and zero-based
RDF list positions from the root to the failure.

```
PublisherShape.name of <…publisher:Example>: expected at most 1 value(s), found 2 (publisher.name of <…reading:Doe2020>)
```

A reference to a named shape that the file says nothing about, in `sh:node`,
`sh:or` or `sh:xone`, is a type error at the reference:

```
x.shapes.ttl(5,47): error TS2304: Cannot find name 'PersonShap_is_not_described_in_this_file'.
```

The compiler cannot yet resolve shapes across files. At runtime, a direct
reference to an undescribed shape fails for any supplied value. In a union,
an undescribed member never matches.

Properties are plain values on the object itself, so `{ ...book }` copies
them and nothing is read from the dataset afterwards. Within one call,
successful roots share one object per shape and RDF node. A cycle in the
data is a cycle of objects. Mapped objects, their array properties and
language strings are frozen. Copy a `Date` before changing it because its
value remains mutable. RDF/JS terms are left as the dataset gave them.

`JSON.stringify` writes a nested object in full, with two exceptions. A named
node has only `$shape` and `$node` when an object of its shape is already
being written further up: a book's authors are whole, and the books of each
author are named. This keeps a node from being written once for every way to
it, at a price: a widget's named parts are only named too, even in a tree, so
serialize a part by itself to have it whole. A blank node is written in full,
since its identifier says little, unless that same node is being written
further up. Both rules end a cycle. A dense graph of blank nodes can still
come out very large.

The compiler first looks for a nested list-member property. Otherwise it
uses the first available constraint in this order — `sh:node`, `sh:or`,
`sh:xone`, `sh:in`, `sh:datatype`, `sh:class`. If none applies, it groups
all active nested properties into one inline shape.

For example, `sh:node` takes precedence over `sh:class` and ordinary
nested properties. With `sh:node ex:A, ex:B`, only one shape supplies
the type. The property's doc comment starts with its `sh:description`,
if present, and lists unused constraints on hover.

`sh:nodeKind` alone represents an IRI as a string, typed `IRI`.
A blank node or a literal is the RDF/JS term, so with `sh:BlankNodeOrIRI` test
for a string before using one.

`sh:class` is the interface of the shape that targets the class when exactly
one does. With none, or several, the value is known only to be a node, so it is
typed `IRI | BlankNode` in the same way. Add `sh:nodeKind sh:IRI` for a plain
string.

The class is checked wherever `sh:class` is written, and does not show in the
type. On a property shape, each value must be an instance. On a node shape,
every node that is mapped with it must be, including one given to `from`:

```turtle
:BookShape
  a sh:NodeShape ;
  sh:targetClass bibo:Book ;   # what `all` loads
  sh:class bibo:Book ;         # what every book is
  sh:property :Title .
```

Without `sh:class` here, `BookShape.from` maps any node that has suitable
properties, and if none is required, any node at all. With two classes, a node
has to be an instance of both. A type counts, and so does a class above it by
`rdfs:subClassOf`.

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

SHACL applies every property shape on a path to the same values, so the counts
of each hold for all of them. One that only counts is no property itself, and
needs no name. This makes the shared `:AuthorList` required in one shape:

```turtle
sh:property :AuthorList , [ sh:path bibo:authorList ; sh:minCount 1 ]
```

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

A named shape that is an `sh:or` or `sh:xone` of node shapes, with no
properties of its own, is a union with a name:

```turtle
:ReadingShape
  a sh:NodeShape ;
  sh:targetClass org:Reading ;
  sh:or ( :BookShape :ChapterShape ) .
```

That gives `type ReadingShape = BookShape | ChapterShape` and a
`ReadingShape` with the same four methods. They return a book or a chapter,
and `$shape` says which. The union's own `sh:targetClass` decides what `all`
maps and plays no part in choosing a member. It can be used in `sh:node` and
in other unions, and is the same with or without `a sh:NodeShape`. A union
may lead back to itself through a property, and one that contains itself
directly is a `shacl2` error.

If any member is a literal, an enumeration or a list, the union has no name
to import and is written out where it is used. Beside `sh:property`, an
`sh:or` is left out of the type, as the doc comment says.

In a union, the mapper tells shapes apart by `sh:class`, or by
`sh:targetClass` where a shape has no `sh:class`. It
takes the member with the closest claim to a value, wherever that member
is written. A literal of the member's datatype, one of its `sh:in` values
and a node whose types are its classes come first. Next is a node with a type
that is a subclass of one, by `rdfs:subClassOf` in the data. Then come a list,
a kind of term, a shape with no class and a `Term`, in that order. A node has
to be an instance of every `sh:class` of a shape, and of any one of its
target classes. Of two members with as close a claim, the first is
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
inside an open workspace folder.

A client needs to know nothing else about mappers. Errors in a shapes file
that a TypeScript file imports are ordinary diagnostics of the `.shapes.ttl`
file. To see them while editing it, set the editor to use the TypeScript
language server for `.shapes.ttl` files as well. No editor
extension is included; for VS Code, see `dhtml-vscode` in the sample mapper
below.

## Protocol notes

- The schema is `node_modules/@typescript/native/schemas/contentmapper.schema.json`.
  See also the
  [implementation guide](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html)
  and Daniel Rosenwasser's
  [sample mapper](https://github.com/DanielRosenwasser/content-mapper-sample).
- Compound extensions work, so `.shapes.ttl` leaves other `.ttl` files alone.
- The server prefers UTF-16 offsets and uses UTF-8 byte offsets if that
  is the only supported encoding offered. It rejects initialization if
  the host offers neither.
- A Turtle syntax error produces `shacl1` in `tsc` and a `SyntaxError` on
  import. A malformed or repeated count with distinct values on a mapped
  property or list member produces `shacl2` and a `SchemaError`. Each count
  must be a literal whose text denotes a non-negative safe integer.
  For example, `"2"` is accepted and `2.0` is rejected.
- While a mapper diagnostic is present, `tsc` suppresses other type errors
  in the project. An unresolved shape reference is an ordinary TypeScript
  error and appears alongside other type errors.
- Several virtual spans may map to one original span.
- With `--incremental`, output is cached by package name and version. While
  changing the mapper, bump the version or pass `--force`.
- N3.js has no positions on quads. `compile/turtle.ts` uses the parser's
  token callbacks and a data factory to locate source spans, including
  multiline literals and individual list members.
