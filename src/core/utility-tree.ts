import { hashKey, skipToken } from "@tanstack/query-core";
import { Predicate } from "effect";

import { createBranchFilter } from "./branch-filter";
import type { FilterPath } from "./branch-filter";
import type { ClientSource } from "./client-source";
import { isCallback } from "./configure";
import type { QueryView } from "./inference";
import { materializeLeaf } from "./leaf-recipe";
import type { GeneratedLeaf, RunnerWrapper } from "./leaf-recipe";
import type {
  BufferedOperation,
  MutationOperation,
  OperationDescription,
  QueryPreparation,
  RuntimeKeyEncoder,
  StreamingOperation,
  TreeErrors,
  UnaryOperation,
} from "./operation";
import {
  prepareQueryInput,
  readPreparedInput,
  registerInputOwner,
} from "./prepared-input";
import type { PreparedInputOwner } from "./prepared-input";
import type { QueryFilter, QueryFilterOptions } from "./query-filter";
import { executeBuffered } from "./runtime";
import { prepareStream, prepareStreamFilter } from "./streamed-query";
import type {
  JsonValue,
  LivePolicyOptions,
  RunPromiseExit,
  StreamedPolicyOptions,
} from "./types";
import { utilityOperationKey, utilityRootKey } from "./utility-key";
import { defineLazyLeafDescriptor } from "./utility-node";
import {
  normalizeUtilityKeyPrefix,
  validateUtilityPaths,
} from "./utility-path";
import type { KeyPrefixInput } from "./utility-path";

interface PreparedQuery {
  readonly input: unknown;
  readonly key: readonly JsonValue[];
}

const freezeKey = (parts: JsonValue[]) => Object.freeze(parts);

const prepareQuery = (
  owner: PreparedInputOwner,
  input: unknown,
  operationKey: readonly JsonValue[],
  identity: readonly JsonValue[] = []
): PreparedQuery => {
  const reused = readPreparedInput(owner, input);
  if (owner.input._tag === "Inputless") {
    return {
      input: undefined,
      key:
        identity.length === 0
          ? operationKey
          : freezeKey([...operationKey, ...identity]),
    };
  }
  const prepared =
    reused ?? prepareQueryInput(owner.input, input, owner.encoder);
  return {
    input: prepared.input,
    key: freezeKey([...operationKey, prepared.keyValue, ...identity]),
  };
};

type LeafFilterOptions = QueryFilterOptions &
  LivePolicyOptions &
  Partial<StreamedPolicyOptions> & {
    readonly view?: QueryView;
    readonly input?: unknown;
    readonly sseOptions?: unknown;
  };

const matchLeafSegments = (
  filter: QueryFilter,
  inputIndex: number,
  inputless: boolean,
  hasInput: boolean,
  identity: readonly JsonValue[] | undefined
): QueryFilter => {
  if (filter.exact === true) {
    if (!inputless && !hasInput && identity !== undefined) {
      filter.predicate = () => false;
    }
    return filter;
  }
  const inputHash =
    hasInput && !inputless ? hashKey([filter.queryKey[inputIndex]]) : undefined;
  const identityIndex = inputless ? inputIndex : inputIndex + 1;
  const identityHash = identity && hashKey(identity);
  if (inputHash === undefined && identityHash === undefined) {
    return filter;
  }
  const { predicate } = filter;
  filter.predicate = (query) =>
    (inputHash === undefined ||
      hashKey([query.queryKey[inputIndex]]) === inputHash) &&
    (identityHash === undefined ||
      (query.queryKey.length >= identityIndex &&
        hashKey(query.queryKey.slice(identityIndex)) === identityHash)) &&
    (predicate?.(query) ?? true);
  return filter;
};

const createLeafFilter =
  (
    description: UnaryOperation | StreamingOperation,
    operationKey: readonly JsonValue[],
    owner: PreparedInputOwner
  ) =>
  (
    argument: LeafFilterOptions = {},
    defaults?: Partial<Record<"live" | "streamed", Record<string, unknown>>>
  ): QueryFilter => {
    const { view, input, ...filterOptions } = argument;
    if (view === undefined) {
      return { ...filterOptions, queryKey: operationKey };
    }

    const prefix = freezeKey([...operationKey, view]);
    const inputless = description.input._tag === "Inputless";
    const hasInput = Object.hasOwn(argument, "input");
    const { identity, options } =
      description.kind === "Streaming" &&
      (view === "live" || view === "streamed")
        ? prepareStreamFilter(
            description,
            filterOptions,
            defaults?.[view],
            view
          )
        : { identity: undefined, options: filterOptions };
    let queryKey = prefix;
    if (hasInput || (inputless && identity)) {
      queryKey = prepareQuery(owner, input, prefix, identity).key;
    }
    return matchLeafSegments(
      { ...options, queryKey },
      prefix.length,
      inputless,
      hasInput,
      identity
    );
  };

const prepareQueryOptions = (
  description: OperationDescription,

  argument: unknown
) => {
  if (argument !== undefined && !Predicate.isObject(argument)) {
    throw new TypeError("Query options must be an object");
  }
  const options = { ...argument };
  for (const option of ["queryKeyHashFn", "queryHash"] as const) {
    if (Object.hasOwn(options, option)) {
      throw description.errors.config(
        "UnsupportedQueryHash",
        `${option} must be configured through QueryClient defaults`
      );
    }
  }
  const { input } = options;
  delete options["input"];
  const requestOptions = description.takeOptions(options);
  return { input, options, requestOptions };
};

const finalizeQueryOptions = <QueryFn>(
  options: Record<string, unknown>,
  queryKey: readonly JsonValue[],
  queryFn: QueryFn
) => ({
  ...options,
  queryFn,
  queryKey,
});

const createKeyBuilder =
  (
    owner: PreparedInputOwner,
    operationKey: readonly JsonValue[],
    prepareIdentity?: (options: Record<string, unknown>) => readonly JsonValue[]
  ) =>
  (argument?: unknown) => {
    const inputless = owner.input._tag === "Inputless";
    if (
      !Predicate.isObject(argument) &&
      (argument !== undefined || !inputless)
    ) {
      throw new TypeError("Query key options must be an object");
    }
    const { input, ...options } = { ...argument };
    return prepareQuery(
      owner,
      inputless ? undefined : input,
      operationKey,
      prepareIdentity?.(options)
    ).key;
  };

const createQueryBuilders = (
  description: UnaryOperation | StreamingOperation,
  operationKey: readonly JsonValue[],
  owner: PreparedInputOwner,
  prepareOptions: (
    options: Record<string, unknown>,

    requestOptions: unknown,

    input: unknown
  ) => QueryPreparation,

  prepareIdentity?: (options: Record<string, unknown>) => readonly JsonValue[]
) => ({
  key: createKeyBuilder(owner, operationKey, prepareIdentity),

  options: (argument?: Record<string, unknown>) => {
    const { input, options, requestOptions } = prepareQueryOptions(
      description,
      argument
    );
    const prepared = prepareOptions(options, requestOptions, input);
    if (description.input._tag !== "Inputless" && input === skipToken) {
      return finalizeQueryOptions(prepared.options, operationKey, skipToken);
    }
    const query = prepareQuery(owner, input, operationKey, prepared.identity);
    return finalizeQueryOptions(
      prepared.options,
      query.key,
      prepared.makeQuery(query.input)
    );
  },
});

const createInfiniteBuilders = (
  description: UnaryOperation,
  operationKey: readonly JsonValue[],
  owner: PreparedInputOwner,
  runPromiseExit: RunPromiseExit<unknown>
) => {
  const infiniteOperationKey = freezeKey([...operationKey, "infinite"]);

  const infiniteKey =
    owner.input._tag === "Inputless"
      ? () => infiniteOperationKey
      : createKeyBuilder(owner, infiniteOperationKey);

  const infiniteOptions = (argument?: Record<string, unknown>) => {
    const { input, options, requestOptions } = prepareQueryOptions(
      description,
      argument
    );
    if (description.input._tag !== "Inputless" && input === skipToken) {
      return finalizeQueryOptions(options, infiniteOperationKey, skipToken);
    }

    const { initialPageParam } = options;
    const inputForPage =
      // oxlint-disable-next-line unicorn/no-useless-undefined
      description.input._tag === "Inputless" ? () => undefined : input;
    if (!isCallback(inputForPage)) {
      throw new TypeError("Infinite query input must be a page input function");
    }
    const initialInput = inputForPage(initialPageParam);
    const prepared = prepareQuery(owner, initialInput, infiniteOperationKey);

    return finalizeQueryOptions(
      options,
      prepared.key,
      async ({
        pageParam,
        signal,
      }: {
        readonly pageParam?: unknown;
        readonly signal: AbortSignal;
      }) => {
        const pageRequest = inputForPage(pageParam);
        const executionInput =
          description.input._tag === "Input"
            ? description.input.pageInput(pageRequest)
            : undefined;
        return executeBuffered(
          description,
          "infinite",
          executionInput,
          runPromiseExit,
          requestOptions,
          signal
        );
      }
    );
  };

  return { infiniteKey, infiniteOptions };
};

interface LeafRunners {
  readonly query: RunPromiseExit<unknown>;
  readonly call: RunPromiseExit<unknown>;
  readonly mutation: RunPromiseExit<unknown>;
}

const createBufferedBuilders = (
  description: UnaryOperation | MutationOperation,
  operationKey: readonly JsonValue[],
  runners: LeafRunners,
  owner?: PreparedInputOwner
) => {
  const mutationKey = freezeKey([...operationKey, "mutation"]);

  const prepareDirect = (argument: Record<string, unknown> = {}) => {
    const options = { ...argument };
    const prepared = readPreparedInput(owner, options["input"]);
    return {
      input: prepared === undefined ? options["input"] : prepared.input,
      requestOptions: description.takeOptions(options),
    };
  };

  const call = async (
    argument?: Record<string, unknown> & { readonly signal?: AbortSignal }
  ) => {
    const { input, requestOptions } = prepareDirect(argument);
    return executeBuffered(
      description,
      "call",
      input,
      runners.call,
      requestOptions,
      argument?.signal
    );
  };
  const bindDirectEffect =
    <Result>(
      invoke: (...args: Parameters<BufferedOperation["invoke"]>) => Result
    ) =>
    (argument?: Record<string, unknown>) => {
      const { input, requestOptions } = prepareDirect(argument);
      return invoke(input, requestOptions);
    };

  const mutationOptions = (argument: Record<string, unknown> = {}) => {
    const options = { ...argument };
    const requestOptions = description.takeOptions(options);
    return {
      ...options,

      mutationFn: async (variables: unknown) =>
        executeBuffered(
          description,
          "mutation",
          variables,
          runners.mutation,
          requestOptions
        ),
      mutationKey,
    };
  };
  return {
    call,
    effect: bindDirectEffect(description.invoke),
    mutationKey: () => mutationKey,
    mutationOptions,
  };
};

const createUnaryBuilders = (
  description: UnaryOperation,
  operationKey: readonly JsonValue[],
  owner: PreparedInputOwner,
  runners: LeafRunners
) => {
  const runPromiseExit = runners.query;
  const queryOperationKey = freezeKey([...operationKey, "query"]);
  const query = createQueryBuilders(
    description,
    queryOperationKey,
    owner,
    (options, requestOptions) => ({
      identity: [],
      options,
      makeQuery:
        (input) =>
        async ({ signal }) =>
          executeBuffered(
            description,
            "query",
            input,
            runPromiseExit,
            requestOptions,
            signal
          ),
    })
  );
  const { prepareMetadata } = description;
  const metadataQuery =
    prepareMetadata === undefined
      ? undefined
      : createQueryBuilders(
          description,
          freezeKey([...operationKey, "metadata"]),
          owner,
          (options, requestOptions, input) => ({
            identity: [],
            options,
            makeQuery: prepareMetadata(
              options,
              runPromiseExit,
              requestOptions,
              description.input._tag !== "Inputless" && input === skipToken
            ),
          })
        );

  return {
    queryFilter: createLeafFilter(description, operationKey, owner),
    ...createInfiniteBuilders(description, operationKey, owner, runPromiseExit),
    ...createBufferedBuilders(description, operationKey, runners, owner),
    queryKey: query.key,
    queryOptions: query.options,
    ...(metadataQuery === undefined
      ? undefined
      : {
          metadataKey: metadataQuery.key,
          metadataOptions: metadataQuery.options,
        }),
  };
};

const closeOnDispose = (
  operation: StreamingOperation,
  untilDisposed: TreeSource["untilDisposed"]
): StreamingOperation => ({
  ...operation,
  stream: (sseOptions) => {
    const source = operation.stream(sseOptions);
    return {
      ...source,
      open: (input, requestOptions) =>
        untilDisposed(source.open(input, requestOptions)),
    };
  },
});

const createStreamingBuilders = (
  streaming: StreamingOperation,
  operationKey: readonly JsonValue[],
  owner: PreparedInputOwner,
  runPromiseExit: RunPromiseExit<unknown>,
  untilDisposed: TreeSource["untilDisposed"]
) => {
  const description = closeOnDispose(streaming, untilDisposed);
  const createView = (operation: "live" | "streamed") =>
    createQueryBuilders(
      description,
      freezeKey([...operationKey, operation]),
      owner,
      (options, requestOptions) => {
        const {
          identity,
          options: rest,
          makeQuery,
        } = prepareStream(description, options, operation);
        return {
          identity,
          options: rest,
          makeQuery: (input) =>
            makeQuery(input, runPromiseExit, requestOptions),
        };
      },
      (options) => prepareStream(description, options, operation).identity
    );
  const live = createView("live");
  const streamed = createView("streamed");

  return {
    queryFilter: createLeafFilter(description, operationKey, owner),
    liveKey: live.key,
    liveOptions: live.options,
    streamedKey: streamed.key,
    streamedOptions: streamed.options,
  };
};

const normalizeKeyEncoders = (
  operations: readonly OperationDescription[],
  suppliedEncoders: ReadonlyMap<string, unknown>,
  errors: TreeErrors
): ReadonlyMap<string, RuntimeKeyEncoder> => {
  const requiresEncoderById = new Map<string, boolean>();
  for (const operation of operations) {
    if (operation.kind !== "Mutation" && operation.input._tag === "Input") {
      requiresEncoderById.set(operation.id, operation.input.requiresEncoder);
    }
  }
  for (const [id, encoder] of suppliedEncoders) {
    if (encoder === undefined) {
      continue;
    }
    if (!requiresEncoderById.has(id)) {
      throw errors.unknownEncoder(id);
    }
    if (!isCallback(encoder)) {
      throw new TypeError("Key encoders must be functions");
    }
  }
  for (const [id, required] of requiresEncoderById) {
    if (required && !isCallback(suppliedEncoders.get(id))) {
      throw errors.missingEncoder(id);
    }
  }
  const keyEncoders = new Map<string, RuntimeKeyEncoder>();
  for (const [id, encoder] of suppliedEncoders) {
    if (isCallback(encoder)) {
      keyEncoders.set(id, encoder);
    }
  }
  return keyEncoders;
};

interface BuildBranch {
  readonly node: Record<string, unknown>;
  readonly children: Map<string, BuildBranch>;
  readonly paths: FilterPath[];
}

const buildBranch = (key: readonly JsonValue[]): BuildBranch => {
  const paths: FilterPath[] = [];
  return {
    node: { key: () => key, queryFilter: createBranchFilter(key, paths) },
    children: new Map(),
    paths,
  };
};

const freezeBranch = (branch: BuildBranch) => {
  for (const child of branch.children.values()) {
    freezeBranch(child);
  }
  return Object.freeze(branch.node);
};

const operationViews = (
  operation: OperationDescription
): readonly QueryView[] => {
  if (operation.kind === "Mutation") {
    return [];
  }
  if (operation.kind === "Streaming") {
    return ["live", "streamed"];
  }
  return operation.prepareMetadata === undefined
    ? ["query", "infinite"]
    : ["query", "infinite", "metadata"];
};

const insertLeaf = (
  tree: BuildBranch,
  prefix: readonly JsonValue[],
  description: OperationDescription,
  keyEncoder: RuntimeKeyEncoder | undefined,
  source: TreeSource
) => {
  const { path: segments } = description;
  const operationKey = utilityOperationKey(prefix, segments);
  const filterPath: FilterPath = {
    key: operationKey,
    views: operationViews(description),
  };
  let branch = tree;
  branch.paths.push(filterPath);
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (segment === undefined) {
      continue;
    }
    let child = branch.children.get(segment);
    if (child === undefined) {
      child = buildBranch(
        freezeKey([...prefix, ...segments.slice(0, index + 1)])
      );
      branch.children.set(segment, child);
      branch.node[segment] = child.node;
    }
    branch = child;
    branch.paths.push(filterPath);
  }

  const leafName = segments.at(-1);
  if (leafName === undefined) {
    throw new TypeError("Validated operation paths must have a leaf");
  }
  const leafKey = () => operationKey;
  let inputOwner: PreparedInputOwner | undefined;
  const buildLeaf = (wrapRunner?: RunnerWrapper): GeneratedLeaf => {
    const runners: LeafRunners = {
      query:
        wrapRunner?.(source.interruptOnDisposeRunner) ??
        source.interruptOnDisposeRunner,
      call:
        wrapRunner?.(source.awaitOnDisposeRunner) ??
        source.awaitOnDisposeRunner,
      mutation: source.awaitOnDisposeRunner,
    };
    if (description.kind === "Mutation") {
      return Object.freeze({
        key: leafKey,
        ...createBufferedBuilders(description, operationKey, runners),
      });
    }
    if (inputOwner === undefined) {
      inputOwner = { input: description.input, encoder: keyEncoder };
      registerInputOwner(leafKey, inputOwner);
    }
    const builders =
      description.kind === "Streaming"
        ? createStreamingBuilders(
            description,
            operationKey,
            inputOwner,
            runners.query,
            source.untilDisposed
          )
        : createUnaryBuilders(description, operationKey, inputOwner, runners);
    return Object.freeze({ key: leafKey, ...builders });
  };
  let base: GeneratedLeaf | undefined;
  const rebuild = (wrapRunner?: RunnerWrapper) =>
    wrapRunner === undefined ? (base ??= buildLeaf()) : buildLeaf(wrapRunner);
  Object.defineProperty(
    branch.node,
    leafName,
    defineLazyLeafDescriptor(() => materializeLeaf({ rebuild, layers: [] }))
  );
};

export type TreeSource = Pick<
  ClientSource<unknown>,
  | "untilDisposed"
  | "interruptOnDisposeRunner"
  | "awaitOnDisposeRunner"
  | "dispose"
>;

const createTree = (
  prefix: readonly JsonValue[],
  operations: readonly OperationDescription[],
  keyEncoders: ReadonlyMap<string, RuntimeKeyEncoder>,
  source: TreeSource
) => {
  const tree = buildBranch(prefix);
  const { dispose } = source;
  if (dispose !== undefined) {
    tree.node["dispose"] = dispose;
    Object.defineProperty(tree.node, Symbol.asyncDispose, { value: dispose });
  }

  for (const operation of operations) {
    insertLeaf(tree, prefix, operation, keyEncoders.get(operation.id), source);
  }
  return freezeBranch(tree);
};

export const createUtilityTree = (
  operations: readonly OperationDescription[],
  options: {
    readonly prefixOptions: KeyPrefixInput;
    readonly keyNamespace: readonly string[];
    readonly keyEncoders: ReadonlyMap<string, unknown>;
    readonly source: TreeSource;
    readonly errors: TreeErrors;
  }
): Record<string, unknown> => {
  const prefix = utilityRootKey(
    normalizeUtilityKeyPrefix(
      options.prefixOptions,
      options.errors.invalidPrefix
    ),
    options.keyNamespace
  );
  validateUtilityPaths(operations, ({ id }, issue, segments) =>
    issue === "invalid"
      ? options.errors.invalidPath(id)
      : options.errors.pathCollision(
          id,
          segments,
          issue === "duplicate" ? "duplicates" : "collides with"
        )
  );
  const { dispose } = options.source;
  if (dispose !== undefined) {
    const owned = operations.find(({ path }) => path[0] === "dispose");
    if (owned !== undefined) {
      throw options.errors.pathCollision(
        owned.id,
        ["dispose"],
        "collides with"
      );
    }
  }
  return createTree(
    prefix,
    operations,
    normalizeKeyEncoders(operations, options.keyEncoders, options.errors),
    options.source
  );
};
