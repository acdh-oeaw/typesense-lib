import type {
	Collection,
	CollectionMetadata,
	CollectionNameOptions,
	DocumentInputOf,
} from "./collection.ts";
import { CollectionNotFoundError, ignoreCollectionNotFound } from "./errors.ts";
import type {
	CollectionDocuments,
	CollectionInfo,
	ImportOptions,
	TypesenseIndexClient,
} from "./index-client.ts";
import { HttpError } from "./request/errors.ts";

/** The `name` is that of the alias, which is the name of the collection by default. */
export interface IndexDocumentsOptions extends CollectionNameOptions {
	client: {
		collections: Pick<
			TypesenseIndexClient["collections"],
			"create" | "delete" | "list" | "retrieve"
		>;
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
	 * indexing script. The API key then needs the action `aliases:get`, and access to that collection. When that
	 * collection does not exist anymore, it also needs the action `collections:get`, to tell that from missing access.
	 */
	deletePreviousCollection?: boolean | undefined;
	/**
	 * Stored with the new collection, in addition to the `metadata` of the definition, like the revision of the content
	 * that it was built from, which `collections.retrieve()` returns for the alias.
	 */
	metadata?: CollectionMetadata | undefined;
	/** Of the import, like smaller batches for large documents. */
	importOptions?: Pick<ImportOptions, "batchSize" | "timeout"> | undefined;
}

/** In the metadata of the collections that `indexDocuments()` creates, so that it never deletes others. */
const aliasMetadataKey = "typesense_lib_alias";

/**
 * Indexes the documents in a new collection, switches the alias to it, and deletes previous collections, so that search
 * keeps working with the previous documents until all new ones are indexed. Only deletes collections that it created for
 * the alias, unless `deletePreviousCollection` is set.
 *
 * When runs overlap, the one that started last wins, and an earlier one that it overtakes resolves without switching the
 * alias to its own documents. Avoid it anyway, because each run indexes all documents.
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
		metadata,
		name: alias = collection.name,
		now = Date.now(),
	} = options;

	const next: Run = { name: `${alias}_${String(now)}`, timestamp: now };
	const existing = (await client.collections.list()).map(({ name }) => name);

	if (existing.includes(alias)) {
		throw new Error(
			`The collection "${alias}" hides the alias with the same name, so it must be deleted first.`,
		);
	}

	const adopted = deletePreviousCollection ? await client.aliases.retrieve(alias) : null;

	if (adopted != null && !existing.includes(adopted)) {
		await assertAccess(client, alias, adopted);
	}

	await client.collections.create(
		{
			...collection,
			metadata: { ...collection.metadata, ...metadata, [aliasMetadataKey]: alias },
		},
		{ name: next.name },
	);

	try {
		const { count } = await client
			.collection(collection, { name: next.name })
			.import(documents, importOptions);

		if (count === 0 && !allowEmpty) {
			throw new Error(
				`There are no documents to index for "${alias}". Pass \`allowEmpty\` to replace the previous ones anyway.`,
			);
		}
	} catch (error) {
		/** A later run that finished first has deleted the collection. */
		if (error instanceof CollectionNotFoundError) {
			const collections = await client.collections.list().catch(() => []);

			if (getNextRun(getRuns(collections, alias), next) != null) {
				return;
			}
		}

		/** When this fails as well, the next run deletes the collection. */
		await client.collections.delete(next.name).catch(() => undefined);

		throw error;
	}

	/** When this fails, the alias may still have been switched, so the new collection must not be deleted. */
	if (!(await switchAlias(client, alias, next))) {
		return;
	}

	const collections = await client.collections.list();
	const previous = getRuns(collections, alias)
		.filter(({ timestamp }) => timestamp < now)
		.map(({ name }) => name);

	if (adopted != null && collections.some(({ name }) => name === adopted)) {
		previous.push(adopted);
	}

	if (previous.length === 0) {
		return;
	}

	await Promise.all(
		[...new Set(previous)].map((name) => ignoreCollectionNotFound(client.collections.delete(name))),
	);

	/**
	 * An earlier run that overlaps may have switched the alias to its collection, just before it was deleted. Also when a
	 * later run has deleted the new collection by now, because it may not know about the earlier one.
	 */
	await switchAlias(client, alias, next, { isRepair: true });
}

/**
 * Throws when the API key may have no access to the previous collection, which `list()` leaves out like one that does not
 * exist. Otherwise it would be left behind, and later runs would not know about it.
 */
async function assertAccess(
	client: IndexDocumentsOptions["client"],
	alias: string,
	previous: string,
): Promise<void> {
	try {
		/** Resolves with `null` for a collection that does not exist, only when the API key would have access to it. */
		await client.collections.retrieve(previous);
	} catch (error) {
		if (error instanceof HttpError && error.status === 401) {
			throw new Error(
				`Cannot delete the previous collection "${previous}" of "${alias}", because the API key has no access to it. If it does not exist anymore, the API key needs the action \`collections:get\` for it.`,
				{ cause: error },
			);
		}

		throw error;
	}
}

/** A collection that a run of `indexDocuments()` created. */
interface Run {
	name: string;
	timestamp: number;
}

/**
 * Switches the alias to the collection of the run, unless a later run has deleted it, and returns whether it did.
 *
 * Typesense accepts an alias of a collection that does not exist, and cannot switch it on a condition, so runs that
 * overlap could leave the alias on a deleted collection. To prevent that, each run checks that the collection still
 * exists after switching, and switches again after deleting others. Whichever of two runs is last then repairs the alias.
 * It doesn't read the alias, which the API key may not be allowed to.
 */
async function switchAlias(
	client: IndexDocumentsOptions["client"],
	alias: string,
	run: Run,
	{ isRepair = false }: { isRepair?: boolean } = {},
): Promise<boolean> {
	let target = run;
	let isSwitched = false;

	for (;;) {
		const runs = getRuns(await client.collections.list(), alias);

		if (runs.some(({ name }) => name === target.name)) {
			if (isSwitched) {
				return target === run;
			}
		} else {
			const next = getNextRun(runs, target);

			if (next == null) {
				throw new Error(
					`The collection "${target.name}" was deleted before the alias "${alias}" was switched to it.`,
				);
			}

			/** The later run has switched the alias before it deleted the collection. */
			if (!isSwitched && !isRepair) {
				return false;
			}

			target = next;
		}

		await client.aliases.upsert(alias, target.name);
		isSwitched = true;
	}
}

/** The collections that `indexDocuments()` created for the alias. */
function getRuns(collections: ReadonlyArray<CollectionInfo>, alias: string): Array<Run> {
	return collections.flatMap(({ name, metadata }) => {
		const timestamp = getTimestamp(name, alias);

		return metadata[aliasMetadataKey] === alias && timestamp != null ? [{ name, timestamp }] : [];
	});
}

/**
 * The run after another one whose collection was deleted. The first, because it has deleted the other one, so it is
 * complete, while later ones may still be importing.
 */
function getNextRun(runs: ReadonlyArray<Run>, { timestamp }: Run): Run | undefined {
	return runs
		.filter((run) => run.timestamp > timestamp)
		.toSorted((a, b) => a.timestamp - b.timestamp)[0];
}

function getTimestamp(collection: string, alias: string): number | null {
	const prefix = `${alias}_`;
	const suffix = collection.slice(prefix.length);

	return collection.startsWith(prefix) && /^\d+$/.test(suffix) ? Number(suffix) : null;
}
