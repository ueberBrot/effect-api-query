import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { EffectHttpApiQueryConfigError } from "#effect-api-query";

import { captureThrown } from "../fixtures/async";
import { collisionFixture, collisions } from "../fixtures/http-paths";
import type { Collision } from "../fixtures/http-paths";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";

const id = "http-collision-diagnostics";

const inspect = (conflict: Collision) =>
  Effect.sync(() => {
    const { build } = collisionFixture(conflict);
    const report = () => captureThrown(EffectHttpApiQueryConfigError, build);
    const first = report();
    const second = report();

    if (first.path === undefined) {
      throw new TypeError("Missing conflicting path");
    }

    const before = [...first.path];
    Reflect.set(first.path, 0, "edited");
    const retry = report();

    return {
      before,
      previous: second.path,
      retry: retry.path,
      named: retry.message.includes(JSON.stringify(before)),
      code: retry.code,
      group: retry.groupId,
      endpoint: retry.endpoint,
    };
  });

oracleProperty({
  owns: [
    "src/http/operation.ts#pathCollision",
    "src/http/contract.ts#httpContractEndpoints",
    "src/core/utility-path.ts#validateUtilityPaths",
  ],
  law: {
    statement:
      "Reject the same conflicting HTTP declarations on every factory call and name the conflicting path in the message. Editing an earlier diagnostic cannot affect a separate error or the contract path on a later attempt.",
    authority:
      "ADRs 0009, 0022 and 0046 on eager validation, literal HTTP declarations and frozen utilities.",
    limits:
      "An HTTP contract reused by three ready-client factory calls, with a root operation before or after a conflicting branch or a second root operation. Try a JavaScript write to a readonly diagnostic.",
  },
  histories: {
    enumerated: collisions,
    states: collisions.map(({ order }) => order),
  },
  label: ({ order }) => order,
  reached: ({ order }) => [order],
  ...effectChecks(
    id,
    ({ group, endpoint, path }: Collision) => ({
      before: path,
      previous: path,
      retry: path,
      named: true,
      code: "EndpointPathCollision",
      group,
      endpoint,
    }),
    inspect
  ),
  calibrations: [
    corruptObservation(id, "descendant", {
      name: "changed a previously issued error",
      checkpoint: "previous",
      value: ["edited", "read"],
    }),
  ],
});
