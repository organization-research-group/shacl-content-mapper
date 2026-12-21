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
});

test("every source file is covered by one of the rules", async () => {
  const files = readdirSync(`${repo}src`, { recursive: true, encoding: "utf8" });
  for (const file of files.filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))) {
    const config = await eslint.calculateConfigForFile(`${repo}src/${file}`);
    assert.ok(config?.rules?.["no-restricted-imports"], `${file} has no import rule`);
  }
});
