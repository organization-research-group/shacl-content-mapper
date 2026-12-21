// The rules in eslint.config.js on what a module of the mapper may import,
// tried on imports that are not in the source: the lint run only shows that
// nothing breaks them today.

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { ESLint } from "eslint";
import { repo } from "./helpers.ts";

const eslint = new ESLint({ cwd: repo });

/** The messages for one import written in a source file at the given path. */
async function lint(file: string, specifier: string): Promise<string[]> {
  const [result] = await eslint.lintText(`import ${JSON.stringify(specifier)};\n`, {
    filePath: `${repo}src/${file}`,
  });
  assert.ok(result);
  return result.messages.map(({ ruleId, message }) => `${ruleId}: ${message}`);
}

const refused = async (file: string, specifier: string, why: RegExp) => {
  const messages = await lint(file, specifier);
  assert.equal(messages.length, 1, `${file} imports ${specifier}: ${messages}`);
  assert.match(messages[0]!, /^no-restricted-imports: /);
  assert.match(messages[0]!, why, `${file} imports ${specifier}`);
};
const allowed = async (file: string, specifier: string) =>
  assert.deepEqual(await lint(file, specifier), [], `${file} imports ${specifier}`);

test("only the compiler imports the Turtle parser", async () => {
  for (const file of ["runtime.ts", "runtime/paths.ts", "ir.ts", "namespaces.ts", "protocol.ts"]) {
    await refused(file, "n3", /Only compile\/ reads Turtle/);
    await refused(file, "n3/lib/N3Parser.js", /Only compile\/ reads Turtle/);
  }
  // An entry point reaches the parser through the compiler, not on its own.
  for (const file of ["server.ts", "loader.ts", "register.ts"])
    await refused(file, "n3", /Only compile\/ reads Turtle/);
  await allowed("compile/turtle.ts", "n3");
  await allowed("compile/graph.ts", "n3/lib/N3Store.js");
  // Not the parser, though its name starts the same.
  await allowed("runtime/paths.ts", "n3-other");
});

test("the runtime and the shared modules do not import the compiler", async () => {
  await refused("runtime.ts", "./compile/transform.ts", /must not depend on compile\//);
  await refused("runtime/mapping.ts", "../compile/shacl.ts", /must not depend on compile\//);
  await refused("runtime/deeper/x.ts", "../../compile/graph.ts", /must not depend on compile\//);
  for (const file of ["ir.ts", "namespaces.ts", "protocol.ts"])
    await refused(file, "./compile/names.ts", /must not depend on compile\//);

  await allowed("server.ts", "./compile/transform.ts");
  await allowed("loader.ts", "./compile/transform.ts");
  await allowed("compile/transform.ts", "./shacl.ts");
});

test("no module behind an entry point imports one", async () => {
  for (const entry of ["server", "loader", "register", "runtime"]) {
    await refused("compile/transform.ts", `../${entry}.ts`, /An entry point is for consumers/);
    await refused("runtime/shape.ts", `../${entry}.ts`, /An entry point is for consumers/);
    await refused("ir.ts", `./${entry}.ts`, /An entry point is for consumers/);
  }
  // The directory of the runtime is not its entry point.
  await allowed("runtime/shape.ts", "./mapping.ts");
  await allowed("compile/emit.ts", "../ir.ts");
  // Nor is a package that has a file of the same name.
  await allowed("compile/emit.ts", "some-package/register");
  await allowed("compile/emit.ts", "node:module");
});

test("an entry point does not import another", async () => {
  const why = /An entry point is for consumers/;
  // The loader and the server bring in the compiler and the parser, which the runtime must not.
  for (const other of ["loader", "server", "register"]) {
    await refused("runtime.ts", `./${other}.ts`, why);
    await refused("runtime.ts", `./${other}.js`, why);
  }
  for (const entry of ["server", "loader", "register"])
    for (const other of ["server", "loader", "register", "runtime"])
      if (other !== entry) await refused(`${entry}.ts`, `./${other}.ts`, why);
  // What an entry point is made of is still open to it.
  await allowed("runtime.ts", "./runtime/shape.ts");
  await allowed("runtime.ts", "./ir.ts");
  await allowed("server.ts", "./protocol.ts");
});

test("an entry point is refused under any extension that resolves to it", async () => {
  // TypeScript takes `./runtime.js` for runtime.ts, and the build writes that file.
  for (const extension of [".ts", ".js", ".mjs", ".mts", ""]) {
    for (const entry of ["server", "loader", "register", "runtime"]) {
      const why = /An entry point is for consumers/;
      await refused("compile/transform.ts", `../${entry}${extension}`, why);
      await refused("runtime/shape.ts", `../${entry}${extension}`, why);
      await refused("runtime/deeper/x.ts", `../../${entry}${extension}`, why);
      await refused("ir.ts", `./${entry}${extension}`, why);
    }
  }
  // The compiler is a directory, so the extension of a file in it never mattered.
  await refused("runtime/mapping.ts", "../compile/shacl.js", /must not depend on compile\//);
  await refused("runtime.ts", "./compile/transform", /must not depend on compile\//);
  await refused("ir.ts", "./compile/names.js", /must not depend on compile\//);
  // A name that only ends like an entry point is another module.
  await allowed("runtime/shape.ts", "./preloader.ts");
  await allowed("compile/emit.ts", "./runtime-names.js");
});

test("no module of the mapper imports the package by its name", async () => {
  const why = /imports its own modules by relative path/;
  for (const file of [
    "runtime.ts",
    "runtime/shape.ts",
    "compile/transform.ts",
    "ir.ts",
    "namespaces.ts",
    "protocol.ts",
    "server.ts",
    "loader.ts",
    "register.ts",
  ]) {
    await refused(file, "shacl-content-mapper/runtime", why);
    await refused(file, "shacl-content-mapper/register", why);
    await refused(file, "shacl-content-mapper", why);
  }
  // Another package whose name starts the same is not this one.
  await allowed("runtime/shape.ts", "shacl-content-mapper-extras");
});

test("every source file is covered by one of the rules", async () => {
  const files = readdirSync(`${repo}src`, { recursive: true, encoding: "utf8" });
  for (const file of files.filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))) {
    const config = await eslint.calculateConfigForFile(`${repo}src/${file}`);
    assert.ok(config?.rules?.["no-restricted-imports"], `${file} has no import rule`);
  }
});
