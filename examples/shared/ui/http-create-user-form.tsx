import { directoryLimits } from "@effect-api-query/contracts";
import type { User } from "@effect-api-query/contracts";
import type { UseMutationResult } from "@tanstack/react-query";
import { useState } from "react";
import type { SubmitEvent } from "react";

import { ActionButton } from "./action-button.tsx";
import { EffectErrorDetails } from "./effect-error-details.tsx";

export interface CreateUserInput {
  readonly payload: { readonly name: string; readonly locale?: string };
}

export const HttpCreateUserForm = <Failure, Context>({
  createUser,
}: {
  readonly createUser: Pick<
    UseMutationResult<User, Failure, CreateUserInput, Context>,
    "data" | "error" | "isPending" | "mutate"
  >;
}) => {
  const [name, setName] = useState("");
  const [locale, setLocale] = useState("");

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const userName = name.trim();

    if (userName.length === 0) {
      return;
    }

    const userLocale = locale.trim();

    const payload =
      userLocale === ""
        ? { name: userName }
        : { name: userName, locale: userLocale };

    createUser.mutate(
      { payload },
      {
        onSuccess: () => {
          setName("");
          setLocale("");
        },
      }
    );
  };

  return (
    <>
      <form className="grid gap-3" onSubmit={submit}>
        <label className="grid gap-1">
          HTTP name
          <input
            className="border-border-strong bg-muted border p-2"
            maxLength={directoryLimits.nameLength}
            required
            value={name}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        </label>
        <label className="grid gap-1">
          HTTP locale (optional)
          <input
            className="border-border-strong bg-muted border p-2"
            maxLength={directoryLimits.localeLength}
            value={locale}
            onChange={(event) => {
              setLocale(event.currentTarget.value);
            }}
          />
        </label>
        <ActionButton disabled={createUser.isPending} type="submit">
          Add HTTP user
        </ActionButton>
      </form>
      {createUser.data === undefined ? null : (
        <p>HTTP added {createUser.data.name}</p>
      )}
      <EffectErrorDetails error={createUser.error} />
    </>
  );
};
