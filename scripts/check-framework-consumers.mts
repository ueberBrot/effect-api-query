import { ok } from "node:assert/strict";
import { cpSync, existsSync, readdirSync, realpathSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import manifest from "../package.json" with { type: "json" };
import {
  addPackedLibrary,
  checkCompilers,
  installDependencies,
  packLibrary,
  resolveModule,
  withArtifactDirectory,
} from "./lib/packed-consumer.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixtures = nodePath.join(root, "tests/framework-consumers");

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { keep: { default: false, type: "boolean" } },
});

withArtifactDirectory(
  "framework-consumers",
  { keep: values.keep, label: "Framework consumer directory" },
  (directory) => {
    for (const entry of readdirSync(fixtures)) {
      if (entry !== "node_modules") {
        cpSync(
          nodePath.join(fixtures, entry),
          nodePath.join(directory, entry),
          { recursive: true }
        );
      }
    }

    const tarball = packLibrary(directory);
    installDependencies(directory);
    addPackedLibrary(directory, tarball);
    const library = nodePath.join(directory, "node_modules", manifest.name);

    const entry = realpathSync(
      fileURLToPath(resolveModule(directory, manifest.name))
    );

    ok(
      entry.startsWith(`${realpathSync(library)}${nodePath.sep}`) &&
        !existsSync(nodePath.join(library, "src")),
      "Consumers must resolve the packed library without repository sources."
    );

    checkCompilers(directory, "tsconfig.json", "all frameworks");
  }
);
