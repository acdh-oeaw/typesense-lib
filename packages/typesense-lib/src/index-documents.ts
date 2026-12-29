import type { Collection, CollectionNameOptions, DocumentInputOf } from "./collection.ts";
import type { CollectionDocuments, ImportOptions, TypesenseIndexClient } from "./index-client.ts";

/** The `name` is that of the alias, which is the name of the collection by default. */
export interface IndexDocumentsOptions extends CollectionNameOptions {
	client: {
		collections: Pick<TypesenseIndexClient["collections"], "create" | "delete" | "list">;
		aliases: Pick<TypesenseIndexClient["aliases"], "retrieve" | "upsert">;
		collection: <TCollection extends Collection>(
			collection: TCollection,
			options?: CollectionNameOptions,
		) => Pick<CollectionDocuments<TCollection>, "import">;
	};
	/** Timestamp in milliseconds, which the name of the new collection ends with. The default is the current time. */
	now?: number | undefined;
	/** Allows replacing the documents with none, which is an error otherwise, like of a source that is not available. */
	allowEmpty?: boolean | undefined;
	/**
	 * Also deletes the collection that the alias pointed to before, when something else created it, like a previous
	 * indexing script. The API key then needs the action `aliases:get`, and access to that collection.
	 */
	deletePreviousCollection?: boolean | undefined;
	/** Of the import, like smaller batches for large documents. */
	importOptions?: Pick<ImportOptions, "batchSize" | "timeout"> | undefined;
}

/** In the metadata of the collections that `indexDocuments()` creates, so that it never deletes others. */
const aliasMetadataKey = "typesense_lib_alias";

/**
 * Indexes the documents in a new collection, switches the alias to it, and deletes previous collections, so that search
 * keeps working with the previous documents until all new ones are indexed. Runs must not overlap, because Typesense
 * accepts an alias of a collection that another run has deleted. Only deletes collections that it created for the alias,
 * unless `deletePreviousCollection` is set.
 */
export async function indexDocuments<TCollection extends Collection>(
	collection: TCollection,
	/** Like from an async generator that reads a database, so that the documents don't need to fit into memory. */
	documents: Iterable<DocumentInputOf<TCollection>> | AsyncIterable<DocumentInputOf<TCollection>>,
	options: IndexDocumentsOptions,
): Promise<void> {
	const {
		allowEmpty = false,
		client,
		deletePreviousCollection = false,
		importOptions,
		name: alias = collection.name,
		now = Date.now(),
	} = options;

	const next = `${alias}_${String(now)}`;
	const existing = (await client.collections.list()).map(({ name }) => name);

	if (existing.includes(alias)) {
		throw new Error(
			`The collection "${alias}" hides the alias with the same name, so it must be deleted first.`,
		);
	}

	const adopted = deletePreviousCollection ? await client.aliases.retrieve(alias) : null;

	/** Otherwise it would be left behind, and later runs would not know about it. */
	if (adopted != null && !existing.includes(adopted)) {
		throw new Error(
			`Cannot delete the previous collection "${adopted}" of "${alias}", because it does not exist, or the API key has no access to it.`,
		);
	}

	await client.collections.create(
		{ ...collection, metadata: { ...collection.metadata, [aliasMetadataKey]: alias } },
		{ name: next },
	);

	try {
		const { count } = await client
			.collection(collection, { name: next })
			.import(documents, importOptions);

		if (count === 0 && !allowEmpty) {
			throw new Error(
				`There are no documents to index for "${alias}". Pass \`allowEmpty\` to replace the previous ones anyway.`,
			);
		}
	} catch (error) {
		/** When this fails as well, the next run deletes the collection. */
		await client.collections.delete(next).catch(() => undefined);

		throw error;
	}

	/** When this fails, the alias may still have been switched, so the new collection must not be deleted. */
	await client.aliases.upsert(alias, next);

	const previous = (await client.collections.list()).filter(({ name, metadata }) => {
		const timestamp = getTimestamp(name, alias);

		return (
			name === adopted ||
			(metadata[aliasMetadataKey] === alias && timestamp != null && timestamp < now)
		);
	});

	await Promise.all(previous.map(({ name }) => client.collections.delete(name)));
}

function getTimestamp(collection: string, alias: string): number | null {
	const prefix = `${alias}_`;
	const suffix = collection.slice(prefix.length);

	return collection.startsWith(prefix) && /^\d+$/.test(suffix) ? Number(suffix) : null;
}
