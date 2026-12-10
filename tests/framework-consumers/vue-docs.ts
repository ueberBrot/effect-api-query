import { useQuery } from "@tanstack/vue-query";
import { skipToken } from "@ueberbrot/effect-api-query";
import { computed, ref } from "vue";

import { rpc } from "./api.ts";

const userId = ref<number | undefined>(1);
const options = computed(() =>
  rpc.users.read.queryOptions({
    input: userId.value === undefined ? skipToken : { id: userId.value },
    select: (user) => user.name,
  })
);

const user = useQuery(options);

true satisfies import("./contracts.js").Assert<
  import("./contracts.js").Equal<typeof user.data.value, string | undefined>
>;
