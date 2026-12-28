# Share decoded values by default

Status: Accepted. Partially amends [ADR 0037](0037-own-stream-publication-through-query-core.md). Later amended: `schemaStructuralSharing` is gone, because its own walk turned the default rules off for the values beside a record. It could also keep a stale parent, because `Schema.is` ignores excess properties. A class with private state implements Effect's `Equal`, and a looser rule is a native `structuralSharing` function.

## Context

Query Core shares only plain objects and arrays. Effect contracts decode to `Date`, `Option`, `Map`, `Schema.Class`, and other values, so each refetch replaced them even when the response was equal. Applications had to opt in with `schemaStructuralSharing` per Schema.

## Decision

Query Core still decides when to share. Generated query, infinite, live, and metadata options carry a `structuralSharing` function that also compares decoded values. Accumulated streams do not carry it: elements that stay in the history keep their references, and native sharing compares only a publication that replaces every element. A live query keeps its last value when it starts again, so it also compares values across runs.

The comparison keeps an old value only when it can see all of its state. It does not use `Equal.equals` as the general rule: Effect 4.2 reports two different `URLSearchParams`, `Headers`, or promises as equal, ignores `Map` order, the name of a time zone, and the scale of a `BigDecimal`, and treats `0` and `-0` as equal. Values that the comparison does not know are always replaced. This includes `Redacted`, which hides its content, `HashMap` and `HashSet`, which hold internal nodes, and subclasses of built-in classes, which can add state. A semguard rule keeps `Equal.equals` out of the other cache modules.

An option on the query hides a QueryClient default. The query function therefore records the QueryClient's `structuralSharing` default for the data that it returns, and the sharing function follows it. Data written with `setQueryData`, results of `select`, and fetched strings or numbers have no record and use the default comparison, because the sharing function receives neither the QueryClient nor the key.

## Consequences

An equal refetch keeps every reference, so components that select unchanged values do not render again. Plain JSON costs about 1.8 times the native comparison. Extra private state in a `Schema.Class` is invisible to the comparison; `schemaStructuralSharing` stays for that case and for custom equivalences. A new reference no longer proves that the server answered, because an equal answer keeps the old one. The optimistic page writes of the Vite example depend on that proof, so they turn sharing off for that view. Generated options have one more property.
