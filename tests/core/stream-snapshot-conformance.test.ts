import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { replaySnapshot } from "../fixtures/snapshot-run";
import type { SnapshotEvent } from "../fixtures/snapshot-run";
import { checkTrace } from "../fixtures/spec-trace";

const runs: readonly {
  readonly name: string;
  readonly independent?: boolean;
  readonly turns: readonly (readonly SnapshotEvent[])[];
}[] = [
  { name: "a publication", turns: [["start"], ["publish"], ["clean"]] },
  {
    name: "a publication and a failed cleanup",
    turns: [["start"], ["publish"], ["break"]],
  },
  { name: "the end of the query", turns: [["start"], ["finish"]] },
  { name: "a failed query", turns: [["start"], ["fail"]] },
  { name: "a timeout", turns: [["start"], ["time_out"], ["clean"]] },
  {
    name: "an abort and a failed cleanup",
    turns: [["start"], ["abort"], ["break"]],
  },
  {
    name: "a cancelled refetch",
    turns: [["start"], ["cancel"], ["clean"]],
  },
  { name: "a cancelled persister", turns: [["cancel"], ["start"]] },
  {
    name: "a cancelled persister that goes on at once",
    turns: [["cancel", "start"]],
  },
  {
    name: "a cancelled persister starting with its own signal",
    turns: [["cancel", "start"]],
    independent: true,
  },
  { name: "a timed out persister", turns: [["time_out"], ["start"]] },
  {
    name: "a timeout just before a start",
    turns: [["time_out", "start"]],
  },
  {
    name: "an abort just before a start",
    turns: [["abort", "start"]],
  },
  { name: "a restored value", turns: [["restore"], ["start"]] },
  { name: "a failed persister", turns: [["lose"], ["start"]] },
  {
    name: "a persister starting as the cache accepts its restored value",
    turns: [["start_on_settle", "restore"]],
  },
  {
    name: "a persister starting as the cache records its error",
    turns: [["start_on_settle", "lose"]],
  },
  {
    name: "a publication just before the timeout and the abort",
    turns: [["start"], ["publish", "time_out", "abort"], ["clean"]],
  },
  {
    name: "a publication just after the timeout",
    turns: [["start"], ["time_out", "publish"], ["clean"]],
  },
];

describe("stream snapshot spec", () => {
  describe.each(runs)("$name", ({ turns, independent }) => {
    it.effect("settles as the spec allows", () =>
      Effect.promise(async () => {
        const { trace, last } = await replaySnapshot(turns, independent);
        expect(last.outcome).not.toBe("Pending");
        const outcome = await checkTrace("stream_snapshot", "snapshot", trace);
        expect(outcome).toStrictEqual({ kind: "matches" });
      })
    );
  });
});
