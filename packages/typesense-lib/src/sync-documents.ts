import * as v from "valibot";

import type { Collection, CollectionNameOptions, DocumentInputOf } from "./collection.ts";
import { type Condition, createFilter, type FilterBuilder } from "./filter.ts";
import type { CollectionDocuments, ImportOptions } from "./index-client.ts";

export interface SyncDocumentsOptions<
	TCollection extends Collection,
> extends CollectionNameOptions {
	client: {
		collection: <TSyncedCollection extends Collection>(
			collection: TSyncedCollection,
			options?: CollectionNameOptions,
		) => Pick<CollectionDocuments<TSyncedCollection>, "deleteByIds" | "export" | "import">;
	};
	/**
	 * Matches the documents that the run replaces, like those of one source: `(f) => f.eq("source", "website")`. All
	 * documents of the run must match it, because later runs don't delete others.
	 */
	filterBy: (f: FilterBuilder<TCollection["fields"]>) => Condition;
	/**
	 * Allows deleting all documents that match the filter, when there are none to import, which is an error otherwise, like
	 * of a source that is not available.
	 */
	allowEmpty?: boolean | undefined;
	/**
	 * Of the import. With `onInvalidDocument`, a document that doesn't match the schema is left out, and its previous
	 * version is kept.
	 */
	importOptions?: Pick<ImportOptions, "batchSize" | "onInvalidDocument" | "timeout"> | undefined;
}

export interface SyncDocumentsResult {
	/** Documents that were created or replaced, also without changes. */
	importedCount: number;
	deletedCount: number;
}

/**
 * Replaces the documents of a collection that match a filter, in place, like those of one of several sources. Imports the
 * documents, and then deletes those that match the filter, but are not among them, so searches never miss a document that
 * is in both. Deletes nothing when the import fails.
 *
 * Runs with the same filter must not overlap, because one would delete the new documents of the other. To replace all
 * documents of a collection, use `indexDocuments()`.
 */
export async function syncDocuments<TCollection extends Collection>(
	collection: TCollection,
	/** Like from an async generator that reads a database. Only their IDs are kept in memory. */
	documents: Iterable<DocumentInputOf<TCollection>> | AsyncIterable<DocumentInputOf<TCollection>>,
	options: SyncDocumentsOptions<TCollection>,
): Promise<SyncDocumentsResult> {
	const { allowEmpty = false, client, importOptions, name = collection.name } = options;

	const filter = createFilter(collection, options.filterBy);

	/** Would delete the documents of all others who write to the collection. */
	if (filter == null) {
		throw new Error("Cannot sync documents without a filter.");
	}

	const ids = new Set<string>();

	async function* collectIds() {
		for await (const document of documents) {
			ids.add(document.id);
			yield document;
		}
	}

	const { count: importedCount } = await client
		.collection(collection, { name })
		.import(collectIds(), { ...importOptions, action: "upsert" });

	if (importedCount === 0 && !allowEmpty) {
		throw new Error(
			`There are no documents to import into "${name}". Pass \`allowEmpty\` to delete the previous ones anyway.`,
		);
	}

	/** Without the document schema, which may transform the ID, or not match documents of a previous version. */
	const definition: Collection = { ...collection, documentSchema: v.object({ id: v.string() }) };
	const stored = client.collection(definition, { name });
	const outdatedIds: Array<string> = [];

	for await (const { id } of stored.export({ filterBy: () => filter, includeFields: ["id"] })) {
		if (!ids.has(id)) {
			outdatedIds.push(id);
		}
	}

	return { importedCount, deletedCount: await stored.deleteByIds(outdatedIds) };
}
