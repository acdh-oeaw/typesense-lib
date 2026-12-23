import * as v from "valibot";

import { requestLines } from "./request/lines.ts";
import { request } from "./request/request.ts";
import {
	type Collection,
	type CollectionMetadata,
	type CollectionNameOptions,
	type DocumentInputOf,
	type FieldSelection,
	getCollectionSchema,
	type HitDocument,
	type IncludeField,
	selectDocumentSchema,
} from "./collection.ts";
import {
	type ImportFailure,
	isNotFound,
	mapErrors,
	parseResponseWith,
	TypesenseImportError,
} from "./errors.ts";
import { buildFilter, type Condition, type FilterBuilder } from "./filter.ts";
import { type ClientOptions, createEndpoint, createHeaders, segment } from "./http.ts";

export interface CollectionInfo {
	name: string;
	numDocuments: number;
	createdAt: Date;
	/** The `metadata` of its definition, which is empty without any. */
	metadata: CollectionMetadata;
}

export interface Alias {
	name: string;
	collectionName: string;
}

export interface ImportOptions {
	/** `create` fails for documents with an existing ID, `upsert` replaces them. The default is `create`. */
	action?: "create" | "upsert" | undefined;
	/** Documents for each request. The default is 1000. */
	batchSize?: number | undefined;
	/** Milliseconds for each batch, or `false` for no limit. The default is 60 seconds. */
	timeout?: number | false | undefined;
}

export interface ExportOptions<TInclude> {
	/** Top-level fields that documents only contain, and `id`. */
	includeFields?: ReadonlyArray<TInclude> | undefined;
	/** Milliseconds to wait for each part of the response, or `false` for no limit. The default is 60 seconds. */
	timeout?: number | false | undefined;
}

const defaultBulkTimeout = 60_000;

/** The documents of a collection. */
export interface CollectionDocuments<TCollection extends Collection> {
	/**
	 * Imports the documents in batches, so that large datasets don't need to fit into memory, like from an async
	 * generator that reads a database. Throws a `TypesenseImportError` after the first batch with failures. Validates the
	 * documents of a batch with the document schema before sending any of them, because searches would throw for a
	 * document that doesn't match it.
	 */
	import: (
		documents: Iterable<DocumentInputOf<TCollection>> | AsyncIterable<DocumentInputOf<TCollection>>,
		options?: ImportOptions,
	) => Promise<{ count: number }>;
	/** Throws a `TypesenseImportError` when the document doesn't match the document schema. */
	upsert: (document: DocumentInputOf<TCollection>) => Promise<void>;
	delete: (id: string) => Promise<void>;
	/** Deletes the documents that match the filter, and returns how many. */
	deleteByFilter: (
		filterBy: (f: FilterBuilder<TCollection["fields"]>) => Condition,
	) => Promise<number>;
	/**
	 * All documents, validated with the document schema, so with its output. With `includeFields`, only those top-level
	 * fields and `id`, like the IDs for a sitemap. Reads the documents as they are iterated, so that they don't need to
	 * fit into memory, and throws errors while iterating. `Array.fromAsync()` returns them as an array.
	 */
	export: <const TInclude extends IncludeField<TCollection> = never>(
		options?: ExportOptions<TInclude>,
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
		/** Throws a `TypesenseConflictError` when a collection with the name exists. */
		create: (collection: Collection, options?: CollectionNameOptions) => Promise<void>;
		retrieve: (name: string) => Promise<CollectionInfo | null>;
		/** The collections that the API key has access to. */
		list: () => Promise<Array<CollectionInfo>>;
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

function parseLines(text: string): Array<unknown> {
	return text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line) as unknown);
}

function getId(document: unknown): string | undefined {
	return typeof document === "object" &&
		document != null &&
		"id" in document &&
		typeof document.id === "string"
		? document.id
		: undefined;
}

/**
 * Serializes documents, and validates what searches will read, which is the JSON, without `undefined` and with `null` for
 * `NaN`. Sends the input of the schema, not its output, which searches transform.
 */
function serializeDocuments(
	collection: Collection,
	name: string,
	documents: ReadonlyArray<unknown>,
): Array<string> {
	const failures: Array<ImportFailure> = [];

	const lines = documents.map((document) => {
		const line = JSON.stringify(document);
		const result = v.safeParse(collection.documentSchema, JSON.parse(line));

		if (!result.success) {
			const error = result.issues
				.map((issue) => {
					const path = v.getDotPath(issue);

					return path != null ? `${path}: ${issue.message}` : issue.message;
				})
				.join("; ");
			failures.push({ id: getId(document), error });
		}

		return line;
	});

	if (failures.length > 0) {
		throw new TypesenseImportError(name, failures);
	}

	return lines;
}

/** @see {@link https://typesense.org/docs/latest/api/} */
export function createTypesenseIndexClient(options: ClientOptions): TypesenseIndexClient {
	const { apiKey, fetch } = options;

	const endpoint = createEndpoint(options.url);
	const headers = createHeaders(apiKey);

	async function importBatch(
		collection: Collection,
		name: string,
		documents: ReadonlyArray<unknown>,
		{ action, timeout }: { action: string; timeout: number | false },
	): Promise<void> {
		const lines = serializeDocuments(collection, name, documents);
		const url = endpoint(`/collections/${segment(name)}/documents/import`, {
			action,
			return_id: true,
		});

		const { data } = await mapErrors(
			request(url, {
				method: "post",
				fetch,
				headers: { ...headers, "content-type": "text/plain" },
				body: lines.join("\n"),
				responseType: "text",
				timeout,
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
	}

	function getDocuments<TCollection extends Collection>(
		collection: TCollection,
		{ name = collection.name }: CollectionNameOptions = {},
	): CollectionDocuments<TCollection> {
		return {
			async import(documents, importOptions = {}) {
				const { action = "create", batchSize = 1000, timeout = defaultBulkTimeout } = importOptions;

				let count = 0;

				for await (const documentsBatch of batch(documents, batchSize)) {
					await importBatch(collection, name, documentsBatch, { action, timeout });
					count += documentsBatch.length;
				}

				return { count };
			},

			async upsert(document) {
				const [line] = serializeDocuments(collection, name, [document]);

				await mapErrors(
					request(endpoint(`/collections/${segment(name)}/documents`, { action: "upsert" }), {
						method: "post",
						fetch,
						headers: { ...headers, "content-type": "application/json" },
						body: line,
						responseType: "void",
					}),
					name,
				);
			},

			async delete(id) {
				await mapErrors(
					request(endpoint(`/collections/${segment(name)}/documents/${segment(id)}`), {
						method: "delete",
						fetch,
						headers,
						responseType: "void",
					}),
					name,
				);
			},

			async deleteByFilter(filterBy) {
				const filter = buildFilter(filterBy);

				/** Typesense requires a filter, and deleting all documents is better done by deleting the collection. */
				if (filter == null) {
					throw new Error("Cannot delete documents without a filter.");
				}

				const { data } = await mapErrors(
					request(endpoint(`/collections/${segment(name)}/documents`, { filter_by: filter }), {
						method: "delete",
						fetch,
						headers,
						responseType: "json",
						schema: v.object({ num_deleted: v.number() }),
					}),
					name,
				);

				return data.num_deleted;
			},

			async *export<const TInclude extends IncludeField<TCollection> = never>(
				exportOptions: ExportOptions<TInclude> = {},
			) {
				const { includeFields = [], timeout = defaultBulkTimeout } = exportOptions;
				const documentSchema = selectDocumentSchema(collection, { includeFields });
				const parameters =
					includeFields.length > 0
						? { include_fields: [...new Set(["id", ...includeFields])].join(",") }
						: {};
				const url = endpoint(`/collections/${segment(name)}/documents/export`, parameters);
				const lines = await mapErrors(requestLines(url, { fetch, headers, timeout }), name);

				for await (const line of lines) {
					/** The types pick the included fields, which the schema validates. */
					yield parseResponseWith({ method: "GET", url }, () =>
						v.parse(documentSchema, JSON.parse(line)),
					) as HitDocument<TCollection, FieldSelection<never, TInclude>>;
				}
			},
		};
	}

	return {
		collection: getDocuments,

		collections: {
			async create(collection, { name = collection.name } = {}) {
				await mapErrors(
					request(endpoint("/collections"), {
						method: "post",
						fetch,
						headers,
						json: getCollectionSchema(name, collection),
						responseType: "void",
					}),
				);
			},

			async retrieve(name) {
				try {
					const { data } = await request(
						endpoint(`/collections/${segment(name)}`, { exclude_fields: "fields" }),
						{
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
			},

			async list() {
				const { data } = await request(endpoint("/collections", { exclude_fields: "fields" }), {
					fetch,
					headers,
					responseType: "json",
					schema: v.array(collectionInfoSchema),
				});

				return data;
			},

			async delete(name) {
				await mapErrors(
					request(endpoint(`/collections/${segment(name)}`), {
						method: "delete",
						fetch,
						headers,
						responseType: "void",
					}),
					name,
				);
			},
		},

		aliases: {
			async retrieve(name) {
				try {
					const { data } = await request(endpoint(`/aliases/${segment(name)}`), {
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
					fetch,
					headers,
					responseType: "json",
					schema: v.object({ aliases: v.array(aliasSchema) }),
				});

				return data.aliases;
			},

			async upsert(name, collectionName) {
				await request(endpoint(`/aliases/${segment(name)}`), {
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
