import type { Collection, DocumentInputOf } from "./collection.ts";
import type { TypesenseIndexClient } from "./index-client.ts";

export interface IndexDocumentsOptions {
	client: {
		collections: Pick<TypesenseIndexClient["collections"], "create" | "delete" | "list">;
		aliases: Pick<TypesenseIndexClient["aliases"], "upsert">;
		documents: Pick<TypesenseIndexClient["documents"], "import">;
	};
	/** Timestamp in milliseconds, which the name of the new collection ends with. The default is the current time. */
	now?: number | undefined;
}

/**
 * Indexes the documents in a new collection, switches the alias to it, and deletes previous collections, so that search
 * keeps working with the previous documents until all new ones are indexed. Runs must not overlap, because Typesense
 * accepts an alias of a collection that another run has deleted.
 */
export async function indexDocuments<TCollection extends Collection>(
	collection: TCollection,
	alias: string,
	/** Like from an async generator that reads a database, so that the documents don't need to fit into memory. */
	documents: Iterable<DocumentInputOf<TCollection>> | AsyncIterable<DocumentInputOf<TCollection>>,
	options: IndexDocumentsOptions,
): Promise<void> {
	const { client, now = Date.now() } = options;

	const next = `${alias}_${String(now)}`;
	const existing = (await client.collections.list()).map(({ name }) => name);

	if (existing.includes(alias)) {
		throw new Error(
			`The collection "${alias}" hides the alias with the same name, so it must be deleted first.`,
		);
	}

	await client.collections.create(next, collection);

	try {
		await client.documents.import(collection, next, documents);
	} catch (error) {
		/** When this fails as well, the next run deletes the collection. */
		await client.collections.delete(next).catch(() => undefined);

		throw error;
	}

	/** When this fails, the alias may still have been switched, so the new collection must not be deleted. */
	await client.aliases.upsert(alias, next);

	const names = (await client.collections.list()).map(({ name }) => name);
	const previous = names.filter((name) => {
		const timestamp = getTimestamp(name, alias);

		return timestamp != null && timestamp < now;
	});

	await Promise.all(previous.map((name) => client.collections.delete(name)));
}

function getTimestamp(collection: string, alias: string): number | null {
	const prefix = `${alias}_`;
	const suffix = collection.slice(prefix.length);

	return collection.startsWith(prefix) && /^\d+$/.test(suffix) ? Number(suffix) : null;
}
