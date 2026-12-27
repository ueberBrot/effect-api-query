import { mkdirSync, readdirSync, statSync, symlinkSync } from "node:fs";
import nodePath from "node:path";

export const linkNodeModules = (sourceDir: string, targetDir: string) => {
  mkdirSync(targetDir);

  for (const entry of readdirSync(sourceDir)) {
    const sourceEntry = nodePath.join(sourceDir, entry);

    const type =
      statSync(sourceEntry, { throwIfNoEntry: false })?.isDirectory() === true
        ? "junction"
        : "file";

    symlinkSync(sourceEntry, nodePath.join(targetDir, entry), type);
  }
};
