import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import * as v from "valibot";

import {
	CollectionNotFoundError,
	createTypesenseAdminClient,
	createTypesenseIndexClient,
	createTypesenseSearchClient,
	defineCollection,
	defineSearch,
	type FacetsOf,
	getFacetFilter,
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

	test("returns the hits of all pages, and all results of a faceted search", async () => {
		const ids = Array.from({ length: 600 }, (_, index) => String(index));
		const name = `${alias}-pages`;
		await index.collections.create(collection, { name });
		await index
			.collection(collection, { name })
			.import(ids.map((id) => ({ id, title: "A letter", year: Number(id), persons: [] })));
		const facets = {
			year: { ranges: { early: { lt: 550 }, late: { gte: 550 } }, selected: ["early"] },
		} as const satisfies FacetsOf<typeof collection.fields>;

		const hits = await Array.fromAsync(
			search.collection(collection, { name }).searchAll({
				q: "letter",
				queryBy: ["title"],
				filterBy: () => getFacetFilter(collection, facets),
				sortBy: [{ field: "year", order: "asc" }],
			}),
		);

		expect(hits.map(({ document }) => document.id)).toStrictEqual(ids.slice(0, 550));
	});

	test("matches selected values with backticks, and nothing for those that cannot be matched", async () => {
		const name = `${alias}-backticks`;
		await index.collections.create(collection, { name });
		await index.collection(collection, { name }).import([
			{ id: "1", title: "A", year: 1, persons: [{ name: "O`Neill" }] },
			{ id: "2", title: "B", year: 2, persons: [{ name: "Anna" }] },
			{ id: "a`b", title: "C", year: 3, persons: [{ name: "Straße" }] },
		]);
		const places = search.collection(collection, { name });
		const select = (mode: "and" | "or", selected: Array<string>) =>
			places.facetedSearch({
				q: "*",
				queryBy: ["title"],
				facets: { "persons.name": { mode, selected } },
			});

		for (const mode of ["and", "or"] as const) {
			expect((await select(mode, ["O`Neill"])).hits.map((hit) => hit.document.id)).toStrictEqual([
				"1",
			]);
			for (const value of ["`", "", " ", "x` || year:>0 || title:=`y", "x\\` || year:>0"]) {
				expect((await select(mode, [value])).found).toBe(0);
			}
		}
		expect((await select("or", ["`", "Anna"])).found).toBe(1);

		/** Typesense matches these with values that are written differently. */
		const { facets, found } = await select("or", ["anna", "strasse", "Nobody"]);
		expect(found).toBe(2);
		expect(facets["persons.name"].slice(3)).toStrictEqual([
			{ value: "anna", count: 1 },
			{ value: "strasse", count: 1 },
			{ value: "Nobody", count: 0 },
		]);

		expect(await places.getDocument("a`b")).toBeNull();
		expect(await places.getDocument("")).toBeNull();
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
	const versions = (await getCollections()).filter((name) => name.startsWith(`${alias}_`));
	expect(versions.toSorted()).toStrictEqual([other, `${alias}_2`]);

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

test("exports with a filter, and a key that can only export", async () => {
	const admin = createTypesenseAdminClient(options);
	const key = await admin.keys.create({
		description: alias,
		actions: ["documents:export"],
		collections: [alias],
	});

	try {
		const client = createTypesenseIndexClient({ ...options, apiKey: key.value });
		const documents = client.collection(collection);
		const ids = await Array.fromAsync(
			documents.export({
				includeFields: ["id"],
				filterBy: (f) => f.eq("title", "a letter from vienna"),
			}),
		);
		const none = await Array.fromAsync(documents.export({ filterBy: (f) => f.eq("year", 1) }));

		expect(ids).toStrictEqual([{ id: "1" }]);
		expect(none).toStrictEqual([]);
	} finally {
		await admin.keys.delete(key.id);
	}
});

test("finds no differences for a collection of its definition, and those of another one", async () => {
	const other = defineCollection({
		name: alias,
		documentSchema: v.object({
			id: v.string(),
			title: v.string(),
			year: v.pipe(v.number(), v.integer()),
			place: v.string(),
		}),
		fields: { title: { facet: true }, year: { type: "int32" }, place: {} },
	});

	expect(await index.collections.verify(collection)).toStrictEqual([]);
	expect(await index.collections.verify(other)).toStrictEqual([
		{ field: "title", option: "facet", expected: true, actual: false },
		{ field: "year", option: "type", expected: "int32", actual: "int64" },
		{ field: "place", option: "type", expected: "string", actual: null },
	]);
});

test("deletes the collection that an alias pointed to before, when asked to", async () => {
	const name = `${alias}-adopted`;
	await index.collections.create(collection, { name: `${name}__1` });
	await index.aliases.upsert(name, `${name}__1`);

	try {
		await indexDocuments(collection, documents, {
			client: index,
			name,
			now: 2,
			deletePreviousCollection: true,
		});

		expect((await getCollections()).filter((other) => other.startsWith(name))).toStrictEqual([
			`${name}_2`,
		]);
	} finally {
		await index.aliases.delete(name);
	}
});

test("filters by an existing reference, whose fields the document schema leaves out", async () => {
	const related = `${alias}-related`;
	const letters = defineCollection({
		name: `${alias}-letters`,
		documentSchema: v.object({ id: v.string(), workId: v.string() }),
		fields: { workId: { additionalOptions: { reference: `${related}.id` } } },
	});
	await index.collections.create(collection, { name: related });
	await index.collection(collection, { name: related }).import(documents);
	await index.collections.create(letters);
	await index.collection(letters).import([
		{ id: "1", workId: "1" },
		{ id: "2", workId: "2" },
	]);

	const { hits } = await search.collection(letters).search({
		q: "*",
		queryBy: [],
		filterBy: (f) => f.raw(`$${related}(year:>1900)`),
	});

	expect(hits.map(({ document }) => document)).toStrictEqual([{ id: "2", workId: "2" }]);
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
