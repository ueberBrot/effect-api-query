import { hashKey, skipToken } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import { mutationAttempt, queryAttempt } from "./attempt";
import type { LeafSettings } from "./attempt";
import { createBranchFilter } from "./branch-filter";
import type { FilterPath } from "./branch-filter";
import type { ClientSource, LeafRunners } from "./client-source";
import { isCallback, mergeMutationOptions } from "./configure";
import type { RuntimeOptions, RuntimeQueryBuilder } from "./configure";
import { withDecodedSharing } from "./decoded-sharing";
import type { QueryView } from "./inference";
import {
  branchKey,
  entryKey,
  entrySlotIndexes,
  utilityOperationKey,
  utilityRootKey,
  viewKey,
} from "./key-layout";
import { defineLeaf } from "./leaf-recipe";
import { shareMetadataOptions } from "./metadata-query";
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
  isPreparedInput,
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
import type { RuntimeUtilityNode } from "./utility-node";
import {
  normalizeUtilityKeyPrefix,
  validateUtilityPaths,
} from "./utility-path";
import type { KeyPrefixInput } from "./utility-path";

interface PreparedQuery {
  readonly input: unknown;
  readonly key: readonly JsonValue[];
}

const prepareQuery = (
  owner: PreparedInputOwner,
  input: unknown,
  view: readonly JsonValue[],
  identity: readonly JsonValue[] = []
): PreparedQuery => {
  const reused = readPreparedInput(owner, input);

  if (owner.input._tag === "Inputless") {
    return { input: undefined, key: entryKey(view, [], identity) };
  }

  const prepared =
    reused ?? prepareQueryInput(owner.input, input, owner.encoder);

  return {
    input: prepared.input,
    key: entryKey(view, [prepared.keyValue], identity),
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
  view: QueryKey,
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

  const { input: inputIndex, policy: identityIndex } = entrySlotIndexes(
    view,
    inputless
  );

  const inputHash =
    hasInput && !inputless ? hashKey([filter.queryKey[inputIndex]]) : undefined;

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
    owner: PreparedInputOwner,
    { queries }: LeafSettings
  ) =>
  (argument: LeafFilterOptions = {}): QueryFilter => {
    const { view, input, ...filterOptions } = argument;

    if (view === undefined) {
      if (input !== undefined) {
        throw new TypeError("queryFilter input requires a view");
      }

      return { ...filterOptions, queryKey: operationKey };
    }

    const prefix = viewKey(operationKey, view);
    const inputless = description.input._tag === "Inputless";
    const hasInput = Object.hasOwn(argument, "input");

    if (inputless && input !== undefined) {
      throw new TypeError("queryFilter input requires an operation with input");
    }

    const { identity, options } =
      description.kind === "Streaming" &&
      (view === "live" || view === "streamed")
        ? prepareStreamFilter(
            description,
            filterOptions,
            queries[view]?.policy,
            view
          )
        : { identity: undefined, options: filterOptions };

    let queryKey: readonly JsonValue[] = prefix;

    if (hasInput || (inputless && identity)) {
      queryKey = prepareQuery(owner, input, prefix, identity).key;
    }

    return matchLeafSegments(
      { ...options, queryKey },
      prefix,
      inputless,
      hasInput,
      identity
    );
  };

const prepareQueryOptions = (
  description: OperationDescription,
  defaults: RuntimeOptions | undefined,
  argument: unknown
) => {
  if (argument !== undefined && !Predicate.isObject(argument)) {
    throw new TypeError("Query options must be an object");
  }

  const options: RuntimeOptions = { ...defaults, ...argument };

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

const createKeyBuilder =
  (
    owner: PreparedInputOwner,
    operationKey: readonly JsonValue[],
    prepareIdentity?: (options: RuntimeOptions) => readonly JsonValue[]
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
  view: QueryView,
  leafKey: readonly JsonValue[],
  owner: PreparedInputOwner,
  settings: LeafSettings,
  prepareOptions: (
    options: RuntimeOptions,
    requestOptions: unknown
  ) => QueryPreparation,
  prepareIdentity?: (options: RuntimeOptions) => readonly JsonValue[]
) => {
  const operationKey = viewKey(leafKey, view);
  const defaults = settings.queries[view]?.policy;

  const buildOptions: RuntimeQueryBuilder = (argument) => {
    const { input, options, requestOptions } = prepareQueryOptions(
      description,
      defaults,
      argument
    );

    const prepared = prepareOptions(options, requestOptions);

    if (description.input._tag !== "Inputless" && input === skipToken) {
      return {
        ...prepared.options,
        queryFn: skipToken,
        queryKey: operationKey,
      };
    }

    const query = prepareQuery(owner, input, operationKey, prepared.identity);

    return {
      ...prepared.options,
      queryFn: queryAttempt(settings, view, prepared.makeQuery(query.input)),
      queryKey: query.key,
    };
  };

  return {
    key: createKeyBuilder(
      owner,
      operationKey,
      prepareIdentity &&
        ((options) => prepareIdentity({ ...defaults, ...options }))
    ),
    options: buildOptions,
  };
};

const createInfiniteBuilders = (
  description: UnaryOperation,
  operationKey: readonly JsonValue[],
  owner: PreparedInputOwner,
  runPromiseExit: RunPromiseExit<unknown>,
  settings: LeafSettings
) => {
  const infiniteOperationKey = viewKey(operationKey, "infinite");

  const infiniteKey =
    owner.input._tag === "Inputless"
      ? () => infiniteOperationKey
      : createKeyBuilder(owner, infiniteOperationKey);

  const infiniteOptions: RuntimeQueryBuilder = (argument) => {
    const { input, options, requestOptions } = prepareQueryOptions(
      description,
      settings.queries.infinite?.policy,
      argument
    );

    if (description.input._tag !== "Inputless" && input === skipToken) {
      return {
        ...withDecodedSharing(options),
        queryFn: skipToken,
        queryKey: infiniteOperationKey,
      };
    }

    const { initialPageParam } = options;

    const inputForPage =
      // oxlint-disable-next-line unicorn/no-useless-undefined
      description.input._tag === "Inputless" ? () => undefined : input;

    if (!isCallback(inputForPage)) {
      throw new TypeError("Infinite query input must be a page input function");
    }

    const pageInputFor = (pageParam: unknown) => {
      const pageInput = inputForPage(pageParam);

      if (isPreparedInput(pageInput)) {
        throw new TypeError(
          "Infinite query input must return input values, not prepared tokens"
        );
      }

      return pageInput;
    };

    const initialInput = pageInputFor(initialPageParam);
    const prepared = prepareQuery(owner, initialInput, infiniteOperationKey);

    return {
      ...withDecodedSharing(options),
      queryFn: queryAttempt(settings, "infinite", async (context) => {
        const pageRequest = pageInputFor(context.pageParam);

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
          context.signal
        );
      }),
      queryKey: prepared.key,
    };
  };

  return { infiniteKey, infiniteOptions };
};

const createBufferedBuilders = (
  description: UnaryOperation | MutationOperation,
  operationKey: readonly JsonValue[],
  runners: LeafRunners,
  settings: LeafSettings,
  owner?: PreparedInputOwner
) => {
  const mutationKey = viewKey(operationKey, "mutation");

  const prepareDirect = (argument: RuntimeOptions = {}) => {
    const options = { ...argument };
    const prepared = readPreparedInput(owner, options["input"]);

    return {
      input: prepared === undefined ? options["input"] : prepared.input,
      requestOptions: description.takeOptions(options),
    };
  };

  const call = async (
    argument?: RuntimeOptions & { readonly signal?: AbortSignal }
  ) => {
    settings.owner?.assertActive();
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
    (argument?: RuntimeOptions) => {
      const { input, requestOptions } = prepareDirect(argument);

      return invoke(input, requestOptions);
    };

  const mutationOptions = (argument?: RuntimeOptions) => {
    const options = mergeMutationOptions(settings.mutations, argument);
    const requestOptions = description.takeOptions(options);

    return {
      ...options,

      mutationFn: mutationAttempt(settings, async (variables) =>
        executeBuffered(
          description,
          "mutation",
          variables,
          runners.mutation,
          requestOptions
        )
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
  runners: LeafRunners,
  settings: LeafSettings
) => {
  const runPromiseExit = runners.query;

  const query = createQueryBuilders(
    description,
    "query",
    operationKey,
    owner,
    settings,
    (options, requestOptions) => ({
      identity: [],
      options: withDecodedSharing(options),
      makeQuery: (input) => async (context) =>
        executeBuffered(
          description,
          "query",
          input,
          runPromiseExit,
          requestOptions,
          context.signal
        ),
    })
  );

  const { metadata } = description;

  const metadataQuery =
    metadata === undefined
      ? undefined
      : createQueryBuilders(
          description,
          "metadata",
          operationKey,
          owner,
          settings,
          (options, requestOptions) => ({
            identity: [],
            options: shareMetadataOptions(options),
            makeQuery: (input) => async (context) =>
              executeBuffered(
                metadata,
                "metadata",
                input,
                runPromiseExit,
                requestOptions,
                context.signal
              ),
          })
        );

  return {
    queryFilter: createLeafFilter(description, operationKey, owner, settings),
    ...createInfiniteBuilders(
      description,
      operationKey,
      owner,
      runPromiseExit,
      settings
    ),
    ...createBufferedBuilders(
      description,
      operationKey,
      runners,
      settings,
      owner
    ),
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

const createStreamingBuilders = (
  description: StreamingOperation,
  operationKey: readonly JsonValue[],
  owner: PreparedInputOwner,
  runners: LeafRunners,
  settings: LeafSettings
) => {
  const createView = (operation: "live" | "streamed") =>
    createQueryBuilders(
      description,
      operation,
      operationKey,
      owner,
      settings,
      (options, requestOptions) => {
        const prepared = prepareStream(
          description,
          operation === "live" ? withDecodedSharing(options) : options,
          operation
        );

        return {
          ...prepared,
          makeQuery: (input) => {
            const queryFn = prepared.makeQuery(
              input,
              runners.query,
              requestOptions
            );

            return async (context) =>
              await runners.trackStream(queryFn(context));
          },
        };
      },
      (options) => prepareStream(description, options, operation).identity
    );

  const live = createView("live");
  const streamed = createView("streamed");

  return {
    queryFilter: createLeafFilter(description, operationKey, owner, settings),
    liveKey: live.key,
    liveOptions: live.options,
    streamedKey: streamed.key,
    streamedOptions: streamed.options,
  };
};

const normalizeKeyEncoders = <Operation extends OperationDescription>(
  operations: readonly Operation[],
  suppliedEncoders: ReadonlyMap<string, unknown>,
  errors: TreeErrors<Operation>
): ReadonlyMap<string, RuntimeKeyEncoder> => {
  const encodable = new Map<
    string,
    { readonly operation: Operation; readonly required: boolean }
  >();

  for (const operation of operations) {
    if (operation.kind !== "Mutation" && operation.input._tag === "Input") {
      encodable.set(operation.id, {
        operation,
        required: operation.input.requiresEncoder,
      });
    }
  }

  const keyEncoders = new Map<string, RuntimeKeyEncoder>();

  for (const [id, encoder] of suppliedEncoders) {
    if (encoder === undefined) {
      continue;
    }

    if (!encodable.has(id)) {
      throw errors.unknownEncoder(
        id,
        operations.find((operation) => operation.id === id)
      );
    }

    if (!isCallback(encoder)) {
      throw new TypeError("Key encoders must be functions");
    }

    keyEncoders.set(id, encoder);
  }

  for (const [id, { operation, required }] of encodable) {
    if (required && !keyEncoders.has(id)) {
      throw errors.missingEncoder(operation);
    }
  }

  return keyEncoders;
};

interface BuildBranch {
  readonly node: RuntimeUtilityNode;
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

  return operation.metadata === undefined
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

  for (const [index, segment] of segments.slice(0, -1).entries()) {
    let child = branch.children.get(segment);

    if (child === undefined) {
      child = buildBranch(branchKey(prefix, segments.slice(0, index + 1)));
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

  const build = (settings: LeafSettings): RuntimeUtilityNode => {
    const runners = source.leafRunners(settings.owner?.wrapRunner);

    if (description.kind === "Mutation") {
      return {
        key: leafKey,
        ...createBufferedBuilders(description, operationKey, runners, settings),
      };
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
            runners,
            settings
          )
        : createUnaryBuilders(
            description,
            operationKey,
            inputOwner,
            runners,
            settings
          );

    return { key: leafKey, ...builders };
  };

  Object.defineProperty(
    branch.node,
    leafName,
    defineLeaf({ build, layers: [] })
  );
};

export type TreeSource = Pick<ClientSource<unknown>, "leafRunners" | "dispose">;

export const createUtilityTree = <Operation extends OperationDescription>(
  operations: readonly Operation[],
  {
    prefixOptions,
    keyNamespace,
    keyEncoders: suppliedEncoders,
    source,
    errors,
  }: {
    readonly prefixOptions: KeyPrefixInput;
    readonly keyNamespace: readonly string[];
    readonly keyEncoders: ReadonlyMap<string, unknown>;
    readonly source: TreeSource;
    readonly errors: TreeErrors<Operation>;
  }
): RuntimeUtilityNode => {
  const prefix = utilityRootKey(
    normalizeUtilityKeyPrefix(prefixOptions, errors.invalidPrefix),
    keyNamespace
  );

  validateUtilityPaths(operations, (operation, issue, segments) =>
    issue === "invalid"
      ? errors.invalidPath(operation)
      : errors.pathCollision(
          operation,
          segments,
          issue === "duplicate" ? "duplicates" : "collides with"
        )
  );

  const { dispose } = source;

  if (dispose !== undefined) {
    const owned = operations.find(({ path }) => path[0] === "dispose");

    if (owned !== undefined) {
      throw errors.pathCollision(owned, ["dispose"], "collides with");
    }
  }

  const keyEncoders = normalizeKeyEncoders(
    operations,
    suppliedEncoders,
    errors
  );

  const tree = buildBranch(prefix);

  if (dispose !== undefined) {
    tree.node["dispose"] = dispose;
    Object.defineProperty(tree.node, Symbol.asyncDispose, { value: dispose });
  }

  for (const operation of operations) {
    insertLeaf(tree, prefix, operation, keyEncoders.get(operation.id), source);
  }

  return freezeBranch(tree);
};
