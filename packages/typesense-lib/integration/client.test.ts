import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import * as v from "valibot";

import {
	CollectionNotFoundError,
	createTypesenseAdminClient,
	createTypesenseIndexClient,
	createTypesenseSearchClient,
	defineCollection,
	defineSearch,
	HttpError,
	indexDocuments,
	isTypesenseHealthy,
	type SearchParams,
} from "../src/index.ts";

const options = {
	url: process.env.TYPESENSE_URL ?? "http://localhost:8108",
	apiKey: process.env.TYPESENSE_API_KEY ?? "typesense",
};

const alias = `integration-${crypto.randomUUID()}`;

const collection = defineCollection({
	name: alias,
	documentSchema: v.object({
		id: v.string(),
		title: v.string(),
		year: v.pipe(v.number(), v.integer()),
		persons: v.array(v.object({ name: v.string() })),
	}),
	fields: {
		title: { sort: true },
		year: { facet: true },
		"persons.name": { facet: true },
	},
});

const documents = [
	{ id: "1", title: "A letter from Vienna", year: 1890, persons: [{ name: "Anna" }] },
	{ id: "2", title: "A postcard from Graz", year: 1905, persons: [{ name: "Berta" }] },
	{
		id: "3",
		title: "A letter to Graz",
		year: 1910,
		persons: [{ name: "Anna" }, { name: "Berta" }],
	},
];

const index = createTypesenseIndexClient(options);
const search = createTypesenseSearchClient(options);

async function getCollections(): Promise<Array<string>> {
	const collections = await index.collections.list();

	return collections.map(({ name }) => name).filter((name) => name.startsWith(alias));
}

beforeAll(async () => {
	for (let attempt = 0; attempt < 60 && !(await isTypesenseHealthy(options)); attempt++) {
		await Bun.sleep(500);
	}

	await indexDocuments(collection, documents, { client: index, now: 1 });
}, 40_000);

afterAll(async () => {
	await index.aliases.delete(alias);

	for (const name of await getCollections()) {
		await index.collections.delete(name);
	}
});

describe("search", () => {
	test("finds, sorts and highlights documents", async () => {
		const result = await search.collection(collection).search({
			q: "graz",
			queryBy: ["title"],
			sortBy: [{ field: "year", order: "desc" }],
			highlightFields: ["title"],
		});

		expect(result.hits.map(({ document }) => document.id)).toStrictEqual(["3", "2"]);
		expect(result.hits[0]?.highlights.title).toStrictEqual([
			{ text: "A letter to ", isMatch: false },
			{ text: "Graz", isMatch: true },
		]);
	});

	test("filters by values that need escaping", async () => {
		const result = await search.collection(collection).search({
			q: "*",
			queryBy: ["title"],
			filterBy: (f) =>
				f.and(f.in("persons.name", ["Anna", "x) || (year:>0"]), f.range("year", { gte: 1900 })),
		});

		expect(result.hits.map(({ document }) => document.id)).toStrictEqual(["3"]);
	});

	test("filters by more values than fit into a url", async () => {
		const ids = Array.from({ length: 1000 }, () => crypto.randomUUID());
		const params = {
			q: "*",
			queryBy: ["title"],
			filterBy: (f) => f.in("id", [...ids, "3"]),
		} satisfies SearchParams<typeof collection>;

		const result = await search.collection(collection).search(params);
		const grouped = await search
			.collection(collection)
			.groupedSearch({ ...params, groupBy: ["year"] });

		expect(result.hits.map(({ document }) => document.id)).toStrictEqual(["3"]);
		expect(grouped.groups.map(({ key }) => key)).toStrictEqual([[1910]]);
		await expect(
			search.collection(collection, { name: `${alias}-missing` }).search(params),
		).rejects.toBeInstanceOf(CollectionNotFoundError);
	});

	test("counts the values of an `or` facet without its own selection", async () => {
		const result = await search.collection(collection).facetedSearch({
			q: "*",
			queryBy: ["title"],
			facets: { "persons.name": { mode: "or", selected: ["Anna"] } },
		});

		expect(result.found).toBe(2);
		expect(result.facets["persons.name"]).toMatchObject([
			{ value: "Anna", count: 2 },
			{ value: "Berta", count: 2 },
		]);
	});

	test("counts more selected values than Typesense accepts searches in one request", async () => {
		const selected = Array.from({ length: 120 }, (_, index) => `Person ${String(index)}`);

		const result = await search.collection(collection).facetedSearch({
			q: "*",
			queryBy: ["title"],
			facets: { "persons.name": { mode: "or", selected: ["Anna", ...selected] } },
		});

		expect(result.found).toBe(2);
		expect(result.facets["persons.name"]).toHaveLength(122);
	});

	test("throws a `CollectionNotFoundError`", async () => {
		await expect(
			search
				.collection(collection, { name: `${alias}-missing` })
				.search({ q: "*", queryBy: ["title"] }),
		).rejects.toBeInstanceOf(CollectionNotFoundError);
	});
});

test("replaces the documents, and only deletes the previous collection", async () => {
	const other = `${alias}_0`;
	await index.collections.create(collection, { name: other });

	await indexDocuments(collection, documents.slice(0, 1), { client: index, now: 2 });

	expect(await index.aliases.retrieve(alias)).toBe(`${alias}_2`);
	expect((await getCollections()).toSorted()).toStrictEqual([other, `${alias}_2`]);

	const result = await search.collection(collection).search({ q: "*", queryBy: ["title"] });
	expect(result.found).toBe(1);
});

test("throws an `HttpError` for each kind of search that Typesense rejects", async () => {
	const invalid = defineSearch(collection, {
		q: "*",
		queryBy: ["title"],
		filterBy: (f) => f.raw("missing:=1"),
	});
	const errors: Array<unknown> = await Promise.all(
		[
			search.collection(collection).search(invalid.params),
			search.multiSearch([invalid]),
			search.unionSearch([invalid]),
		].map((promise) => promise.catch((error: unknown) => error)),
	);

	for (const error of errors) {
		expect(error).toBeInstanceOf(HttpError);
		expect(error).toMatchObject({ status: 400 });
	}
});

test("exports documents, and searches a collection by its name", async () => {
	const exported = await Array.fromAsync(index.collection(collection).export());
	const { found } = await search
		.collection(collection, { name: `${alias}_2` })
		.search({ q: "*", queryBy: ["title"] });

	expect(exported).toStrictEqual(documents.slice(0, 1));
	expect(found).toBe(1);
});

test("creates a vector field with additional options", async () => {
	const vectors = defineCollection({
		name: `${alias}-vectors`,
		documentSchema: v.object({ id: v.string(), embedding: v.array(v.number()) }),
		fields: { embedding: { type: "float", additionalOptions: { num_dim: 3 } } },
	});
	await index.collections.create(vectors);

	const documents = index.collection(vectors);
	await documents.upsert({ id: "1", embedding: [0.1, 0.2, 0.3] });
	const reason: unknown = await documents
		.upsert({ id: "2", embedding: [0.1] })
		.catch((error: unknown) => error);

	/** Typesense only checks the number of dimensions of vectors. */
	expect(reason).toBeInstanceOf(HttpError);
});

/** The actions and the collection that the readme lists. */
test("indexes and searches with keys limited to the collection", async () => {
	const admin = createTypesenseAdminClient(options);
	const indexKey = await admin.keys.create({
		description: alias,
		actions: [
			"collections:list",
			"collections:create",
			"collections:delete",
			"documents:import",
			"documents:create",
			"aliases:upsert",
		],
		collections: [`${alias}(_[0-9]+)?`],
	});
	const searchKey = await admin.keys.create({
		description: alias,
		actions: ["documents:search"],
		collections: [alias],
	});

	try {
		await indexDocuments(collection, documents, {
			client: createTypesenseIndexClient({ ...options, apiKey: indexKey.value }),
			now: 3,
		});
		const client = createTypesenseSearchClient({ ...options, apiKey: searchKey.value });
		const result = await client.collection(collection).search({ q: "*", queryBy: ["title"] });

		expect(result.found).toBe(3);
	} finally {
		await admin.keys.delete(indexKey.id);
		await admin.keys.delete(searchKey.id);
	}
});
