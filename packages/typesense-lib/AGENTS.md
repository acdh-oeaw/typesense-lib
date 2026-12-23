# Using `@acdh-oeaw/typesense-lib`

For coding agents that use this package. The [readme](./readme.md) explains more, and the types in `dist/index.d.ts` have
comments. This is not the official `typesense` client: its method names, snake case params and strings like
`filter_by: "year:>1900"` don't work here.

## Rules

- Define each collection once with `defineCollection()`, and import it for both indexing and searching.
- Create one client for each purpose: `createTypesenseSearchClient()` for the app, `createTypesenseIndexClient()` for
  indexing scripts, `createTypesenseAdminClient()` for api keys and synonym sets. Never send the key of the last two to a
  browser.
- Build filters with `filterBy: (f) => ...`, which escapes values. Never pass user input to `f.raw()`.
- When a field is rejected by the types, change `fields` of the collection, like `facet: true` or `sort: true`, and index
  again. Don't cast.

## Define a collection

```ts
import {
	createTypesenseIndexClient,
	createTypesenseSearchClient,
	defineCollection,
	defineSearch,
	type DocumentInputOf,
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
```

## Index

```ts
const indexClient = createTypesenseIndexClient({ url, apiKey: indexKey });

await indexDocuments(letters, documents, { client: indexClient });
```

This creates a new collection, switches the alias `letters` to it, and deletes the previous one. For single changes, use
`indexClient.collection(letters).upsert(document)` or `.delete(id)`.

## Search

```ts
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
```

## Facets

`facetedSearch()` filters by the selected values, and counts the values of each facet. Values of user input must be checked
first:

```ts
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
```

`result.facetHasMore` tells whether a facet has more values than `maxFacetValues`, which is 10 by default.

## Several searches in one request

```ts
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
```

`groupedSearch()` groups hits by a facet field, `unionSearch()` ranks hits of several collections in one list, and
`getDocument(id)` returns a document or `null`.

## Vectors

Not typed, but possible with `additionalOptions` and `additionalParams`:

```ts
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
```

## Watch out for

Definitions:

- Numbers need `v.integer()` in the schema, which is indexed as `int64`, or a `type`. `float` only has 32 bits, so use
  `int64` for timestamps.
- `f.range()` and range facets only work for numbers. Index a date as a number to filter by a period, not as an ISO string.
- Points are latitude, then longitude: `v.tuple([v.number(), v.number()])`.
- `defaultSortingField` must be a number or boolean that is not optional. Fields in arrays cannot be sorted by.
- Each field in an array of objects is indexed as its own array, so a filter by `persons.name` and `persons.role` also matches
  when the values are of different persons.

Indexing:

- Documents are sent as the input of the schema, and results contain its output, like a `Date` for a transformed string.
- Runs of `indexDocuments()` for the same alias must not overlap.
- `indexDocuments()` throws without documents, unless `allowEmpty` is set, and for a collection with the name of the alias.
- When the document schema changes, index before deploying the app, because searches throw a `ValidationError` for a
  document that doesn't match it.

Searching:

- `f.in()` and similar functions throw for an empty list. Leave out the condition, like `names.length > 0 && f.in(...)`.
- `f.eq()` matches the whole value, and `f.match()` words in it. Both ignore case. `f.notEq()` also matches documents
  without the field.
- Values with a backtick throw a `FilterValueError`, so handle it when filtering by user input.
- Limit the number of selected facet values from a url. Each one outside the most frequent values takes another search.
- `highlightFields` must be in `queryBy`. Highlights are segments of text, not html, so render them without
  `innerHTML`.
- `perPage` is at most 250. To read all documents, use `export()` of the index client.
- The types of facet values and group keys come from the schema, but only documents are validated.
- `includeFields` and `excludeFields` only accept top-level fields, and not both. They skip checks of the whole document
  schema, and throw when it transforms the whole document.
- `additionalParams` cannot replace params that the client sets, and must not change the shape of the response, like
  `group_by`.

Errors:

- `CollectionNotFoundError`: nothing was indexed yet, which is worth handling in an app.
- `TypesenseImportError`: has the `failures` by document id.
- `RequestError` is the base of `HttpError`, `TimeoutError`, `NetworkError`, `ValidationError` and others.
  `isServiceUnavailableError()` tells whether trying again later may help.
- A search that fails in `multiSearch()` or `unionSearch()` throws a plain `Error`, unless its collection is missing.

## Not supported

Don't look for these in the package, or invent options for them.

| Not supported                                                 | Instead                                                                                                                     |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Joins (`reference` fields)                                    | Copy what results show of related records into each document, or search the related collection by id                        |
| Semantic and hybrid search                                    | Send `vector_query` with `additionalParams`. The distance of hits is not returned, and `queryBy` only accepts string fields |
| Presets and stopwords                                         | Create them with the HTTP API, and send `preset` or `stopwords` with `additionalParams`                                     |
| Curation sets                                                 | `pinnedHits` and `hiddenHits` of each search                                                                                |
| Partial updates of documents                                  | `upsert()` the whole document                                                                                               |
| Changing the fields of a collection                           | Index again with `indexDocuments()`                                                                                         |
| Generating scoped search keys                                 | Create a key for each collection with the admin client. Searches accept scoped keys that are generated elsewhere            |
| Analytics, conversations, natural language and image search   | The HTTP API                                                                                                                |
| Fields with `v.intersect()`, `v.lazy()` or `v.record()`       | An object schema with the fields. Types may accept the others, but `defineCollection()` throws                              |
| Values of different types in a field, like `string \| number` | A field for each type                                                                                                       |
