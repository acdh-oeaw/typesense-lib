import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import * as v from "valibot";

import {
	CollectionNotFoundError,
	createTypesenseAdminClient,
	createTypesenseIndexClient,
	createTypesenseSearchClient,
	defineCollection,
	indexDocuments,
	isTypesenseHealthy,
} from "../src/index.ts";

const options = {
	url: process.env.TYPESENSE_URL ?? "http://localhost:8108",
	apiKey: process.env.TYPESENSE_API_KEY ?? "typesense",
};

const alias = `integration-${crypto.randomUUID()}`;

const collection = defineCollection({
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

	await indexDocuments(collection, alias, documents, { client: index, now: 1 });
}, 40_000);

afterAll(async () => {
	await index.aliases.delete(alias);

	for (const name of await getCollections()) {
		await index.collections.delete(name);
	}
});

describe("search", () => {
	test("finds, sorts and highlights documents", async () => {
		const result = await search.search(collection, alias, {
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
		const result = await search.search(collection, alias, {
			q: "*",
			queryBy: ["title"],
			filterBy: (f) =>
				f.and(f.in("persons.name", ["Anna", "x) || (year:>0"]), f.range("year", { gte: 1900 })),
		});

		expect(result.hits.map(({ document }) => document.id)).toStrictEqual(["3"]);
	});

	test("counts the values of an `or` facet without its own selection", async () => {
		const result = await search.facetedSearch(collection, alias, {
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

	test("throws a `CollectionNotFoundError`", async () => {
		await expect(
			search.search(collection, `${alias}-missing`, { q: "*", queryBy: ["title"] }),
		).rejects.toBeInstanceOf(CollectionNotFoundError);
	});
});

test("replaces the documents, and deletes the previous collection", async () => {
	await indexDocuments(collection, alias, documents.slice(0, 1), { client: index, now: 2 });

	expect(await index.aliases.retrieve(alias)).toBe(`${alias}_2`);
	expect(await getCollections()).toStrictEqual([`${alias}_2`]);

	const result = await search.search(collection, alias, { q: "*", queryBy: ["title"] });
	expect(result.found).toBe(1);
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
		await indexDocuments(collection, alias, documents, {
			client: createTypesenseIndexClient({ ...options, apiKey: indexKey.value }),
			now: 3,
		});
		const client = createTypesenseSearchClient({ ...options, apiKey: searchKey.value });
		const result = await client.search(collection, alias, { q: "*", queryBy: ["title"] });

		expect(result.found).toBe(3);
	} finally {
		await admin.keys.delete(indexKey.id);
		await admin.keys.delete(searchKey.id);
	}
});
