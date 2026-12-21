// The files in acceptance/ use shapes as an application would. Each is
// type-checked by `tsc` with the mapper and then run by Node with the loader,
// both as built, so `npm run build` comes first.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("./acceptance/", import.meta.url));
const tsc = fileURLToPath(new URL("../../node_modules/.bin/tsc", import.meta.url));
// Without the variable a file would report to this test run, not print its own result.
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const run = (command: string, args: string[]) =>
  spawnSync(command, args, { cwd: project, encoding: "utf8", env });

test("the acceptance files type-check through the mapper", () => {
  const { stdout, status } = run(tsc, ["--runExternalCode"]);
  assert.equal(stdout, "");
  assert.equal(status, 0);
});

for (const file of readdirSync(project).filter((name) => name.endsWith(".ts"))) {
  test(`${file} runs through the loader`, () => {
    const { stdout, stderr, status } = run(process.execPath, [
      "--import",
      "shacl-content-mapper/register",
      file,
    ]);
    assert.equal(status, 0, stdout + stderr);
    assert.match(stdout, /^. fail 0$/m);
  });
}
