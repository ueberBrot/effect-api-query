"use client";

import { useQuery } from "@tanstack/react-query";
import { getDeclaredError } from "@ueberbrot/effect-api-query";

import { http } from "./docs-nextjs-api.ts";

export function UserCard({ id }: { readonly id: number }) {
  const user = useQuery(
    http.users.get.queryOptions({ input: { params: { id } } })
  );
  if (user.isPending) {
    return <p>Loading user…</p>;
  }
  if (getDeclaredError(user.error) === "user-not-found") {
    return <p role="alert">No user has ID {id}.</p>;
  }
  if (user.isError) {
    return <p role="alert">Could not load the user.</p>;
  }
  return <h1>{user.data.name}</h1>;
}
