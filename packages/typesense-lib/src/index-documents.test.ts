import { describe, expect, test } from "bun:test";

import * as v from "valibot";

import { type CollectionMetadata, defineCollection } from "./collection.ts";
import { type IndexDocumentsOptions, indexDocuments } from "./index-documents.ts";

interface FakeServer {
	collections: Map<string, ReadonlyArray<{ id: string }>>;
	aliases: Map<string, string>;
	metadata: Map<string, CollectionMetadata>;
}

type FakeClient = IndexDocumentsOptions["client"];

interface FakeOverrides {
	import?: () => Promise<{ count: number }>;
	delete?: () => Promise<void>;
	upsertAlias?: (alias: string, collection: string) => Promise<void>;
}

function createFakeClient(server: FakeServer, overrides: FakeOverrides = {}): FakeClient {
	return {
		collections: {
			create: ({ metadata = {}, ...definition }, { name = definition.name } = {}) => {
				server.collections.set(name, []);
				server.metadata.set(name, metadata);
				return Promise.resolve();
			},
			delete:
				overrides.delete ??
				((name) => {
					server.collections.delete(name);
					return Promise.resolve();
				}),
			list: () =>
				Promise.resolve(
					Array.from(server.collections.keys(), (name) => {
						return {
							name,
							numDocuments: 0,
							createdAt: new Date(0),
							metadata: server.metadata.get(name) ?? {},
						};
					}),
				),
		},
		aliases: {
			retrieve: (alias) => Promise.resolve(server.aliases.get(alias) ?? null),
			upsert:
				overrides.upsertAlias ??
				((alias, collection) => {
					server.aliases.set(alias, collection);
					return Promise.resolve();
				}),
		},
		collection: (collection, { name = collection.name } = {}) => {
			return {
				import:
					overrides.import ??
					(async (documents) => {
						const imported = await Array.fromAsync(documents);
						server.collections.set(name, imported);
						return { count: imported.length };
					}),
			};
		},
	};
}

function createFakeServer(
	collections: ReadonlyArray<string> = [],
	aliases: Array<[string, string]> = [],
): FakeServer {
	return {
		collections: new Map(collections.map((name) => [name, []])),
		aliases: new Map(aliases),
		metadata: new Map(),
	};
}

const collection = defineCollection({
	name: "app",
	documentSchema: v.object({ id: v.string(), title: v.string(), body: v.string() }),
	fields: { title: {}, body: {} },
});

const documents = [{ id: "1", title: "Vienna", body: "A city." }];

describe("indexDocuments", () => {
	test("switches the alias to a new collection", async () => {
		const server = createFakeServer();

		await indexDocuments(collection, documents, {
			client: createFakeClient(server),
			now: 2,
		});

		expect(server.aliases.get("app")).toBe("app_2");
		expect(server.collections.get("app_2")).toStrictEqual(documents);
	});

	test("only deletes previous collections of the alias", async () => {
		/** `app_0` has the name of a previous collection, but was not created by `indexDocuments()`. */
		const others = ["app-development_1", "app_3", "app_1_backup", "other_1", "app_0"];
		const server = createFakeServer(others);
		const client = createFakeClient(server);

		await indexDocuments(collection, documents, { client, now: 1 });
		await indexDocuments(collection, documents, { client, now: 2 });

		expect(Array.from(server.collections.keys())).toStrictEqual([...others, "app_2"]);
	});

	test("only deletes the collection of an alias that something else created when asked to", async () => {
		const server = createFakeServer(["app__0", "other"], [["app", "app__0"]]);
		const client = createFakeClient(server);

		await indexDocuments(collection, documents, { client, now: 1, deletePreviousCollection: true });

		expect(Array.from(server.collections.keys())).toStrictEqual(["other", "app_1"]);

		/** Later runs, and an alias that does not exist yet, can keep the option. */
		await indexDocuments(collection, documents, { client, now: 2, deletePreviousCollection: true });
		await indexDocuments(collection, documents, {
			client,
			name: "new",
			now: 2,
			deletePreviousCollection: true,
		});

		expect(Array.from(server.collections.keys())).toStrictEqual(["other", "app_2", "new_2"]);
	});

	test("changes nothing when it could not delete the previous collection", async () => {
		/** Like with an API key for other collections, which `list()` leaves out. */
		const server = createFakeServer([], [["app", "app__0"]]);

		const reason: unknown = await indexDocuments(collection, documents, {
			client: createFakeClient(server),
			now: 1,
			deletePreviousCollection: true,
		}).catch((error: unknown) => error);

		expect((reason as Error).message).toContain("app__0");
		expect(server.aliases.get("app")).toBe("app__0");
		expect(server.collections.size).toBe(0);
	});

	test("uses the name of the options for the alias", async () => {
		const server = createFakeServer();

		await indexDocuments(collection, documents, {
			client: createFakeClient(server),
			name: "app-development",
			now: 1,
		});

		expect(server.aliases.get("app-development")).toBe("app-development_1");
	});

	test("keeps the metadata of the collection", async () => {
		const server = createFakeServer();

		await indexDocuments({ ...collection, metadata: { description: "Places" } }, documents, {
			client: createFakeClient(server),
			now: 1,
		});

		expect(server.metadata.get("app_1")).toMatchObject({ description: "Places" });
	});

	test("only replaces the documents with none when allowed", async () => {
		const server = createFakeServer();
		const client = createFakeClient(server);
		await indexDocuments(collection, documents, { client, now: 1 });

		const reason: unknown = await indexDocuments(collection, [], { client, now: 2 }).catch(
			(error: unknown) => error,
		);

		expect((reason as Error).message).toContain("no documents");
		expect(server.aliases.get("app")).toBe("app_1");
		expect(Array.from(server.collections.keys())).toStrictEqual(["app_1"]);

		await indexDocuments(collection, [], { client, now: 3, allowEmpty: true });

		expect(server.aliases.get("app")).toBe("app_3");
		expect(Array.from(server.collections.keys())).toStrictEqual(["app_3"]);
	});

	test("keeps the previous collection when the import fails", async () => {
		const server = createFakeServer(["app_1"], [["app", "app_1"]]);
		const error = new Error("Import failed");
		const client = createFakeClient(server, { import: () => Promise.reject(error) });

		const reason: unknown = await indexDocuments(collection, documents, {
			client,
			now: 2,
		}).catch((error: unknown) => error);

		expect(reason).toBe(error);
		expect(server.aliases.get("app")).toBe("app_1");
		expect(Array.from(server.collections.keys())).toStrictEqual(["app_1"]);
	});

	test("reports the import error when deleting the new collection fails as well", async () => {
		const error = new Error("Import failed");
		const client = createFakeClient(createFakeServer(), {
			import: () => Promise.reject(error),
			delete: () => Promise.reject(new Error("Delete failed")),
		});

		const reason: unknown = await indexDocuments(collection, documents, {
			client,
			now: 2,
		}).catch((error: unknown) => error);

		expect(reason).toBe(error);
	});

	test("keeps both collections when it is unknown whether the alias was switched", async () => {
		const server = createFakeServer(["app_1"], [["app", "app_1"]]);
		const error = new Error("Request timed out");
		const client = createFakeClient(server, {
			upsertAlias: (alias, collection) => {
				server.aliases.set(alias, collection);
				return Promise.reject(error);
			},
		});

		const reason: unknown = await indexDocuments(collection, documents, {
			client,
			now: 2,
		}).catch((error: unknown) => error);

		expect(reason).toBe(error);
		expect(Array.from(server.collections.keys())).toStrictEqual(["app_1", "app_2"]);
	});

	test("rejects a collection that hides the alias", async () => {
		const server = createFakeServer(["app"]);

		const reason: unknown = await indexDocuments(collection, documents, {
			client: createFakeClient(server),
			now: 2,
		}).catch((error: unknown) => error);

		expect(reason).toBeInstanceOf(Error);
		expect(Array.from(server.collections.keys())).toStrictEqual(["app"]);
	});
});
