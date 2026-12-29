import * as v from "valibot";

import { getBodyMessage, HttpError, ValidationError } from "./request/errors.ts";
import { requestLines } from "./request/lines.ts";
import { request } from "./request/request.ts";
import {
	type Collection,
	type CollectionMetadata,
	type CollectionNameOptions,
	createDocumentParser,
	type DocumentInputOf,
	type FieldSelection,
	type Fields,
	getCollectionSchema,
	type HitDocument,
	type IncludeField,
} from "./collection.ts";
import {
	createIssuesHandler,
	getId,
	type HandleIssues,
	ignoreCollectionNotFound,
	type ImportFailure,
	isNotFound,
	mapErrors,
	type OnInvalidDocument,
	parseResponseWith,
	TypesenseConflictError,
	TypesenseImportError,
} from "./errors.ts";
import {
	buildFilter,
	type Condition,
	type Filter,
	type FilterBuilder,
	getFilterBuilder,
} from "./filter.ts";
import { type ClientOptions, createEndpoint, createHeaders, segment } from "./http.ts";

export interface CollectionInfo {
	name: string;
	numDocuments: number;
	createdAt: Date;
	/** The `metadata` of its definition, which is empty without any. */
	metadata: CollectionMetadata;
}

/** An option of a field that the collection on the server has another value for. */
export interface FieldDifference {
	/** Path of the field. */
	field: string;
	option: "facet" | "infix" | "locale" | "optional" | "sort" | "stem" | "type";
	/** Of the definition. */
	expected: string | boolean;
	/** On the server, or `null` for the `type` of a field that does not exist there. */
	actual: string | boolean | null;
}

export interface Alias {
	name: string;
	collectionName: string;
}

export interface CreateCollectionOptions extends CollectionNameOptions {
	/**
	 * Keeps a collection or alias that exists with the name, also when its fields differ, which `verify()` tells. Also
	 * needs the action `collections:get`.
	 */
	ifNotExists?: boolean | undefined;
}

/** Options of the client for requests that can be repeated. */
export interface IndexClientOptions extends ClientOptions {
	/**
	 * Retries after network errors, an `attemptTimeout`, and HTTP 408, 429 and 5xx, within the timeout of the request. The
	 * default is 2, and 0 turns them off. For requests that read, and for writes with the same result when they are sent
	 * twice: `upsert()`, `import()` with the action `upsert`, `delete()`, `deleteByIds()`, `deleteByFilter()`, and
	 * `aliases.upsert()`. Others, like `import()` with the action `create`, are sent once.
	 */
	retries?: number | undefined;
	/**
	 * Milliseconds for each attempt of a request that is retried, but not of `import()` and `export()`, which take longer.
	 * There is none by default, so that a request that hangs uses up its timeout, and is not retried.
	 */
	attemptTimeout?: number | undefined;
}

export interface ImportOptions {
	/** `create` fails for documents with an existing ID, `upsert` replaces them. The default is `create`. */
	action?: "create" | "upsert" | undefined;
	/** Documents for each request. The default is 1000. */
	batchSize?: number | undefined;
	/** Milliseconds for each batch, including retries, or `false` for no limit. The default is 60 seconds. */
	timeout?: number | false | undefined;
	/**
	 * Leaves out documents that don't match the document schema, and calls this function for each, rather than throwing a
	 * `TypesenseImportError` for their batch, like when updating a collection in place. Not for documents that Typesense
	 * rejects, which still throw.
	 */
	onInvalidDocument?: OnInvalidDocument | undefined;
}

export interface ExportOptions<TInclude, TFields extends Fields = Fields> {
	/** Sent in the URL, whose length servers and proxies limit, so not for filters by many values. */
	filterBy?: ((f: FilterBuilder<TFields>) => Condition) | undefined;
	/** Top-level fields that documents only contain, and `id`. */
	includeFields?: ReadonlyArray<TInclude> | undefined;
	/** Milliseconds to wait for each part of the response, or `false` for no limit. The default is 60 seconds. */
	timeout?: number | false | undefined;
	/**
	 * Leaves out documents that don't match the document schema, and calls this function for each, rather than throwing a
	 * `ValidationError`.
	 */
	onInvalidDocument?: OnInvalidDocument | undefined;
}

const defaultBulkTimeout = 60_000;

const defaultRetries = 2;

/** Of the filter in the URL, which proxies often limit to 8 kB. */
const maxFilterLength = 4000;

/** The documents of a collection. */
export interface CollectionDocuments<TCollection extends Collection> {
	/**
	 * Imports the documents in batches, so that large datasets don't need to fit into memory, like from an async
	 * generator that reads a database. Throws a `TypesenseImportError` after the first batch with failures. Validates the
	 * documents of a batch with the document schema before sending any of them, because searches would throw for a
	 * document that doesn't match it, unless `onInvalidDocument` leaves them out.
	 *
	 * Returns how many documents were imported. Unlike the official client, it does not throw without documents, so check
	 * the `count` before deleting others, or use `syncDocuments()`.
	 */
	import: (
		documents: Iterable<DocumentInputOf<TCollection>> | AsyncIterable<DocumentInputOf<TCollection>>,
		options?: ImportOptions,
	) => Promise<{ count: number }>;
	/** Throws a `TypesenseImportError` when the document doesn't match the document schema. */
	upsert: (document: DocumentInputOf<TCollection>) => Promise<void>;
	/** Returns whether the document existed, which can be `false` after a retry of a request that did delete it. */
	delete: (id: string) => Promise<boolean>;
	/**
	 * Deletes the documents with the IDs, and returns how many existed, or fewer after a retry. Sends as many requests as
	 * the length of a URL needs. Without IDs, it deletes nothing.
	 */
	deleteByIds: (ids: Iterable<string>) => Promise<number>;
	/**
	 * Deletes the documents that match the filter, and returns how many, or fewer after a retry. Sent in the URL, whose
	 * length servers and proxies limit, so not for filters by many values. For many IDs, use `deleteByIds()`.
	 */
	deleteByFilter: (
		filterBy: (f: FilterBuilder<TCollection["fields"]>) => Condition,
	) => Promise<number>;
	/**
	 * All documents, or those that match `filterBy`, validated with the document schema, so with its output. Only reads, so
	 * an API key with the action `documents:export` is enough. With `includeFields`, only those top-level
	 * fields and `id`, like the IDs for a sitemap. Reads the documents as they are iterated, so that they don't need to
	 * fit into memory, and throws errors while iterating. `Array.fromAsync()` returns them as an array.
	 */
	export: <const TInclude extends IncludeField<TCollection> = never>(
		options?: ExportOptions<TInclude, TCollection["fields"]>,
	) => AsyncIterable<HitDocument<TCollection, FieldSelection<never, TInclude>>>;
}

/**
 * Needs an API key with the actions of the methods it calls, like `collections:create` and `documents:import`. Services
 * depend on the parts they use, so that tests can pass a fake.
 */
export interface TypesenseIndexClient {
	/** The documents of the collection, or of another one with the same definition, with the `name` of the options. */
	collection: <TCollection extends Collection>(
		collection: TCollection,
		options?: CollectionNameOptions,
	) => CollectionDocuments<TCollection>;
	collections: {
		/** Throws a `TypesenseConflictError` when a collection with the name exists, unless `ifNotExists` is set. */
		create: (collection: Collection, options?: CreateCollectionOptions) => Promise<void>;
		/**
		 * Deletes the collection with all its documents, if it exists, and creates it again, like for tests. Searches fail in
		 * between, so use `indexDocuments()` for a collection that an app searches. Throws for the name of an alias, rather
		 * than deleting the collection behind it. Also needs the actions `collections:get` and `collections:delete`.
		 */
		reset: (collection: Collection, options?: CollectionNameOptions) => Promise<void>;
		/** Also accepts an alias, for the collection behind it. Needs the action `collections:get`. */
		retrieve: (name: string) => Promise<CollectionInfo | null>;
		/**
		 * Compares the fields of the definition with those on the server, like in CI for a collection that something else
		 * indexes, and returns the differences, which are none when searches can use all fields. Only compares options that
		 * the definition depends on, so not `additionalOptions`, options that only the server has, or its other fields. Needs
		 * the action `collections:get`. Throws a `CollectionNotFoundError` when the collection does not exist.
		 */
		verify: (
			collection: Collection,
			options?: CollectionNameOptions,
		) => Promise<Array<FieldDifference>>;
		/** The collections that the API key has access to. */
		list: () => Promise<Array<CollectionInfo>>;
		/**
		 * Throws a `CollectionNotFoundError` when the collection does not exist. For the name of an alias, Typesense deletes
		 * the collection behind it.
		 */
		delete: (name: string) => Promise<void>;
	};
	aliases: {
		/** The name of the collection that the alias points to. */
		retrieve: (name: string) => Promise<string | null>;
		list: () => Promise<Array<Alias>>;
		/** Creates the alias, or switches it to another collection. */
		upsert: (name: string, collectionName: string) => Promise<void>;
		delete: (name: string) => Promise<void>;
	};
}

const collectionInfoSchema = v.pipe(
	v.object({
		name: v.string(),
		num_documents: v.number(),
		created_at: v.number(),
		metadata: v.optional(v.record(v.string(), v.unknown()), {}),
	}),
	v.transform(({ name, num_documents, created_at, metadata }): CollectionInfo => {
		return {
			name,
			numDocuments: num_documents,
			createdAt: new Date(created_at * 1000),
			metadata,
		};
	}),
);

const serverFieldSchema = v.object({
	name: v.string(),
	type: v.string(),
	facet: v.optional(v.boolean(), false),
	infix: v.optional(v.boolean(), false),
	locale: v.optional(v.string(), ""),
	optional: v.optional(v.boolean(), false),
	sort: v.optional(v.boolean(), false),
	stem: v.optional(v.boolean(), false),
});

function getFieldDifferences(
	collection: Collection,
	serverFields: ReadonlyArray<v.InferOutput<typeof serverFieldSchema>>,
): Array<FieldDifference> {
	const sortFields = new Set(collection.sortFields);

	return Object.entries(collection.fields).flatMap(([path, { type, optional, options }]) => {
		const actual = serverFields.find(({ name }) => name === path);

		if (actual == null) {
			return [{ field: path, option: "type", expected: type, actual: null }];
		}

		/** Only what the definition depends on, like not a field that is only a facet on the server. */
		const expected: Partial<Record<FieldDifference["option"], string | boolean>> = {
			type,
			...(optional ? undefined : { optional }),
			...(options.facet === true ? { facet: true } : undefined),
			...(sortFields.has(path) ? { sort: true } : undefined),
			...(options.infix === true ? { infix: true } : undefined),
			...(options.stem != null ? { stem: options.stem } : undefined),
			...(options.locale != null ? { locale: options.locale } : undefined),
		};

		return (Object.keys(expected) as Array<FieldDifference["option"]>)
			.filter((option) => expected[option] !== actual[option])
			.map((option): FieldDifference => {
				return { field: path, option, expected: expected[option]!, actual: actual[option] };
			});
	});
}

const aliasSchema = v.pipe(
	v.object({ name: v.string(), collection_name: v.string() }),
	v.transform(({ name, collection_name }): Alias => {
		return { name, collectionName: collection_name };
	}),
);

const importResultSchema = v.object({
	success: v.boolean(),
	id: v.optional(v.string()),
	error: v.optional(v.string()),
});

async function* batch<T>(
	items: Iterable<T> | AsyncIterable<T>,
	size: number,
): AsyncGenerator<Array<T>> {
	let current: Array<T> = [];

	for await (const item of items) {
		current.push(item);

		if (current.length >= size) {
			yield current;
			current = [];
		}
	}

	if (current.length > 0) {
		yield current;
	}
}

/** Typesense trims IDs in filters, "*" matches all documents, and backticks and backslashes cannot be escaped. */
function isFilterableId(id: string): boolean {
	return id !== "" && id === id.trim() && !/[`*\\]/.test(id);
}

/** IDs whose filter fits into a URL. An ID that is longer has its own batch. */
function* batchIds(ids: Iterable<string>): Generator<Array<string>> {
	let current: Array<string> = [];
	let length = 0;

	for (const id of ids) {
		/** With the encoded backticks, comma and space around it. */
		const idLength = encodeURIComponent(id).length + 10;

		if (current.length > 0 && length + idLength > maxFilterLength) {
			yield current;
			current = [];
			length = 0;
		}

		current.push(id);
		length += idLength;
	}

	if (current.length > 0) {
		yield current;
	}
}

function isDocumentNotFound(error: unknown): boolean {
	return (
		error instanceof HttpError &&
		error.status === 404 &&
		getBodyMessage(error.body)?.startsWith("Could not find a document") === true
	);
}

function parseLines(text: string): Array<unknown> {
	return text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line) as unknown);
}

/**
 * Serializes documents, and validates what searches will read, which is the JSON, without `undefined` and with `null` for
 * `NaN`. Sends the input of the schema, not its output, which searches transform. Leaves out invalid documents when
 * there is a handler for them.
 */
function serializeDocuments(
	collection: Collection,
	name: string,
	documents: ReadonlyArray<unknown>,
	handleIssues?: HandleIssues,
): Array<string> {
	const failures: Array<ImportFailure> = [];

	const lines = documents.flatMap((document) => {
		const line = JSON.stringify(document);
		const result = v.safeParse(collection.documentSchema, JSON.parse(line));

		if (!result.success) {
			if (handleIssues != null) {
				handleIssues(document, result.issues);
				return [];
			}

			const error = result.issues
				.map((issue) => {
					const path = v.getDotPath(issue);

					return path != null ? `${path}: ${issue.message}` : issue.message;
				})
				.join("; ");
			failures.push({ id: getId(document), error });
		}

		return [line];
	});

	if (failures.length > 0) {
		throw new TypesenseImportError(name, failures);
	}

	return lines;
}

/** @see {@link https://typesense.org/docs/latest/api/} */
export function createTypesenseIndexClient(options: IndexClientOptions): TypesenseIndexClient {
	const { apiKey, attemptTimeout, fetch, retries = defaultRetries } = options;

	const endpoint = createEndpoint(options.url);
	const headers = createHeaders(apiKey);

	/** For requests that read, and for writes with the same result when they are sent twice. */
	const repeatable = { attemptTimeout, isRepeatable: true, retries };

	/** Returns how many documents were imported, without those that `onInvalidDocument` handles. */
	async function importBatch(
		collection: Collection,
		name: string,
		documents: ReadonlyArray<unknown>,
		{
			action,
			onInvalidDocument,
			timeout,
		}: Required<Pick<ImportOptions, "action" | "timeout">> &
			Pick<ImportOptions, "onInvalidDocument">,
	): Promise<number> {
		const url = endpoint(`/collections/${segment(name)}/documents/import`, {
			action,
			return_id: true,
		});
		const lines = serializeDocuments(
			collection,
			name,
			documents,
			createIssuesHandler(name, { method: "POST", url }, onInvalidDocument),
		);

		if (lines.length === 0) {
			return 0;
		}

		const { data } = await mapErrors(
			request(url, {
				method: "post",
				fetch,
				headers: { ...headers, "content-type": "text/plain" },
				body: lines.join("\n"),
				responseType: "text",
				timeout,
				/** Creating documents again would fail for those that the first attempt did create. */
				isRepeatable: action === "upsert",
				retries,
			}),
			name,
		);

		/** Responds with 200 and one result for each document, also when documents fail. */
		const results = parseResponseWith({ method: "POST", url }, () =>
			parseLines(data).map((line) => v.parse(importResultSchema, line)),
		);
		const failures = results
			.filter((result) => !result.success)
			.map(({ id, error }): ImportFailure => {
				return { id, error: error ?? "Unknown error" };
			});

		if (failures.length > 0) {
			throw new TypesenseImportError(name, failures);
		}

		return lines.length;
	}

	/** Deletes the documents of a filter that is not empty. */
	async function deleteByFilter(name: string, filter: Filter): Promise<number> {
		const { data } = await mapErrors(
			request(endpoint(`/collections/${segment(name)}/documents`, { filter_by: filter }), {
				...repeatable,
				method: "delete",
				fetch,
				headers,
				responseType: "json",
				schema: v.object({ num_deleted: v.number() }),
			}),
			name,
		);

		return data.num_deleted;
	}

	async function deleteDocument(name: string, id: string): Promise<boolean> {
		/** URLs resolve these as path segments, so the request would delete something else, like the collection. */
		if (id === "." || id === "..") {
			return (await deleteByFilter(name, getFilterBuilder<Fields>().eq("id", id))) > 0;
		}

		if (id === "") {
			return false;
		}

		try {
			await mapErrors(
				request(endpoint(`/collections/${segment(name)}/documents/${segment(id)}`), {
					...repeatable,
					method: "delete",
					fetch,
					headers,
					responseType: "void",
				}),
				name,
			);

			return true;
		} catch (error) {
			if (isDocumentNotFound(error)) {
				return false;
			}

			throw error;
		}
	}

	function getDocuments<TCollection extends Collection>(
		collection: TCollection,
		{ name = collection.name }: CollectionNameOptions = {},
	): CollectionDocuments<TCollection> {
		return {
			async import(documents, importOptions = {}) {
				const {
					action = "create",
					batchSize = 1000,
					onInvalidDocument,
					timeout = defaultBulkTimeout,
				} = importOptions;

				let count = 0;

				for await (const documentsBatch of batch(documents, batchSize)) {
					count += await importBatch(collection, name, documentsBatch, {
						action,
						onInvalidDocument,
						timeout,
					});
				}

				return { count };
			},

			async upsert(document) {
				const [line] = serializeDocuments(collection, name, [document]);

				await mapErrors(
					request(endpoint(`/collections/${segment(name)}/documents`, { action: "upsert" }), {
						...repeatable,
						method: "post",
						fetch,
						headers: { ...headers, "content-type": "application/json" },
						body: line,
						responseType: "void",
					}),
					name,
				);
			},

			delete: (id) => deleteDocument(name, id),

			async deleteByIds(ids) {
				const uniqueIds = [...new Set(ids)];
				let count = 0;

				for (const idsBatch of batchIds(uniqueIds.filter((id) => isFilterableId(id)))) {
					count += await deleteByFilter(name, getFilterBuilder<Fields>().in("id", idsBatch));
				}

				/** Not blank ones, which no document has. */
				for (const id of uniqueIds.filter((id) => id !== "" && !isFilterableId(id))) {
					count += (await deleteDocument(name, id)) ? 1 : 0;
				}

				return count;
			},

			async deleteByFilter(filterBy) {
				const filter = buildFilter(filterBy);

				/** Typesense requires a filter, and deleting all documents is better done by deleting the collection. */
				if (filter == null) {
					throw new Error("Cannot delete documents without a filter.");
				}

				return deleteByFilter(name, filter);
			},

			async *export<const TInclude extends IncludeField<TCollection> = never>(
				exportOptions: ExportOptions<TInclude, TCollection["fields"]> = {},
			) {
				const {
					filterBy,
					includeFields = [],
					onInvalidDocument,
					timeout = defaultBulkTimeout,
				} = exportOptions;
				const parseDocument = createDocumentParser(collection, { includeFields });
				const parameters = {
					filter_by: buildFilter(filterBy) ?? undefined,
					include_fields:
						includeFields.length > 0 ? [...new Set(["id", ...includeFields])].join(",") : undefined,
				};
				const url = endpoint(`/collections/${segment(name)}/documents/export`, parameters);
				const lines = await mapErrors(
					requestLines(url, { fetch, headers, retries, timeout }),
					name,
				);

				const handleIssues = createIssuesHandler(name, { method: "GET", url }, onInvalidDocument);

				for await (const line of lines) {
					const document = parseResponseWith(
						{ method: "GET", url },
						() => JSON.parse(line) as unknown,
					);
					const result = parseDocument(document);

					if (result.success) {
						/** The types pick the included fields, which the schema validates. */
						yield result.output as HitDocument<TCollection, FieldSelection<never, TInclude>>;
					} else if (handleIssues != null) {
						handleIssues(document, result.issues);
					} else {
						throw new ValidationError({ issues: result.issues, method: "GET", url: url.href });
					}
				}
			},
		};
	}

	async function createCollection(collection: Collection, name: string): Promise<void> {
		await mapErrors(
			request(endpoint("/collections"), {
				method: "post",
				fetch,
				headers,
				json: getCollectionSchema(name, collection),
				responseType: "void",
			}),
		);
	}

	async function retrieveCollection(name: string): Promise<CollectionInfo | null> {
		try {
			const { data } = await request(
				endpoint(`/collections/${segment(name)}`, { exclude_fields: "fields" }),
				{
					...repeatable,
					fetch,
					headers,
					responseType: "json",
					schema: collectionInfoSchema,
				},
			);

			return data;
		} catch (error) {
			if (isNotFound(error)) {
				return null;
			}

			throw error;
		}
	}

	async function deleteCollection(name: string): Promise<void> {
		await mapErrors(
			request(endpoint(`/collections/${segment(name)}`), {
				method: "delete",
				fetch,
				headers,
				responseType: "void",
			}),
			name,
		);
	}

	return {
		collection: getDocuments,

		collections: {
			async create(collection, { ifNotExists = false, name = collection.name } = {}) {
				if (!ifNotExists) {
					await createCollection(collection, name);
					return;
				}

				/** Typesense would create a collection with the name of an alias, which then hides the alias. */
				if ((await retrieveCollection(name)) != null) {
					return;
				}

				try {
					await createCollection(collection, name);
				} catch (error) {
					/** Something else created it in the meantime. */
					if (!(error instanceof TypesenseConflictError)) {
						throw error;
					}
				}
			},

			async reset(collection, { name = collection.name } = {}) {
				const existing = await retrieveCollection(name);

				if (existing != null && existing.name !== name) {
					throw new Error(
						`Cannot reset "${name}", which is an alias of the collection "${existing.name}".`,
					);
				}

				if (existing != null) {
					await ignoreCollectionNotFound(deleteCollection(name));
				}

				await createCollection(collection, name);
			},

			retrieve: retrieveCollection,

			async verify(collection, { name = collection.name } = {}) {
				const { data } = await mapErrors(
					request(endpoint(`/collections/${segment(name)}`), {
						...repeatable,
						fetch,
						headers,
						responseType: "json",
						schema: v.object({ fields: v.array(serverFieldSchema) }),
					}),
					name,
				);

				return getFieldDifferences(collection, data.fields);
			},

			async list() {
				const { data } = await request(endpoint("/collections", { exclude_fields: "fields" }), {
					...repeatable,
					fetch,
					headers,
					responseType: "json",
					schema: v.array(collectionInfoSchema),
				});

				return data;
			},

			delete: deleteCollection,
		},

		aliases: {
			async retrieve(name) {
				try {
					const { data } = await request(endpoint(`/aliases/${segment(name)}`), {
						...repeatable,
						fetch,
						headers,
						responseType: "json",
						schema: aliasSchema,
					});

					return data.collectionName;
				} catch (error) {
					if (isNotFound(error)) {
						return null;
					}

					throw error;
				}
			},

			async list() {
				const { data } = await request(endpoint("/aliases"), {
					...repeatable,
					fetch,
					headers,
					responseType: "json",
					schema: v.object({ aliases: v.array(aliasSchema) }),
				});

				return data.aliases;
			},

			async upsert(name, collectionName) {
				await request(endpoint(`/aliases/${segment(name)}`), {
					...repeatable,
					method: "put",
					fetch,
					headers,
					json: { collection_name: collectionName },
					responseType: "void",
				});
			},

			async delete(name) {
				await request(endpoint(`/aliases/${segment(name)}`), {
					method: "delete",
					fetch,
					headers,
					responseType: "void",
				});
			},
		},
	};
}
