import { directoryLimits } from "@effect-api-query/contracts";
import { ActionButton } from "@effect-api-query/shared/ui/action-button.tsx";
import { EffectErrorDetails } from "@effect-api-query/shared/ui/effect-error-details.tsx";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { SubmitEvent } from "react";

import type { ViteReactApplication } from "../../lib/application.ts";

export const CreateUserForm = ({
  application,
}: {
  readonly application: ViteReactApplication;
}) => {
  const { userWrites } = application;
  const [locale, setLocale] = useState("");
  const [name, setName] = useState("");
  const createUser = useMutation(userWrites.rpcCreate());

  const submitUser = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const userName = name.trim();
    const userLocale = locale.trim();

    if (userName.length === 0) {
      return;
    }

    const input =
      userLocale.length === 0
        ? { name: userName }
        : { name: userName, locale: userLocale };

    createUser.mutate(input, {
      onSuccess: () => {
        setLocale("");
        setName("");
      },
    });
  };

  return (
    <>
      <form
        className="user-form-grid grid gap-3 md:items-end"
        onSubmit={submitUser}
      >
        <label className="text-text-tertiary grid gap-1.5 text-sm font-semibold">
          Name
          <input
            className="border-border-strong bg-background text-text-primary placeholder:text-placeholder focus:border-brand-500 focus:ring-brand-500/20 min-w-0 rounded-sm border px-3 py-2.5 outline-none focus:ring-2"
            maxLength={directoryLimits.nameLength}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
            required
            value={name}
          />
        </label>
        <label className="text-text-tertiary grid gap-1.5 text-sm font-semibold">
          Locale (optional)
          <input
            className="border-border-strong bg-background text-text-primary placeholder:text-placeholder focus:border-brand-500 focus:ring-brand-500/20 min-w-0 rounded-sm border px-3 py-2.5 outline-none focus:ring-2"
            maxLength={directoryLimits.localeLength}
            onChange={(event) => {
              setLocale(event.currentTarget.value);
            }}
            placeholder="en"
            value={locale}
          />
        </label>
        <ActionButton disabled={createUser.isPending} type="submit">
          {createUser.isPending ? "Adding user..." : "Add user"}
        </ActionButton>
      </form>
      {createUser.data === undefined ? null : (
        <p className="text-sm">Added {createUser.data.name}</p>
      )}
      <EffectErrorDetails error={createUser.error} />
    </>
  );
};
