// What `tsc` reports for a project that imports a shapes file. It runs the
// built mapper, so `npm run build` comes first.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PREFIXES, repo, tsc } from "./helpers.ts";

/** Type-checks a project made of the given files and returns what `tsc` prints, by line. */
function check(t: test.TestContext, files: Record<string, string>): string[] {
  const project = mkdtempSync(join(tmpdir(), "shacl-content-mapper-"));
  t.after(() => rmSync(project, { recursive: true }));
  // The mapper is resolved by name, as where it is installed, with the RDF/JS types beside it.
  const modules = join(project, "node_modules");
  mkdirSync(modules);
  symlinkSync(repo, join(modules, "shacl-content-mapper"));
  symlinkSync(`${repo}node_modules/@rdfjs`, join(modules, "@rdfjs"));
  const tsconfig = {
    compilerOptions: {
      module: "nodenext",
      target: "es2022",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
    },
    contentMappers: [{ package: "shacl-content-mapper" }],
  };
  for (const [name, content] of Object.entries({
    "tsconfig.json": JSON.stringify(tsconfig),
    ...files,
  }))
    writeFileSync(join(project, name), content);
  const { stdout } = spawnSync(tsc, ["--runExternalCode"], {
    cwd: project,
    encoding: "utf8",
  });
  return stdout.trim().split("\n");
}

test("a shape the file does not describe is an error at the reference, beside the other type errors", (t) => {
  const errors = check(t, {
    // Lines and columns of this file are checked, so its header is written out.
    "x.shapes.ttl": `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <http://example.org/> .

ex:BookShape a sh:NodeShape ;
    sh:property [ sh:path ex:author ; sh:node ex:PersonShap ] ;
    sh:property [ sh:path ex:publisher ; sh:or ( ex:BookShape ex:JournalShap ) ] .
`,
    "main.ts": `import type { BookShape } from "./x.shapes.ttl";
export const titel = (book: BookShape) => book.titel;
`,
    "other.ts": `export const wrong: string = 1;
`,
  });
  assert.deepEqual(errors, [
    "main.ts(2,48): error TS2339: Property 'titel' does not exist on type 'BookShape'.",
    "other.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'.",
    "x.shapes.ttl(5,47): error TS2304: Cannot find name 'PersonShap_is_not_described_in_this_file'.",
    "x.shapes.ttl(6,63): error TS2304: Cannot find name 'JournalShap_is_not_described_in_this_file'.",
  ]);
});

test("a count that is not one is reported at its value, in place of the type errors", (t) => {
  const errors = check(t, {
    // Lines and columns of this file are checked, so its header is written out.
    "x.shapes.ttl": `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <http://example.org/> .

ex:BookShape a sh:NodeShape ;
    sh:property [ sh:path ex:title ; sh:maxCount "one" ] .
`,
    "main.ts": `import type { BookShape } from "./x.shapes.ttl";
export const title = (book: BookShape) => book.title;
export const wrong: string = 1;
`,
  });
  assert.deepEqual(errors, [
    `x.shapes.ttl(5,50): error shacl2: sh:maxCount "one" is not a non-negative integer (line 5)`,
  ]);
});

test("the result of safeFrom has a value only once success is checked", (t) => {
  const errors = check(t, {
    "x.shapes.ttl": `${PREFIXES}
ex:BookShape a sh:NodeShape ;
    sh:property [ sh:path ex:title ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] .
`,
    "main.ts": `import type { DatasetCore } from "@rdfjs/types";
import { BookShape } from "./x.shapes.ttl";
declare const store: DatasetCore;

const result = BookShape.safeFrom(store, "http://example.org/book");
result.value;
export const title: string = result.success ? result.value.title : result.errors[0].message;

const { values, errors } = BookShape.safeAll(store);
export const titles: string[] = values.map((book) => book.title);
export const roots: string[] = errors.map((error) => error.root.value);
export const strict: string[] = BookShape.all(store).map((book) => BookShape.from(store, book.$node).title);
`,
  });
  assert.deepEqual(
    errors.filter((line) => line.includes("error TS")),
    ["main.ts(6,8): error TS2339: Property 'value' does not exist on type 'Result<BookShape>'."],
  );
});

test("numbers in sh:in that have no literal type still compile", (t) => {
  const errors = check(t, {
    "x.shapes.ttl": `${PREFIXES}
ex:GaugeShape a sh:NodeShape ;
    sh:property [ sh:path ex:limit ; sh:maxCount 1 ;
        sh:in ( "INF"^^xsd:double "-INF"^^xsd:double "NaN"^^xsd:double "1e999"^^xsd:double 0 ) ] .
`,
    "main.ts": `import type { GaugeShape } from "./x.shapes.ttl";
export const limit = (gauge: GaugeShape): number | undefined => gauge.limit;
export const zero = (gauge: GaugeShape): 0 | undefined => gauge.limit;
`,
  });
  assert.deepEqual(
    errors.filter((line) => line.includes("error TS")),
    [
      "main.ts(3,59): error TS2322: Type 'number | undefined' is not assignable to type '0 | undefined'.",
    ],
  );
});
