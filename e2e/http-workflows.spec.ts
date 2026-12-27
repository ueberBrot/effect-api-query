import { expect } from "@playwright/test";
import * as HttpStatus from "effect/http/HttpStatus";

import {
  enableDemoWrites,
  everyBrowser,
  startExampleTest as test,
} from "./example-application.ts";

test("a first typed write seeds the generated cache entry", async ({
  exampleUrl,
  page,
  writeToken,
}) => {
  await page.goto(`${exampleUrl}/workflows?example=minimal`);
  await enableDemoWrites(page, writeToken);
  await expect(
    page.getByRole("heading", { name: "First read and write" })
  ).toBeVisible();

  const write = page.getByRole("button", {
    name: "Write and seed the cache",
  });

  await expect(write).toBeEnabled();
  await write.click();
  await expect(
    page.getByText("Current title: My first typed write", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("The mutation response updated the exact query key.")
  ).toBeVisible();
});

test("requires write access and atomically checks document revisions", async ({
  exampleUrl,
  page,
  writeToken,
}) => {
  await page.goto(`${exampleUrl}/workflows?example=metadata`);
  const document = `${exampleUrl}/api/workflows/document`;
  const readings = `${exampleUrl}/api/workflows/readings`;
  const before = await page.request.get(document);
  const etag = '"document-1"';
  expect(before.headers()["etag"]).toBe(etag);
  const headers = { "if-match": etag, origin: exampleUrl };

  const write = async (title: string) =>
    await page.request.post(document, { data: { title }, headers });

  const deniedDocument = await write("Anonymous title");
  expect(deniedDocument.status()).toBe(HttpStatus.fromLiteral("Unauthorized"));

  const deniedReadings = await page.request.post(readings, {
    data: { room: "lab" },
    headers: { origin: exampleUrl },
  });

  expect(deniedReadings.status()).toBe(HttpStatus.fromLiteral("Unauthorized"));
  const afterDenial = await page.request.get(document);
  expect(afterDenial.headers()["etag"]).toBe(etag);

  await enableDemoWrites(page, writeToken);

  const writes = await Promise.all([
    write("First title"),
    write("Second title"),
  ]);

  const statuses = writes.map((response) => response.status());
  expect(statuses).toContain(HttpStatus.fromLiteral("OK"));
  expect(statuses).toContain(HttpStatus.fromLiteral("PreconditionFailed"));

  const conflict = writes.find(
    (response) =>
      response.status() === HttpStatus.fromLiteral("PreconditionFailed")
  );

  expect(await conflict?.json()).toMatchObject({
    currentEtag: '"document-2"',
  });
  const after = await page.request.get(document);
  expect(after.headers()["etag"]).toBe('"document-2"');
  expect(await after.json()).toMatchObject({ revision: 2 });
});

for (const format of ["sse", "ndjson"]) {
  test(
    `${format} retains four updates, exposes the latest value, and cancels`,
    { tag: everyBrowser },
    async ({ exampleUrl, page }) => {
      await page.goto(`${exampleUrl}/workflows?example=streams`);
      await page.getByLabel("HTTP stream format").selectOption(format);
      await page.getByRole("button", { name: "Start streams" }).click();
      await expect(
        page.getByText("Latest update: 8", { exact: true })
      ).toBeVisible();
      await expect(
        page.getByText("Streams idle", { exact: true })
      ).toBeVisible();
      await expect(
        page
          .getByRole("list", { name: "Retained HTTP history" })
          .getByRole("listitem")
      ).toHaveText(["Update 5", "Update 6", "Update 7", "Update 8"]);
      await page.getByRole("button", { name: "Start streams" }).click();
      await expect(
        page.getByRole("button", { name: "Stop streams" })
      ).toBeEnabled();
      await page.getByRole("button", { name: "Stop streams" }).click();
      await expect(
        page.getByText("Streams idle", { exact: true })
      ).toBeVisible();
    }
  );
}

test(
  "multipart upload reports the received file and rejects an oversized selection",
  { tag: everyBrowser },
  async ({ exampleUrl, page }) => {
    await page.goto(`${exampleUrl}/workflows?example=upload`);
    await page.getByLabel("Attachment", { exact: true }).setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("hello"),
    });
    await page.getByRole("button", { name: "Upload attachment" }).click();
    await expect(
      page.getByText("Received notes.txt: 5 bytes", { exact: true })
    ).toBeVisible();
    await page.getByLabel("Attachment", { exact: true }).setInputFiles({
      name: "large.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(65_537),
    });
    await page.getByRole("button", { name: "Upload attachment" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "Choose a nonempty file up to 64 KiB."
    );
  }
);
