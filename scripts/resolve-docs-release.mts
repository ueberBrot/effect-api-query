import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { capture } from "./lib/exec.mts";
import {
  packageName,
  parseManifest,
  validateVersion,
} from "./verify-docs-version.mts";

const repositorySlug = "ueberBrot/effect-api-query";
const encodedPackageName = packageName.replace("/", "%2f");
const purlPackageName = packageName.replace("@", "%40");
const unscopedPackageName = packageName.slice(packageName.indexOf("/") + 1);
const approvedBranchRef = "refs/remotes/origin/main";
const releaseWorkflowRef = "refs/heads/main";
const releaseWorkflowPath = ".github/workflows/release.yml";
const signerWorkflow = `${repositorySlug}/${releaseWorkflowPath}`;
const githubOidcIssuer = "https://token.actions.githubusercontent.com";
const slsaPredicateType = "https://slsa.dev/provenance/v1";
const shaPattern = /^[\da-f]{40}$/u;
const maxAttestationsBytes = 1_048_576;
const maxTarballBytes = 50 * 1_048_576;

export interface DocsReleaseEnv {
  readonly BUILD_ARTIFACT?: string | undefined;
  readonly DOCS_VERSION?: string | undefined;
  readonly GITHUB_EVENT_NAME?: string | undefined;
  readonly GITHUB_REF?: string | undefined;
  readonly GITHUB_SHA?: string | undefined;
  readonly PUBLISHED_PACKAGES?: string | undefined;
}

export type RunCommand = (
  command: "git" | "gh",
  args: readonly string[]
) => string;

type ReadGit = (args: readonly string[]) => string;

export interface DocsReleaseAdapters {
  readonly fetch?: typeof globalThis.fetch;
  readonly readManifest?: () => string;
  readonly runCommand?: RunCommand;
}

interface ProvenanceVerificationInput {
  readonly version: string;
  readonly revision: string;
  readonly bundleJson: string;
  readonly tarball: Buffer;
}

const isMetadataObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns
const field = (value: unknown, ...path: readonly string[]): unknown => {
  let current = value;

  for (const key of path) {
    current = isMetadataObject(current)
      ? Object.getOwnPropertyDescriptor(current, key)?.value
      : undefined;
  }

  return current;
};

const validateRevision = (revision: string): string => {
  if (!shaPattern.test(revision)) {
    throw new Error("A full lowercase commit SHA is required.");
  }

  return revision;
};

const expectedTarballUrl = (version: string): string =>
  `https://registry.npmjs.org/${packageName}/-/${unscopedPackageName}-${version}.tgz`;

const expectedAttestationsUrl = (version: string): string =>
  `https://registry.npmjs.org/-/npm/v1/attestations/${encodedPackageName}@${version}`;

const readMainFirstParents = (readGit: ReadGit): ReadonlySet<string> => {
  const commits = readGit(["rev-list", "--first-parent", approvedBranchRef])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  if (commits.length === 0) {
    throw new Error("Could not resolve the protected main branch history.");
  }

  return new Set(commits.map((commit) => validateRevision(commit)));
};

const publishedRootVersion = (
  manifest: string,
  publishedPackages: string
): string => {
  const { version } = parseManifest(manifest);
  const parsed: unknown = JSON.parse(publishedPackages);

  if (!Array.isArray(parsed)) {
    throw new TypeError("Changesets must report the published packages.");
  }

  const packages: readonly unknown[] = parsed;

  const roots = packages.filter(
    (entry) => field(entry, "name") === packageName
  );

  if (roots.length !== 1 || field(roots[0], "version") !== version) {
    throw new Error("Changesets did not publish this root package version.");
  }

  return version;
};

const extractSlsaBundleJson = (attestationsJson: string): string => {
  const attestations = field(JSON.parse(attestationsJson), "attestations");

  if (!Array.isArray(attestations)) {
    throw new TypeError("npm provenance response must include attestations.");
  }

  const entries: readonly unknown[] = attestations;

  const slsaEntries = entries.filter(
    (entry) => field(entry, "predicateType") === slsaPredicateType
  );

  const bundle = field(slsaEntries[0], "bundle");

  if (slsaEntries.length !== 1 || !isMetadataObject(bundle)) {
    throw new Error(
      "npm provenance must contain a single SLSA v1 attestation bundle."
    );
  }

  return JSON.stringify(bundle);
};

const verifyVerifiedStatementSubject = (
  ghOutputJson: string,
  version: string,
  expectedSha512: string
): void => {
  const parsed: unknown = JSON.parse(ghOutputJson);

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("gh attestation verify returned no verified attestations.");
  }

  const expectedPurl = `pkg:npm/${purlPackageName}@${version}`;
  const results: readonly unknown[] = parsed;

  const hasMatchingSubject = results.some((entry) => {
    const subjects = field(entry, "verificationResult", "statement", "subject");

    if (!Array.isArray(subjects)) {
      return false;
    }

    const candidates: readonly unknown[] = subjects;

    return candidates.some(
      (subject) =>
        field(subject, "name") === expectedPurl &&
        field(subject, "digest", "sha512") === expectedSha512
    );
  });

  if (!hasMatchingSubject) {
    throw new Error(
      "Verified npm provenance subject does not match the published package artifact."
    );
  }
};

const verifySlsaAttestation = (
  input: ProvenanceVerificationInput,
  runCommand: RunCommand
): void => {
  const workDir = mkdtempSync(nodePath.join(tmpdir(), "docs-provenance-"));

  try {
    const tarballPath = nodePath.join(workDir, "package.tgz");
    const bundlePath = nodePath.join(workDir, "bundle.json");
    writeFileSync(tarballPath, input.tarball);
    writeFileSync(bundlePath, input.bundleJson, "utf-8");

    const output = runCommand("gh", [
      "attestation",
      "verify",
      tarballPath,
      "--bundle",
      bundlePath,
      "--digest-alg",
      "sha512",
      "--repo",
      repositorySlug,
      "--signer-workflow",
      signerWorkflow,
      "--source-ref",
      releaseWorkflowRef,
      "--source-digest",
      input.revision,
      "--cert-oidc-issuer",
      githubOidcIssuer,
      "--predicate-type",
      slsaPredicateType,
      "--deny-self-hosted-runners",
      "--format",
      "json",
    ]);

    verifyVerifiedStatementSubject(
      output,
      input.version,
      createHash("sha512").update(input.tarball).digest("hex")
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
};

const readBoundedResponse = async (
  response: Response,
  maxBytes: number,
  oversizedMessage: string
): Promise<Buffer> => {
  const declaredLength = response.headers.get("content-length");

  if (declaredLength !== null && Number(declaredLength) > maxBytes) {
    await response.body?.cancel();
    throw new Error(oversizedMessage);
  }

  if (response.body === null) {
    const bytes = Buffer.from(await response.arrayBuffer());

    if (bytes.length > maxBytes) {
      throw new Error(oversizedMessage);
    }

    return bytes;
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    total += buffer.byteLength;

    if (total > maxBytes) {
      throw new Error(oversizedMessage);
    }

    chunks.push(buffer);
  }

  return Buffer.concat(chunks, total);
};

const fetchRegistryBytes = async (
  fetchImpl: typeof globalThis.fetch,
  url: string,
  maxBytes: number,
  unavailableMessage: string,
  oversizedMessage: string
): Promise<Buffer> => {
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(unavailableMessage);
  }

  return readBoundedResponse(response, maxBytes, oversizedMessage);
};

const resolveManualDocsRelease = async (
  version: string,
  fetchImpl: typeof globalThis.fetch,
  runCommand: RunCommand
) => {
  validateVersion(version);
  const readGit: ReadGit = (args) => runCommand("git", args);

  const attestationsBytes = await fetchRegistryBytes(
    fetchImpl,
    expectedAttestationsUrl(version),
    maxAttestationsBytes,
    "npm provenance attestations are unavailable for this package version.",
    "npm returned oversized provenance attestations."
  );

  const tarball = await fetchRegistryBytes(
    fetchImpl,
    expectedTarballUrl(version),
    maxTarballBytes,
    "The exact package tarball is unavailable from npm.",
    "npm returned an oversized package tarball."
  );

  const revision = validateRevision(
    readGit([
      "rev-parse",
      "--verify",
      `refs/tags/${packageName}@${version}^{commit}`,
    ]).trim()
  );

  const bundleJson = extractSlsaBundleJson(attestationsBytes.toString("utf-8"));
  verifySlsaAttestation({ version, revision, bundleJson, tarball }, runCommand);

  if (!readMainFirstParents(readGit).has(revision)) {
    throw new Error(
      "The release commit must be on the protected main branch's first-parent history."
    );
  }

  if (
    parseManifest(readGit(["show", `${revision}:package.json`])).version !==
    version
  ) {
    throw new Error("The release tag's root package does not match npm.");
  }

  const tree = readGit([
    "ls-tree",
    "-r",
    "-z",
    revision,
    "--",
    "apps/docs",
    "tests/tooling/docs-examples.test.ts",
    "tests/types",
  ]).split("\0");

  if (
    tree.some((entry) => entry !== "" && !/^100(?:644|755) blob /u.test(entry))
  ) {
    throw new Error("Documentation trees must contain regular files only.");
  }

  return { revision, version };
};

export const resolveDocsRelease = async (
  env: DocsReleaseEnv,
  adapters: DocsReleaseAdapters = {}
) => {
  const artifact = env.BUILD_ARTIFACT ?? "";

  if (artifact === "") {
    return resolveManualDocsRelease(
      env.DOCS_VERSION ?? "",
      adapters.fetch ?? globalThis.fetch,
      adapters.runCommand ?? capture
    );
  }

  if (
    artifact !== "documentation-build" ||
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/main"
  ) {
    throw new Error(
      "Automatic documentation must use the release run's CI artifact."
    );
  }

  const readManifest =
    adapters.readManifest ?? (() => readFileSync("package.json", "utf-8"));

  return {
    revision: validateRevision(env.GITHUB_SHA ?? ""),
    version: publishedRootVersion(readManifest(), env.PUBLISHED_PACKAGES ?? ""),
  };
};

if (import.meta.main) {
  const release = await resolveDocsRelease(process.env);
  const output = process.env["GITHUB_OUTPUT"];

  if (output === undefined || output === "") {
    throw new Error("GITHUB_OUTPUT is required.");
  }

  appendFileSync(
    output,
    `revision=${release.revision}\nversion=${release.version}\n`
  );
}
