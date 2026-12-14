import { ok } from "node:assert/strict";
import {
  cpSync,
  existsSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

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
const frameworks = ["vue", "solid", "svelte", "angular"];
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const keep = args.includes("--keep");
const selected = args.filter((arg) => arg !== "--keep");

ok(
  selected.every((framework) => frameworks.includes(framework)),
  `Expected framework names (${frameworks.join(", ")}) or --keep.`
);

await withArtifactDirectory(
  "framework-consumers",
  { keep, label: "Framework consumer directory" },
  (directory) => {
    const project = nodePath.join(
      directory,
      selected.length > 0 ? "tsconfig.selected.json" : "tsconfig.json"
    );

    for (const entry of readdirSync(fixtures)) {
      if (entry !== "node_modules") {
        cpSync(
          nodePath.join(fixtures, entry),
          nodePath.join(directory, entry),
          { recursive: true }
        );
      }
    }

    if (selected.length > 0) {
      writeFileSync(
        project,
        JSON.stringify(
          {
            extends: "./tsconfig.json",
            include: [
              "./contracts.ts",
              "./contract.ts",
              "./api.ts",
              ...selected.flatMap((framework) => [
                `./${framework}.ts`,
                `./${framework}-docs.ts`,
              ]),
            ],
          },
          null,
          2
        )
      );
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

    checkCompilers(directory, project, selected.join(", ") || "all frameworks");
  }
);
