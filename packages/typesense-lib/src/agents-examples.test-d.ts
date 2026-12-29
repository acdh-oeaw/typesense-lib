/**
 * The examples of `AGENTS.md`, which a test compares with these regions, so that they are type checked. Change both
 * together.
 */

// #region define
import {
	createTypesenseIndexClient,
	createTypesenseSearchClient,
	defineCollection,
	defineSearch,
	type DocumentInputOf,
	type FacetsOf,
	getFacetFilter,
	indexDocuments,
} from "@acdh-oeaw/typesense-lib";
import * as v from "valibot";

export const letters = defineCollection({
	name: "letters",
	documentSchema: v.object({
		id: v.string(),
		title: v.string(),
		body: v.string(),
		kind: v.picklist(["letter", "postcard"]),
		year: v.optional(v.pipe(v.number(), v.integer())),
		persons: v.array(v.object({ name: v.string() })),
		/** Stored and returned, but not indexed. */
		thumbnail: v.optional(v.string()),
	}),
	fields: {
		title: { sort: true },
		body: {},
		kind: { facet: true },
		year: { facet: true },
		"persons.name": { facet: true },
	},
});

export type Letter = DocumentInputOf<typeof letters>;
// #endregion

const url = process.env.TYPESENSE_URL ?? "http://localhost:8108";
const indexKey = process.env.TYPESENSE_API_KEY ?? "typesense";
const searchKey = indexKey;

export async function index(documents: AsyncIterable<Letter> | Array<Letter>): Promise<void> {
	// #region index
	const indexClient = createTypesenseIndexClient({ url, apiKey: indexKey });

	await indexDocuments(letters, documents, { client: indexClient });
	// #endregion
}

const client = createTypesenseSearchClient({ url, apiKey: searchKey });

export async function search(q: string, names: Array<string>): Promise<Array<string>> {
	// #region search
	const result = await client.collection(letters).search({
		q: q === "" ? "*" : q,
		queryBy: ["title", "body"],
		filterBy: (f) =>
			f.and(names.length > 0 && f.in("persons.name", names), f.range("year", { gte: 1900 })),
		sortBy: [{ field: "year", order: "desc" }],
		highlightFields: ["title"],
		page: 1,
		perPage: 20,
	});

	const titles = result.hits.map(({ document, highlights }) => {
		/** Fields without a match have no highlight. */
		const segments = highlights.title ?? [{ text: document.title, isMatch: false }];

		return segments.map(({ text, isMatch }) => (isMatch ? `[${text}]` : text)).join("");
	});
	// #endregion

	return titles;
}

export async function facets(searchParams: URLSearchParams): Promise<unknown> {
	// #region facets
	const kindSchema = letters.documentSchema.entries.kind;
	const kinds = searchParams
		.getAll("kind")
		.filter((value) => v.is(kindSchema, value))
		.slice(0, 20);

	const { facets } = await client.collection(letters).facetedSearch({
		q: "*",
		queryBy: ["title"],
		facets: {
			kind: { mode: "or", selected: kinds },
			year: { ranges: { old: { lt: 1900 }, new: { gte: 1900 } } },
		},
	});
	// #endregion

	return facets;
}

export async function download(
	kinds: Array<"letter" | "postcard">,
	write: (document: { id: string; title: string }) => void,
): Promise<void> {
	// #region all
	const selection = {
		kind: { mode: "or", selected: kinds },
		year: { ranges: { old: { lt: 1900 }, new: { gte: 1900 } }, selected: ["new"] },
	} as const satisfies FacetsOf<(typeof letters)["fields"]>;

	for await (const { document } of client.collection(letters).searchAll({
		q: "*",
		queryBy: ["title"],
		filterBy: (f) => f.and(f.eq("persons.name", "Anna"), getFacetFilter(letters, selection)),
		includeFields: ["title"],
	})) {
		write(document);
	}
	// #endregion
}

export async function multi(): Promise<number> {
	// #region multi
	const [recent, postcards] = await client.multiSearch([
		defineSearch(letters, {
			q: "*",
			queryBy: ["title"],
			sortBy: [{ field: "year", order: "desc" }],
		}),
		defineSearch(letters, {
			q: "*",
			queryBy: ["title"],
			filterBy: (f) => f.eq("kind", "postcard"),
			perPage: 0,
		}),
	]);
	// #endregion

	return recent.found + postcards.found;
}

// #region vector
export const pages = defineCollection({
	name: "pages",
	documentSchema: v.object({
		id: v.string(),
		title: v.string(),
		embedding: v.array(v.number()),
	}),
	fields: {
		title: {},
		embedding: { type: "float", additionalOptions: { num_dim: 3 } },
	},
});

export function findSimilar(vector: Array<number>) {
	return client.collection(pages).search({
		q: "*",
		queryBy: [],
		excludeFields: ["embedding"],
		additionalParams: { vector_query: `embedding:([${vector.join(",")}], k:10)` },
	});
}
// #endregion
