import { describe, expect, test } from "bun:test";

import * as v from "valibot";

import { defineCollection } from "./collection.ts";
import { CollectionNotFoundError, TypesenseConflictError, TypesenseImportError } from "./errors.ts";
import { HttpError, ParseError, TimeoutError, ValidationError } from "./request/errors.ts";
import { createFakeFetch, json } from "./fake-fetch.ts";
import { createTypesenseIndexClient } from "./index-client.ts";

const collection = defineCollection({
	name: "places_1",
	documentSchema: v.object({
		id: v.string(),
		title: v.string(),
		year: v.optional(v.pipe(v.number(), v.integer())),
	}),
	fields: { title: {}, year: { type: "int32" } },
});

function text(lines: Array<unknown>): Response {
	return new Response(lines.map((line) => JSON.stringify(line)).join("\n"));
}

function success(id: string): { success: true; id: string } {
	return { success: true, id };
}

/** An async iterable, like documents that are read from a database. */
function generate(count: number): AsyncIterable<{ id: string; title: string }> {
	const documents = Array.from({ length: count }, (_, index) => {
		return { id: String(index + 1), title: `Document ${String(index + 1)}` };
	});

	return {
		[Symbol.asyncIterator]() {
			const iterator = documents[Symbol.iterator]();

			return { next: () => Promise.resolve(iterator.next()) };
		},
	};
}

describe("collections", () => {
	test("creates a collection from its definition", async () => {
		const { fetch, calls } = createFakeFetch([json({})]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		await client.collections.create(collection);

		expect(calls[0]!.url.pathname).toBe("/collections");
		expect(JSON.parse(calls[0]!.body!)).toStrictEqual({
			name: "places_1",
			fields: [
				{ name: "title", type: "string" },
				{ name: "year", type: "int32", optional: true },
			],
		});
	});

	test("throws a `TypesenseConflictError` when the collection exists", async () => {
		const { fetch } = createFakeFetch([
			json({ message: "A collection with name `places_1` already exists." }, 409),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const reason: unknown = await client.collections
			.create(collection)
			.catch((error: unknown) => error);

		expect(reason).toBeInstanceOf(TypesenseConflictError);
	});

	test("returns `null` for a collection or alias that does not exist", async () => {
		const notFound = { message: "Not Found" };
		const { fetch } = createFakeFetch([json(notFound, 404), json(notFound, 404)]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const collectionInfo = await client.collections.retrieve("missing");
		const alias = await client.aliases.retrieve("missing");

		expect(collectionInfo).toBeNull();
		expect(alias).toBeNull();
	});

	test("throws a `CollectionNotFoundError` when deleting a missing collection", async () => {
		const { fetch } = createFakeFetch([
			json({ message: "No collection with name `missing` found." }, 404),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		await expect(client.collections.delete("missing")).rejects.toBeInstanceOf(
			CollectionNotFoundError,
		);
	});

	test("only creates a collection that does not exist with `ifNotExists`", async () => {
		const existing = json({ name: "places_1", num_documents: 3, created_at: 0 });
		const notFound = json({ message: "Not Found" }, 404);
		const conflict = json({ message: "A collection with name `places_1` already exists." }, 409);
		const { fetch, calls } = createFakeFetch([existing, notFound, conflict]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		await client.collections.create(collection, { ifNotExists: true });
		await client.collections.create(collection, { ifNotExists: true });

		expect(calls.map(({ method }) => method.toUpperCase())).toStrictEqual(["GET", "GET", "POST"]);
	});

	test("resets a collection, whether it exists or not, but not that of an alias", async () => {
		const info = { name: "places_1", num_documents: 3, created_at: 0 };
		const { fetch, calls } = createFakeFetch([
			json(info),
			json({}),
			json({}),
			json({ message: "Not Found" }, 404),
			json({}),
			json(info),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		await client.collections.reset(collection);
		await client.collections.reset(collection);
		const reason: unknown = await client.collections
			.reset(collection, { name: "places" })
			.catch((error: unknown) => error);

		expect((reason as Error).message).toContain("alias");
		expect(calls.map(({ method }) => method.toUpperCase())).toStrictEqual([
			"GET",
			"DELETE",
			"POST",
			"GET",
			"POST",
			"GET",
		]);
	});

	test("lists collections with the number of documents", async () => {
		const { fetch } = createFakeFetch([
			json([{ name: "places_1", num_documents: 3, created_at: 1_700_000_000 }]),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const collections = await client.collections.list();

		expect(collections).toStrictEqual([
			{ name: "places_1", numDocuments: 3, createdAt: new Date(1_700_000_000_000), metadata: {} },
		]);
	});
});

describe("documents", () => {
	test("imports documents in batches", async () => {
		const { fetch, calls } = createFakeFetch([
			text([success("1"), success("2")]),
			text([success("3"), success("4")]),
			text([success("5")]),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const result = await client.collection(collection).import(generate(5), {
			batchSize: 2,
		});

		expect(result).toStrictEqual({ count: 5 });
		expect(calls.map(({ body }) => body?.split("\n"))).toStrictEqual([
			[
				JSON.stringify({ id: "1", title: "Document 1" }),
				JSON.stringify({ id: "2", title: "Document 2" }),
			],
			[
				JSON.stringify({ id: "3", title: "Document 3" }),
				JSON.stringify({ id: "4", title: "Document 4" }),
			],
			[JSON.stringify({ id: "5", title: "Document 5" })],
		]);
		expect(Object.fromEntries(calls[0]!.url.searchParams)).toStrictEqual({
			action: "create",
			return_id: "true",
		});
	});

	test("stops after the first batch with failures, and reports them", async () => {
		const failure = {
			success: false,
			id: "2",
			error: "A document with id 2 already exists.",
			code: 409,
		};
		const { fetch, calls } = createFakeFetch([text([success("1"), failure]), text([success("3")])]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const reason: unknown = await client
			.collection(collection)
			.import(generate(3), { batchSize: 2, action: "upsert" })
			.catch((error: unknown) => error);

		expect(reason).toBeInstanceOf(TypesenseImportError);
		expect((reason as TypesenseImportError).failures).toStrictEqual([
			{ id: "2", error: failure.error },
		]);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.url.searchParams.get("action")).toBe("upsert");
	});

	test("sends no document of a batch with one that doesn't match the schema", async () => {
		const { fetch, calls } = createFakeFetch([]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });
		const documents = [
			{ id: "1", title: "Vienna" },
			{ id: "2", title: "Graz", year: 1900.5 },
			/** `null` in JSON. */
			{ id: "3", title: "Linz", year: Number.NaN },
		];

		const reason: unknown = await client
			.collection(collection)
			.import(documents)
			.catch((error: unknown) => error);

		expect(reason).toBeInstanceOf(TypesenseImportError);
		expect((reason as TypesenseImportError).failures).toMatchObject([
			{ id: "2", error: expect.stringContaining("year: ") },
			{ id: "3", error: expect.stringContaining("year: ") },
		]);

		const upsertReason: unknown = await client
			.collection(collection)
			.upsert(documents[1]!)
			.catch((error: unknown) => error);

		expect(upsertReason).toBeInstanceOf(TypesenseImportError);
		expect(calls).toHaveLength(0);
	});

	test("sends the input of the schema, not its output", async () => {
		const dated = defineCollection({
			name: "dates_1",
			documentSchema: v.object({
				id: v.string(),
				date: v.pipe(
					v.string(),
					v.isoDate(),
					v.transform((value) => new Date(value)),
				),
			}),
			fields: { date: {} },
		});
		const document = { id: "1", date: "2026-01-01" };
		const { fetch, calls } = createFakeFetch([text([success("1")]), json({})]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		await client.collection(dated).import([document]);
		await client.collection(dated).upsert(document);

		expect(calls.map(({ body }) => body)).toStrictEqual([
			JSON.stringify(document),
			JSON.stringify(document),
		]);
		expect(calls[1]!.headers.get("content-type")).toBe("application/json");
	});

	test("throws a `CollectionNotFoundError` when importing into a missing collection", async () => {
		const { fetch } = createFakeFetch([json({ message: "Collection not found" }, 404)]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const reason: unknown = await client
			.collection(collection, { name: "missing" })
			.import(generate(1))
			.catch((error: unknown) => error);

		expect(reason).toBeInstanceOf(CollectionNotFoundError);
	});

	test("deletes documents by filter", async () => {
		const { fetch, calls } = createFakeFetch([json({ num_deleted: 2 })]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const count = await client
			.collection(collection)
			.deleteByFilter((f) => f.range("year", { lte: 1900 }));

		expect(count).toBe(2);
		expect(calls[0]!.method).toBe("DELETE");
		expect(calls[0]!.url.searchParams.get("filter_by")).toBe("year:<=1900");
	});

	test("refuses to delete documents without a filter", async () => {
		const { fetch, calls } = createFakeFetch([]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const reason: unknown = await client
			.collection(collection)
			.deleteByFilter((f) => f.and())
			.catch((error: unknown) => error);

		expect((reason as Error).message).toContain("without a filter");
		expect(calls).toHaveLength(0);
	});

	test("exports the documents that match the filter", async () => {
		const { fetch, calls } = createFakeFetch([text([{ id: "1", title: "Vienna" }]), text([])]);
		const documents = createTypesenseIndexClient({
			url: "http://typesense",
			apiKey: "key",
			fetch,
		}).collection(collection);

		await Array.fromAsync(documents.export({ filterBy: (f) => f.eq("title", "Vienna") }));
		await Array.fromAsync(documents.export({ filterBy: () => null }));

		expect(calls[0]!.url.searchParams.get("filter_by")).toBe("title:=`Vienna`");
		expect(calls[1]!.url.searchParams.has("filter_by")).toBe(false);
	});

	test("leaves out and reports invalid documents with `onInvalidDocument`", async () => {
		const { fetch } = createFakeFetch([text([{ id: "1" }, { id: "2", title: "Graz" }])]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });
		const ids: Array<string | undefined> = [];

		const documents = await Array.fromAsync(
			client.collection(collection).export({
				onInvalidDocument: ({ id, error }) => {
					expect(error).toBeInstanceOf(ValidationError);
					ids.push(id);
				},
			}),
		);

		expect(documents).toStrictEqual([{ id: "2", title: "Graz" }]);
		expect(ids).toStrictEqual(["1"]);
	});

	test("exports validated documents", async () => {
		const { fetch } = createFakeFetch([text([{ id: "1", title: "Vienna", extra: true }])]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const documents = await Array.fromAsync(client.collection(collection).export());

		expect(documents).toStrictEqual([{ id: "1", title: "Vienna" }]);
	});

	test("throws the errors of requests for responses that are not valid", async () => {
		const { fetch } = createFakeFetch([
			text([{ id: "1" }]),
			new Response('{"id": "1", "ti'),
			new Response("<html>"),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });
		const exportDocuments = () =>
			Array.fromAsync(client.collection(collection).export()).catch((error: unknown) => error);

		expect(await exportDocuments()).toBeInstanceOf(ValidationError);
		expect(await exportDocuments()).toBeInstanceOf(ParseError);

		const reason: unknown = await client
			.collection(collection)
			.import(generate(1))
			.catch((error: unknown) => error);
		expect(reason).toBeInstanceOf(ParseError);
	});

	test("reads exported documents as they are iterated, and stops with the iteration", async () => {
		const encoder = new TextEncoder();
		const line = encoder.encode(`${JSON.stringify({ id: "1", title: "Zürich" })}\n`);
		const middle = line.indexOf(0xc3) + 1;
		let pulls = 0;
		let isCancelled = false;
		const body = new ReadableStream<Uint8Array>(
			{
				/** Endless, and each part ends in the middle of a character. */
				pull(controller) {
					controller.enqueue(pulls % 2 === 0 ? line.slice(0, middle) : line.slice(middle));
					pulls++;
				},
				cancel() {
					isCancelled = true;
				},
			},
			{ highWaterMark: 0 },
		);
		const { fetch } = createFakeFetch([new Response(body)]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const titles: Array<string> = [];
		for await (const { title } of client.collection(collection).export()) {
			titles.push(title);
			if (titles.length === 3) {
				break;
			}
		}

		expect(titles).toStrictEqual(["Zürich", "Zürich", "Zürich"]);
		expect(isCancelled).toBe(true);
	});

	test("times out an export that stalls, but not while a document is handled", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const line = JSON.stringify({ id: "1", title: "Vienna" });
				controller.enqueue(new TextEncoder().encode(`${line}\n`));
			},
		});
		const client = createTypesenseIndexClient({
			url: "http://typesense",
			apiKey: "key",
			fetch: (_input, init) => {
				/** Like `fetch`, whose body fails when the signal aborts. */
				const reader = body.getReader();
				const abortable = new ReadableStream<Uint8Array>({
					start(controller) {
						init!.signal!.addEventListener("abort", () => {
							controller.error(init!.signal!.reason);
						});
					},
					async pull(controller) {
						const { value } = await reader.read();
						controller.enqueue(value!);
					},
				});

				return Promise.resolve(new Response(abortable));
			},
		});

		const documents = client.collection(collection).export({ timeout: 30 })[Symbol.asyncIterator]();
		const first = await documents.next();
		await Bun.sleep(60);
		const reason: unknown = await documents.next().catch((error: unknown) => error);

		expect(first.value).toStrictEqual({ id: "1", title: "Vienna" });
		expect(reason).toBeInstanceOf(TimeoutError);
	});

	test("throws a `CollectionNotFoundError` when exporting a missing collection", async () => {
		const { fetch } = createFakeFetch([json({ message: "Collection not found" }, 404)]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const reason: unknown = await Array.fromAsync(client.collection(collection).export()).catch(
			(error: unknown) => error,
		);

		expect(reason).toBeInstanceOf(CollectionNotFoundError);
	});

	test("exports only the included fields and the id", async () => {
		const { fetch, calls } = createFakeFetch([text([{ id: "1" }, { id: "2", year: 1900 }])]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		/** Validated without the required `title`, which the documents leave out. */
		const documents = await Array.fromAsync(
			client.collection(collection).export({
				includeFields: ["year"],
			}),
		);

		expect(calls[0]!.url.searchParams.get("include_fields")).toBe("id,year");
		expect(documents).toStrictEqual([{ id: "1" }, { id: "2", year: 1900 }]);
	});

	test("exports only ids", async () => {
		const { fetch, calls } = createFakeFetch([text([{ id: "1" }])]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const documents = await Array.fromAsync(
			client.collection(collection).export({
				includeFields: ["id"],
			}),
		);

		expect(calls[0]!.url.searchParams.get("include_fields")).toBe("id");
		expect(documents).toStrictEqual([{ id: "1" }]);
	});
});

describe("collections.verify", () => {
	const definition = defineCollection({
		name: "places",
		documentSchema: v.object({
			id: v.string(),
			title: v.string(),
			tags: v.array(v.string()),
			year: v.optional(v.pipe(v.number(), v.integer())),
		}),
		fields: { title: { sort: true, stem: true }, tags: { facet: true }, year: {} },
	});

	test("returns no differences for options that the definition does not depend on", async () => {
		const { fetch, calls } = createFakeFetch([
			json({
				fields: [
					{ name: "title", type: "string", sort: true, stem: true, facet: true, locale: "de" },
					{ name: "tags", type: "string[]", facet: true },
					{ name: "year", type: "int64", sort: true },
					{ name: "other", type: "string" },
				],
			}),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		expect(await client.collections.verify(definition, { name: "places-2" })).toStrictEqual([]);
		expect(calls[0]!.url.pathname).toBe("/collections/places-2");
	});

	test("returns fields that are missing, and options that differ", async () => {
		const { fetch } = createFakeFetch([
			json({
				fields: [
					{ name: "title", type: "string", optional: true },
					{ name: "year", type: "int32", sort: false, optional: true },
				],
			}),
		]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		expect(await client.collections.verify(definition)).toStrictEqual([
			{ field: "title", option: "optional", expected: false, actual: true },
			{ field: "title", option: "sort", expected: true, actual: false },
			{ field: "title", option: "stem", expected: true, actual: false },
			{ field: "tags", option: "type", expected: "string[]", actual: null },
			{ field: "year", option: "type", expected: "int64", actual: "int32" },
			{ field: "year", option: "sort", expected: true, actual: false },
		]);
	});

	test("throws a `CollectionNotFoundError` for a missing collection", async () => {
		const { fetch } = createFakeFetch([json({ message: "Collection not found" }, 404)]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		const reason: unknown = await client.collections
			.verify(definition)
			.catch((error: unknown) => error);

		expect(reason).toBeInstanceOf(CollectionNotFoundError);
	});
});

describe("retries", () => {
	const unavailable = () => new Response(null, { status: 503, headers: { "retry-after": "0" } });
	const document = { id: "1", title: "Vienna" };

	test("repeats reads, and writes with the same result", async () => {
		const { fetch, calls } = createFakeFetch(
			[
				...[json({}), text([success("1")]), json({}), json({ num_deleted: 1 }), json({}), json([])],
				text([document]),
			].flatMap((response) => [unavailable(), response]),
		);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });
		const documents = client.collection(collection);

		await documents.upsert(document);
		expect(await documents.import([document], { action: "upsert" })).toStrictEqual({ count: 1 });
		expect(await documents.delete("1")).toBe(true);
		expect(await documents.deleteByFilter((f) => f.eq("id", "1"))).toBe(1);
		await client.aliases.upsert("places", "places_1");
		await client.collections.list();
		expect(await Array.fromAsync(documents.export())).toStrictEqual([document]);
		expect(calls).toHaveLength(14);
	});

	test("sends writes once that would fail or do something else the second time", async () => {
		const { fetch, calls } = createFakeFetch(Array.from({ length: 6 }, unavailable));
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });
		const documents = client.collection(collection);

		await expect(documents.import([document])).rejects.toBeInstanceOf(HttpError);
		await expect(client.collections.create(collection)).rejects.toBeInstanceOf(HttpError);
		await expect(client.collections.delete("places")).rejects.toBeInstanceOf(HttpError);
		expect(calls).toHaveLength(3);
	});

	test("can be limited, and hanging attempts repeated", async () => {
		const { fetch, calls } = createFakeFetch([unavailable()]);
		const client = createTypesenseIndexClient({
			url: "http://typesense",
			apiKey: "key",
			fetch,
			retries: 0,
		});
		await expect(client.collection(collection).upsert(document)).rejects.toBeInstanceOf(HttpError);
		expect(calls).toHaveLength(1);

		let attempts = 0;
		const hanging = createTypesenseIndexClient({
			url: "http://typesense",
			apiKey: "key",
			attemptTimeout: 20,
			retries: 1,
			fetch: (_input, init) => {
				attempts++;
				return attempts > 1
					? Promise.resolve(json({}))
					: new Promise((_resolve, reject) => {
							init!.signal!.addEventListener("abort", () => {
								reject(init!.signal!.reason as Error);
							});
						});
			},
		});
		await hanging.collection(collection).upsert(document);
		expect(attempts).toBe(2);
	});
});

describe("import with `onInvalidDocument`", () => {
	const documents = [
		{ id: "1" },
		{ id: "2", title: "Graz" },
		{ id: "3" },
		{ id: "4" },
		{ id: "5", title: "Linz" },
	];

	test("leaves out invalid documents, and reports them", async () => {
		const { fetch, calls } = createFakeFetch([text([success("2")]), text([success("5")])]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });
		const ids: Array<string | undefined> = [];

		const result = await client
			.collection(collection)
			.import(documents as Array<{ id: string; title: string }>, {
				batchSize: 2,
				onInvalidDocument: ({ collection: name, id, error }) => {
					expect(name).toBe("places_1");
					expect(error).toBeInstanceOf(ValidationError);
					ids.push(id);
				},
			});

		expect(result).toStrictEqual({ count: 2 });
		expect(ids).toStrictEqual(["1", "3", "4"]);
		/** None for the second batch, which has no valid documents. */
		expect(calls.map(({ body }) => body)).toStrictEqual([
			JSON.stringify(documents[1]),
			JSON.stringify(documents[4]),
		]);
	});
});

describe("deleting documents by ID", () => {
	const create = (responses: Array<Response>) => {
		const { fetch, calls } = createFakeFetch(responses);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		return { calls, documents: client.collection(collection) };
	};

	test("returns whether the document existed, but throws for a missing collection", async () => {
		const { documents } = create([
			json({ id: "1" }),
			json({ message: "Could not find a document with id: 1" }, 404),
			json({ message: "Collection not found" }, 404),
			json({ message: "Not Found" }, 404),
		]);

		expect(await documents.delete("1")).toBe(true);
		expect(await documents.delete("1")).toBe(false);
		await expect(documents.delete("1")).rejects.toBeInstanceOf(CollectionNotFoundError);
		await expect(documents.delete("1")).rejects.toBeInstanceOf(HttpError);
	});

	test("never sends an ID as a relative path, which would be the collection", async () => {
		const { calls, documents } = create([json({ num_deleted: 0 }), json({ num_deleted: 1 })]);

		expect(await documents.delete("..")).toBe(false);
		expect(await documents.delete(".")).toBe(true);
		expect(await documents.delete("")).toBe(false);
		expect(calls.map(({ url }) => [url.pathname, url.searchParams.get("filter_by")])).toStrictEqual(
			[
				["/collections/places_1/documents", "id:=`..`"],
				["/collections/places_1/documents", "id:=`.`"],
			],
		);
	});

	test("deletes many IDs in requests with short URLs", async () => {
		const ids = Array.from(
			{ length: 2000 },
			(_, index) => `https://example.com/ü/${String(index)}`,
		);
		const { calls, documents } = create(
			Array.from({ length: 100 }, () => json({ num_deleted: 1 })),
		);

		expect(await documents.deleteByIds([...ids, ...ids])).toBe(calls.length);
		expect(calls.length).toBeGreaterThan(1);
		expect(Math.max(...calls.map(({ url }) => url.href.length))).toBeLessThan(4200);
		expect(
			calls.flatMap(({ url }) =>
				Array.from(url.searchParams.get("filter_by")!.matchAll(/`([^`]+)`/g), ([, id]) => id),
			),
		).toStrictEqual(ids);
	});

	test("deletes IDs on their own that a filter would match with others", async () => {
		const notFound = json({ message: "Could not find a document with id: *" }, 404);
		const { calls, documents } = create([json({ num_deleted: 1 }), notFound, json({}), json({})]);

		expect(await documents.deleteByIds(["*", "a", " a", "a`b", ""])).toBe(3);
		expect(calls.map(({ url }) => url.pathname + url.search)).toStrictEqual([
			"/collections/places_1/documents?filter_by=id%3A%3D%5B%60a%60%5D",
			"/collections/places_1/documents/*",
			"/collections/places_1/documents/%20a",
			"/collections/places_1/documents/a%60b",
		]);
	});

	test("sends nothing without IDs", async () => {
		const { calls, documents } = create([]);

		expect(await documents.deleteByIds([])).toBe(0);
		expect(calls).toHaveLength(0);
	});
});

describe("including fields of a union", () => {
	const service = v.object({ id: v.string(), type: v.literal("service"), label: v.string() });
	const publication = v.object({
		id: v.string(),
		type: v.literal("publication"),
		label: v.string(),
		year: v.number(),
	});
	const stored = [
		{ id: "1", label: "A" },
		{ id: "2", label: "B", year: 1900 },
	];
	const exportWith = async (
		documentSchema: v.GenericSchema<{ id: string; label: string }>,
		documents: Array<unknown>,
		includeFields: Array<"id" | "label">,
	) => {
		const resources = defineCollection({
			name: "resources",
			documentSchema,
			fields: { label: {} },
		});
		const { fetch } = createFakeFetch([text(documents)]);
		const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });

		return Array.fromAsync(client.collection(resources).export({ includeFields }));
	};

	test("works for variants and unions, also with checks and nested ones", async () => {
		const checked = v.pipe(
			publication,
			v.check(({ year }) => year > 0),
		);

		for (const schema of [
			v.variant("type", [service, publication]),
			v.union([service, checked]),
			v.variant("type", [service, v.variant("type", [publication])]),
		]) {
			expect(await exportWith(schema, [{ id: "1" }, { id: "2" }], ["id"])).toStrictEqual([
				{ id: "1" },
				{ id: "2" },
			] as Array<never>);
			/** Also a field that only one of the objects has, which the types don't accept. */
			expect(await exportWith(schema, stored, ["label", "year" as "label"])).toHaveLength(2);
		}
	});

	test("keeps the fields that only some objects of a variant have, without its discriminator", async () => {
		expect(
			await exportWith(v.variant("type", [service, publication]), stored, [
				"label",
				"year" as "label",
			]),
		).toStrictEqual(stored);
	});
});
