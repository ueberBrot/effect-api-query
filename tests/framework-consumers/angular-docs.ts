import { Component, signal } from "@angular/core";
import { injectQuery } from "@tanstack/angular-query";

import { rpc } from "./api.ts";

@Component({ selector: "app-user-name", template: "{{ user.data() }}" })
export class UserName {
  readonly id = signal(1);
  readonly user = injectQuery(() =>
    rpc.users.read.queryOptions({
      input: { id: this.id() },
      select: (user) => user.name,
    })
  );
}

declare const userName: UserName;
const name = userName.user.data();
true satisfies import("./contracts.js").Assert<
  import("./contracts.js").Equal<typeof name, string | undefined>
>;
