// @vitest-environment jsdom

import type { CommandStatus } from "@effect-api-query/contracts";
import { startExampleRpcServer } from "@effect-api-query/server";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { startScoped } from "../../server/tests/fixtures/example-server.ts";
import { openOperationSession } from "../../server/tests/fixtures/operation-session.ts";
import { ViteReactExample } from "../src/app.tsx";
import { startViteReactApplication } from "../src/lib/application.ts";
import type { ViteReactApplication } from "../src/lib/application.ts";

describe("React consumers at the application owner boundary", () => {
  it.each([1, 2])(
    "remounts native observers when replacing owner clients at permission generation %s",
    async (permissionGeneration) => {
      await using server = await startScoped(startExampleRpcServer());
      let previous: ViteReactApplication | undefined;
      let current: ViteReactApplication | undefined;

      try {
        const session = await openOperationSession(server.url);
        previous = await startViteReactApplication({
          rpcUrl: server.rpcUrl,
          fetch: session.fetch,
        });
        const view = render(<ViteReactExample application={previous} />);
        const first = screen.getByRole("region", { name: "Command 1" });
        fireEvent.click(
          within(first).getByRole("button", { name: "Start command" })
        );
        await expect(
          within(first).findByText("Server state: running")
        ).resolves.toBeDefined();

        const [status] = previous.queryClient
          .getQueriesData<CommandStatus | null>({
            queryKey: previous.rpcQuery.commands.status.key(),
          })
          .map(([, data]) => data);

        expect(status?.operationId).toBeDefined();

        if (status === undefined || status === null) {
          throw new Error("Expected the started command status");
        }

        current = await startViteReactApplication({
          rpcUrl: server.rpcUrl,
          fetch: session.fetch,
          identity: { ...previous.identity, permissionGeneration },
        });
        view.rerender(<ViteReactExample application={current} />);
        expect({
          idleMutations: screen.getAllByText("Start mutation: idle").length,
          unstartedCommands: screen.getAllByText("Server state: not started")
            .length,
        }).toStrictEqual({ idleMutations: 2, unstartedCommands: 2 });
        const capturedCurrent = current;
        await vi.waitFor(() => {
          expect(
            capturedCurrent.queryClient.getQueryData(
              capturedCurrent.rpcQuery.users.list.queryKey()
            )
          ).toBeDefined();
        });
        await current.rpcQuery.commands.cancel
          .mutationOptions()
          .mutationFn({ operationId: status.operationId });
        await previous.dispose();
        expect({
          retiredQueries: previous.queryClient.getQueryCache().getAll(),
          currentMutations: current.queryClient.getMutationCache().getAll(),
        }).toStrictEqual({ retiredQueries: [], currentMutations: [] });
      } finally {
        cleanup();
        await previous?.dispose();
        await current?.dispose();
      }
    }
  );
});
