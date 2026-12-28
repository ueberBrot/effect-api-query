import { directoryLimits } from "@effect-api-query/contracts";
import type { User } from "@effect-api-query/contracts";
import type { UseMutationResult } from "@tanstack/react-query";
import { useState } from "react";
import type { SubmitEvent } from "react";

import { ActionButton } from "./action-button.tsx";
import { EffectErrorDetails } from "./effect-error-details.tsx";

export interface CreateUserInput {
  readonly name: string;
  readonly locale?: string;
}

export const CreateUserForm = <Variables, Failure, Context>({
  adapter,
  createUser,
  toVariables,
}: {
  readonly adapter: "HTTP" | "RPC";
  readonly createUser: Pick<
    UseMutationResult<User, Failure, Variables, Context>,
    "data" | "error" | "isPending" | "mutate"
  >;
  readonly toVariables: (input: CreateUserInput) => Variables;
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

    const input =
      userLocale === ""
        ? { name: userName }
        : { name: userName, locale: userLocale };

    createUser.mutate(toVariables(input), {
      onSuccess: () => {
        setName("");
        setLocale("");
      },
    });
  };

  return (
    <>
      <form className="grid gap-3" onSubmit={submit}>
        <label className="text-text-tertiary grid gap-1.5 text-sm font-semibold">
          {adapter} name
          <input
            className="border-border-strong bg-background text-text-primary placeholder:text-placeholder focus:border-brand-500 focus:ring-brand-500/20 min-w-0 rounded-sm border px-3 py-2.5 outline-none focus:ring-2"
            maxLength={directoryLimits.nameLength}
            required
            value={name}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        </label>
        <label className="text-text-tertiary grid gap-1.5 text-sm font-semibold">
          {adapter} locale (optional)
          <input
            className="border-border-strong bg-background text-text-primary placeholder:text-placeholder focus:border-brand-500 focus:ring-brand-500/20 min-w-0 rounded-sm border px-3 py-2.5 outline-none focus:ring-2"
            maxLength={directoryLimits.localeLength}
            placeholder="en"
            value={locale}
            onChange={(event) => {
              setLocale(event.currentTarget.value);
            }}
          />
        </label>
        <ActionButton disabled={createUser.isPending} type="submit">
          {createUser.isPending ? "Adding user…" : `Add ${adapter} user`}
        </ActionButton>
      </form>
      {createUser.data === undefined ? null : (
        <p className="text-sm">
          {adapter} added {createUser.data.name}
        </p>
      )}
      <EffectErrorDetails error={createUser.error} />
    </>
  );
};
