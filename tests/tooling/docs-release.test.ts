import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import * as HttpStatus from "effect/http/HttpStatus";
import * as Predicate from "effect/Predicate";
import { describe, expect, it, vi } from "vite-plus/test";

import { capture } from "../../scripts/lib/exec.mts";
import { resolveDocsRelease } from "../../scripts/resolve-docs-release.mts";
import type {
  DocsReleaseAdapters,
  RunCommand,
} from "../../scripts/resolve-docs-release.mts";
import {
  readWorkflow,
  workflowSteps,
  workflowValue,
} from "../fixtures/workflow";

const name = "@ueberbrot/effect-api-query";
const encodedName = "@ueberbrot%2feffect-api-query";
const purlName = "%40ueberbrot/effect-api-query";
const version = "0.1.0";
const release = "0ea1465a605c80725da9e0a0a9686c86de5b6b82";
const other = "a".repeat(40);
const tarball = Buffer.from("release-tarball-fixture", "utf-8");
const expectedSha512 = createHash("sha512").update(tarball).digest("hex");
const manifest = JSON.stringify({ name, version });
const attestationUrl = `https://registry.npmjs.org/-/npm/v1/attestations/${encodedName}@${version}`;
const tarballUrl = `https://registry.npmjs.org/${name}/-/effect-api-query-${version}.tgz`;
const slsaPredicateType = "https://slsa.dev/provenance/v1";

const validBundle = {
  mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
  verificationMaterial: {},
  dsseEnvelope: {},
};

const validAttestations = JSON.stringify({
  attestations: [
    {
      predicateType:
        "https://github.com/npm/attestation/tree/main/specs/publish/v0.1",
      bundle: {},
    },
    {
      predicateType: slsaPredicateType,
      bundle: validBundle,
    },
  ],
});

const verifiedOutput = (
  subjectName = `pkg:npm/${purlName}@${version}`,
  sha512 = expectedSha512
) =>
  JSON.stringify([
    {
      verificationResult: {
        statement: {
          subject: [{ name: subjectName, digest: { sha512 } }],
        },
      },
    },
  ]);

interface FixtureOptions {
  firstParents?: readonly string[];
  releaseManifest?: string;
  tree?: string;
  releaseRevision?: string;
  attestations?: string;
  tarball?: Buffer;
  ghOutput?: string;
  ghError?: Error;
  fetch?: typeof globalThis.fetch;
}

const requestUrl = (input: Parameters<typeof globalThis.fetch>[0]): string => {
  if (Predicate.isString(input)) {
    return input;
  }

  return input instanceof URL ? input.href : input.url;
};

type RegistryFixture = Pick<FixtureOptions, "attestations" | "tarball">;

const registryResponse = (url: string, options: RegistryFixture): Response => {
  switch (url) {
    case attestationUrl: {
      return new Response(options.attestations ?? validAttestations);
    }

    case tarballUrl: {
      return new Response(new Uint8Array(options.tarball ?? tarball));
    }

    default: {
      return new Response("not found", {
        status: HttpStatus.fromLiteral("NotFound"),
      });
    }
  }
};

const createFetchFixture = (
  options: RegistryFixture = {}
): typeof globalThis.fetch =>
  vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (init?.redirect !== "error") {
      throw new Error("Registry fetches must disallow redirects.");
    }

    return await Promise.resolve(registryResponse(requestUrl(input), options));
  });

const runGitFixture = (
  args: readonly string[],
  options: FixtureOptions
): string => {
  switch (args[0] ?? "") {
    case "rev-parse": {
      return options.releaseRevision ?? release;
    }

    case "rev-list": {
      return `${(options.firstParents ?? [other, release]).join("\n")}\n`;
    }

    case "show": {
      return options.releaseManifest ?? manifest;
    }

    case "ls-tree": {
      return options.tree ?? `100644 blob ${other}\tapps/docs/src/index.mdx\0`;
    }

    default: {
      throw new Error("Unexpected Git command.");
    }
  }
};

const createCommandFixture = (options: FixtureOptions = {}) =>
  vi.fn<RunCommand>((command, args) => {
    if (command === "gh") {
      if (options.ghError !== undefined) {
        throw options.ghError;
      }

      return options.ghOutput ?? verifiedOutput();
    }

    return runGitFixture(args, options);
  });

const createAdapters = (options: FixtureOptions = {}) => {
  const runCommand = createCommandFixture(options);

  const adapters: DocsReleaseAdapters = {
    fetch: options.fetch ?? createFetchFixture(options),
    runCommand,
  };

  return { adapters, runCommand };
};

const resolveManual = async (options: FixtureOptions = {}) =>
  await resolveDocsRelease(
    { DOCS_VERSION: version },
    createAdapters(options).adapters
  );

describe("automatic root publication", () => {
  const automaticEnv = (publishedPackages: string) => ({
    BUILD_ARTIFACT: "documentation-build",
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: release,
    PUBLISHED_PACKAGES: publishedPackages,
  });

  it("accepts the exact root version among other published packages", async () => {
    await expect(
      resolveDocsRelease(
        automaticEnv(
          JSON.stringify([
            { name: "another-package", version },
            { name, version },
          ])
        ),
        { readManifest: () => manifest }
      )
    ).resolves.toStrictEqual({ revision: release, version });
  });

  it.each([
    JSON.stringify([{ name: "another-package", version }]),
    JSON.stringify([{ name, version: "0.2.0" }]),
    JSON.stringify([
      { name, version },
      { name, version },
    ]),
    "{}",
    "",
  ])(
    "rejects no-op, unrelated, malformed, or mismatched publication: %s",
    async (packages) => {
      await expect(
        resolveDocsRelease(automaticEnv(packages), {
          readManifest: () => manifest,
        })
      ).rejects.toThrow(/.+/u);
    }
  );

  it.each([
    { BUILD_ARTIFACT: "other-artifact" },
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_REF: "refs/heads/feature" },
    { GITHUB_SHA: release.slice(0, 12) },
  ])("rejects invalid automatic trigger metadata: %j", async (override) => {
    await expect(
      resolveDocsRelease(
        {
          ...automaticEnv(JSON.stringify([{ name, version }])),
          ...override,
        },
        { readManifest: () => manifest }
      )
    ).rejects.toThrow(/.+/u);
  });
});

const runVersionVerifier = (json?: string) => {
  const cwd = mkdtempSync(nodePath.join(tmpdir(), "docs-version-"));

  try {
    const verifier = nodePath.join(cwd, "verify-docs-version.mts");

    if (json !== undefined) {
      const dist = nodePath.join(cwd, "apps/docs/dist");
      mkdirSync(dist, { recursive: true });
      writeFileSync(nodePath.join(dist, "package-version.json"), json);
    }

    copyFileSync(
      new URL("../../scripts/verify-docs-version.mts", import.meta.url),
      verifier
    );

    return spawnSync(process.execPath, [verifier], {
      cwd,
      encoding: "utf-8",
      env: { ...process.env, DOCS_VERSION: version },
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

describe("manual documentation revision", () => {
  it("binds the release tag via gh attestation verify with strict Sigstore policy", async () => {
    const { adapters, runCommand } = createAdapters();
    await expect(
      resolveDocsRelease({ DOCS_VERSION: version }, adapters)
    ).resolves.toStrictEqual({
      revision: release,
      version,
    });
    const ghCall = runCommand.mock.calls.find(([command]) => command === "gh");
    expect(ghCall?.[1]).toStrictEqual(
      expect.arrayContaining([
        "attestation",
        "verify",
        "--digest-alg",
        "sha512",
        "--repo",
        "ueberBrot/effect-api-query",
        "--signer-workflow",
        "ueberBrot/effect-api-query/.github/workflows/release.yml",
        "--source-ref",
        "refs/heads/main",
        "--source-digest",
        release,
        "--cert-oidc-issuer",
        "https://token.actions.githubusercontent.com",
        "--predicate-type",
        slsaPredicateType,
        "--deny-self-hosted-runners",
        "--format",
        "json",
      ])
    );
  });

  it.each([
    ["missing attestations array", JSON.stringify({})],
    ["missing SLSA provenance entry", JSON.stringify({ attestations: [] })],
    [
      "duplicate SLSA provenance entries",
      JSON.stringify({
        attestations: [
          { predicateType: slsaPredicateType, bundle: validBundle },
          { predicateType: slsaPredicateType, bundle: validBundle },
        ],
      }),
    ],
    [
      "missing bundle object",
      JSON.stringify({
        attestations: [{ predicateType: slsaPredicateType }],
      }),
    ],
  ])(
    "rejects malformed provenance envelopes (%s)",
    async (_label, attestations) => {
      await expect(resolveManual({ attestations })).rejects.toThrow(/.+/u);
    }
  );

  it("rejects a downloaded tarball that the verified provenance does not name", async () => {
    await expect(
      resolveManual({ tarball: Buffer.from("tampered-tarball", "utf-8") })
    ).rejects.toThrow("subject does not match");
  });

  it("rejects when cryptographic provenance verification fails", async () => {
    await expect(
      resolveManual({ ghError: new Error("Sigstore verification failed.") })
    ).rejects.toThrow("Sigstore verification failed.");
  });

  it.each([
    ["empty result", "[]"],
    ["mismatched package purl", verifiedOutput("pkg:npm/other@0.1.0")],
    ["mismatched digest", verifiedOutput(undefined, "f".repeat(128))],
  ])(
    "rejects gh attestation output with invalid subject (%s)",
    async (_label, ghOutput) => {
      await expect(resolveManual({ ghOutput })).rejects.toThrow(/.+/u);
    }
  );

  it("enforces streaming byte limits without buffering oversized registry responses", async () => {
    let chunksPulled = 0;

    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;

        if (chunksPulled > 10) {
          controller.close();

          return;
        }

        controller.enqueue(new Uint8Array(600_000));
      },
    });

    const fetchOversized: typeof globalThis.fetch = async () =>
      await Promise.resolve(new Response(oversizedStream));

    await expect(resolveManual({ fetch: fetchOversized })).rejects.toThrow(
      "oversized"
    );
    expect(chunksPulled).toBeLessThanOrEqual(3);
  });

  it.each(["latest", "^0.1.0", "v0.1.0", "01.1.0", "0.1.0-01", "0.1.0\n"])(
    "rejects mutable or invalid versions before consulting npm or Git: %s",
    async (input) => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const { adapters, runCommand } = createAdapters({ fetch: fetchSpy });
      await expect(
        resolveDocsRelease({ DOCS_VERSION: input }, adapters)
      ).rejects.toThrow(/.+/u);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(runCommand).not.toHaveBeenCalled();
    }
  );

  it("rejects a release commit outside the protected main first-parent history", async () => {
    await expect(resolveManual({ firstParents: [other] })).rejects.toThrow(
      "first-parent history"
    );
  });

  it.each([
    { releaseManifest: JSON.stringify({ name, version: "0.2.0" }) },
    { releaseRevision: release.slice(0, 12) },
  ])("rejects inconsistent immutable source data: %j", async (options) => {
    await expect(resolveManual(options)).rejects.toThrow(/.+/u);
  });

  it.each(["120000 blob", "160000 commit"])(
    "rejects symlinks and submodules: %s",
    async (mode) => {
      await expect(
        resolveManual({ tree: `${mode} ${other}\tapps/docs/src/escape\0` })
      ).rejects.toThrow("regular files");
    }
  );
});

describe("first-parent merge graph enforcement", () => {
  it("accepts a release tag on main and rejects one on an intermediate PR commit", async () => {
    const cwd = mkdtempSync(nodePath.join(tmpdir(), "docs-git-graph-"));
    const git = (...args: string[]) => capture("git", args, { cwd });

    const commit = (packageVersion: string) => {
      writeFileSync(
        nodePath.join(cwd, "package.json"),
        JSON.stringify({ name, version: packageVersion })
      );
      git("add", ".");
      git("commit", "-m", packageVersion);

      return git("rev-parse", "HEAD").trim();
    };

    const resolveTag = async (revision: string) => {
      git("tag", "--force", `${name}@${version}`, revision);

      return await resolveDocsRelease(
        { DOCS_VERSION: version },
        {
          fetch: createFetchFixture(),
          runCommand: (command, args) =>
            command === "gh" ? verifiedOutput() : git(...args),
        }
      );
    };

    try {
      git("init", "--initial-branch=main");
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.com");
      const released = commit(version);
      git("checkout", "-b", "pr");
      commit("0.1.1");
      const intermediate = commit(version);
      commit("0.2.0");
      git("checkout", "main");
      git("merge", "--no-ff", "pr", "-m", "Merge PR");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("checkout", "pr");

      await expect(resolveTag(released)).resolves.toStrictEqual({
        revision: released,
        version,
      });
      await expect(resolveTag(intermediate)).rejects.toThrow(
        "first-parent history"
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("built documentation version", () => {
  it("accepts a build for the released version", () => {
    expect(runVersionVerifier(manifest).status).toBe(0);
  });

  it("rejects a build without version metadata", () => {
    const result = runVersionVerifier();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must emit package-version.json");
  });

  it.each([
    ["null", "public root package name and version must match"],
    [
      JSON.stringify({ name: "another-package", version }),
      "public root package name and version must match",
    ],
    [
      JSON.stringify({ name, version: "0.2.0" }),
      "documentation build is for a different package version",
    ],
  ])("rejects invalid build metadata: %s", (json, message) => {
    const result = runVersionVerifier(json);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });
});

const expression = (body: string) => `\${{ ${body} }}`;

describe("documentation workflow boundaries", () => {
  const releaseWorkflow = readWorkflow("release");
  const docsWorkflow = readWorkflow("deploy-docs");
  const build = workflowSteps(docsWorkflow, "build");
  const deploy = workflowSteps(docsWorkflow, "deploy");

  const jobValue = (
    workflow: typeof docsWorkflow,
    job: string,
    ...fields: string[]
  ) => workflowValue(workflow, ["jobs", job, ...fields]);

  const uses = (step: (typeof build)[number], action: string) => {
    const reference = step.get("uses");

    return Predicate.isString(reference) && reference.startsWith(`${action}@`);
  };

  it("requires successful validation and actual root publication before automatic deployment", () => {
    const condition = jobValue(releaseWorkflow, "deploy-docs", "if");
    expect(
      new Set(
        String(condition)
          .split(/\s*&&\s*/u)
          .map((term) => term.trim())
      )
    ).toStrictEqual(
      new Set([
        "github.ref == 'refs/heads/main'",
        "needs.validation.result == 'success'",
        "needs.publish.result == 'success'",
        "needs.publish.outputs.published == 'true'",
        "contains(fromJSON(needs.publish.outputs.published-packages).*.name, '@ueberbrot/effect-api-query')",
      ])
    );
    expect(jobValue(releaseWorkflow, "deploy-docs", "needs")).toStrictEqual(
      expect.arrayContaining(["validation", "publish"])
    );
  });

  it("publishes only after validation and packing, with explicit opt-in", () => {
    const publish = workflowSteps(releaseWorkflow, "publish").find(
      (step) => step.get("id") === "publish"
    );

    expect({
      prerequisite: jobValue(releaseWorkflow, "quality-and-pack", "needs"),
      published: jobValue(releaseWorkflow, "publish", "outputs", "published"),
      publishesWithChangesets:
        publish !== undefined && uses(publish, "changesets/action/publish"),
    }).toMatchObject({
      prerequisite: "select-mode",
      published: expression("steps.publish.outputs.published"),
      publishesWithChangesets: true,
    });
    expect(jobValue(releaseWorkflow, "publish", "needs")).toStrictEqual(
      expect.arrayContaining(["select-mode", "quality-and-pack", "validation"])
    );
    expect(
      new Set(
        String(jobValue(releaseWorkflow, "publish", "if"))
          .split(/\s*&&\s*/u)
          .map((term) => term.trim())
      )
    ).toStrictEqual(
      new Set([
        "needs.select-mode.outputs.mode == 'publish'",
        "github.event_name == 'push'",
        "vars.NPM_PUBLISH_ENABLED == 'true'",
      ])
    );
  });

  it("keeps source execution read-only and deploys on a fresh runner", () => {
    expect({
      topLevel: workflowValue(docsWorkflow, ["permissions"]),
      build: jobValue(docsWorkflow, "build", "permissions"),
      deploy: jobValue(docsWorkflow, "deploy", "permissions"),
      deployNeeds: jobValue(docsWorkflow, "deploy", "needs"),
    }).toStrictEqual({
      topLevel: {},
      build: { contents: "read" },
      deploy: { "id-token": "write", pages: "write" },
      deployNeeds: "build",
    });
    expect(
      deploy.map((step) => [
        uses(step, "actions/deploy-pages"),
        step.get("run"),
      ])
    ).toStrictEqual([[true, undefined]]);
  });
});
