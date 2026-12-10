import { useQuery } from "@tanstack/solid-query";
import { skipToken } from "@ueberbrot/effect-api-query";
import { createSignal } from "solid-js";

import { rpc } from "./api.ts";

const [userId] = createSignal<number | undefined>(1);
const user = useQuery(() => {
  const id = userId();
  return rpc.users.read.queryOptions({
    input: id === undefined ? skipToken : { id },
    select: (value) => value.name,
  });
});

true satisfies import("./contracts.js").Assert<
  import("./contracts.js").Equal<typeof user.data, string | undefined>
>;
