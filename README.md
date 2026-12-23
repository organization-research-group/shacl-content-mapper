# shacl-content-mapper

Read RDF data as typed objects using SHACL shapes written in Turtle.
TypeScript 7.1's [content mapper API](https://www.typescriptlang.org/docs/handbook/content-mappers/introduction.html)
lets you import a `.shapes.ttl` file directly, without a code generation step.

Here's how to print the songwriters for the last six tracks on _Surf's Up_
using the [shapes](example/music.shapes.ttl) and [data](example/data.ttl)
in this repository.

```ts
import { readFileSync } from "node:fs";
import { Parser, Store } from "n3";
import { RecordShape } from "./music.shapes.ttl";

const data = readFileSync(new URL("./data.ttl", import.meta.url), "utf8");
const store = new Store(new Parser().parse(data));
const record = RecordShape.from(store, "http://example.org/SurfsUp");

for (const track of record.tracks.toSorted((a, b) => a.number - b.number)) {
  const writers = track.songwriters.map((person) => person.name);
  console.log(`${track.number}. ${track.title} (${writers.join(", ")})`);
}
```

`RecordShape` is both a TypeScript type and a value. Its `from()` method
returns a `RecordShape`. TypeScript infers `track.songwriters` as
`readonly PersonShape[]` from this property on `:TrackShape`.

```turtle
sh:property [
    sh:path dcterms:creator ;
    sh:name "songwriters" ;
    sh:node :PersonShape ;
    sh:minCount 1
]
```

TypeScript catches a typo like `track.songwriter`. If a track has no
songwriters or a songwriter has no name, `RecordShape.from()` throws a
`ShapeError` even if you only read the album title.

## Run the example

With Node.js 22.18 or later, run these commands from the repository root.

```sh
npm install
npm run typecheck
npm start
```

[The example program](example/main.ts) uses `safeAll()` to read both
records in the dataset. It prints the tracks on _Surf's Up_ and skips
_Smile_, which was shelved and has no release date in the data.

```text
Skipped: RecordShape.issued of <http://example.org/Smile>: expected exactly 1 value(s), found 0
```

## Use it in a project

Clone this repository beside your project and run `npm install` in the
clone to build the mapper. Then install it in your project along with
N3.js for the example. You can use any RDF/JS dataset.

```sh
npm install ../shacl-content-mapper n3
npm install --save-dev typescript@^7.1.2 @types/n3 @types/node@22
```

Set `"type": "module"` in `package.json`. In `tsconfig.json`, put
`contentMappers` at the top level, alongside `compilerOptions`.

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

Save the TypeScript example above as `main.ts` and copy `music.shapes.ttl` and
`data.ttl` from [example/](example/) into the same directory.
TypeScript needs permission to run the mapper. Node needs the loader
to import files ending in `.shapes.ttl`.

```sh
npx tsc --runExternalCode
node --import shacl-content-mapper/register main.ts
```

If you compile to JavaScript, copy the Turtle files into the output
directory too. Keep their paths relative to the importing module.

## Mapping methods

All four methods check the same properties, including nested objects and
list members. Pass an IRI string or an RDF/JS term for `node`.

| Method                  | Result                                                             |
| ----------------------- | ------------------------------------------------------------------ |
| `from(store, node)`     | Returns one object or throws the first `ShapeError`                |
| `all(store)`            | Returns all targets or throws the first `ShapeError`               |
| `safeFrom(store, node)` | Returns `{ success: true, value }` or `{ success: false, errors }` |
| `safeAll(store)`        | Returns `{ values, errors }` and keeps every successful target     |

`all()` and `safeAll()` select instances of the shape's target classes,
including subclasses. `from()` and `safeFrom()` map the node you supply,
even if it isn't a target. Any `sh:class` requirements still apply.

```ts
const result = RecordShape.safeFrom(store, "http://example.org/Smile");
if (result.success) console.log(result.value.title);
else console.warn(result.errors[0].message);
```

Each `ShapeError` identifies the requested `root`, the `node` and `shape`
where the check failed, and the `reason`. Its `path` lists property names
and zero-based RDF list positions starting at the root.

## Mapping and SHACL validation

A mapped object satisfies its generated TypeScript type. A title can still
violate `sh:pattern`, for example. Use a separate SHACL validator to check
conformance. See [coverage](docs/coverage.md) for supported constraints,
type conversions and [differences from SHACL validation](docs/coverage.md#external-validation).

## Layout

- [example/](example/) contains the music example.
- [src/](src/) contains the compiler and runtime. The [architecture guide](docs/architecture.md)
  traces a track number from Turtle to TypeScript and explains [editor setup](docs/architecture.md#editor-support).
- [test/acceptance/](test/acceptance/) has working examples of lists, unions and recursive shapes.

See the [roadmap](docs/plan.md) for open questions.

[BSD 3-Clause License](LICENSE)
