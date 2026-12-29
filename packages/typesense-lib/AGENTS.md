# Using `@acdh-oeaw/typesense-lib`

For coding agents that use this package. The [readme](./readme.md) explains more, and the types in `dist/index.d.ts` have
comments. This is not the official `typesense` client: its method names, snake case params and strings like
`filter_by: "year:>1900"` don't work here.

## Rules

- Define each collection once with `defineCollection()`, and import it for both indexing and searching.
- Create one client for each purpose: `createTypesenseSearchClient()` for the app, `createTypesenseIndexClient()` for
  indexing scripts, `createTypesenseAdminClient()` for API keys and synonym sets. Never send the key of the last two to a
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

`facetedSearch()` filters by the selected values, and counts the values of each facet. For a picklist, check values of user
input first:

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

## All results

`searchAll()` returns the hits of all pages, like for a download, and `getFacetFilter()` the filter of `facetedSearch()`
for the selected values:

```ts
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
```

Without a query, `export({ filterBy, includeFields })` of the index client reads them in one request. It only needs a key
with the action `documents:export`.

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

- Results only have the fields of the document schema. `v.object()` silently removes other fields of stored documents, so add
  every field that the app needs, also those that are not indexed.
- Filters and selected facet values of a `v.picklist()` only accept its options. To accept any string, like from a URL, and
  still validate documents, use `v.pipe(v.string(), v.picklist([...]))`. Unknown values then match nothing. Facet values
  and documents to index are then typed as `string` too.

- Keep constants that client components need, like the options of a picklist, in a separate module that the definition
  imports. Importing them from the module that calls `defineCollection()` can add this library to the browser bundle.

Indexing:

- Documents are sent as the input of the schema, and results contain its output, like a `Date` for a transformed string.
- When runs of `indexDocuments()` for the same alias overlap, the one that started last wins, and the others resolve.
  Avoid it, because each indexes all documents.
- To skip indexing when nothing changed, pass `metadata: { revision }` to `indexDocuments()`, and compare it with
  `(await indexClient.collections.retrieve(letters.name))?.metadata.revision`, which needs the action `collections:get`.
- For a collection with a fixed name, without an alias, use `collections.create(letters, { ifNotExists: true })`, and
  `collections.reset(letters)` in tests. `collections.delete()` with the name of an alias deletes the collection behind it.
- To replace only the documents of one source in a collection, use `syncDocuments(pages, documents, { client, filterBy })`,
  not `import()` and `deleteByFilter()`. All documents must match `filterBy`, and runs with the same filter must not overlap.
- `import()` without documents returns `{ count: 0 }`, and does not throw like the official client. Check it before deleting
  others.
- `import()` stops at the first batch with an invalid document. When updating in place, pass `onInvalidDocument` to leave it
  out.
- To delete by many IDs, use `deleteByIds()`, not `deleteByFilter()`, whose filter is sent in the URL. `delete()` returns
  whether the document existed, and does not throw when it is gone.
- The index client retries reads, `upsert()`, `import()` with `action: "upsert"`, and deleting documents, but not `import()`
  with the default action `create`. `retries` and `attemptTimeout` are options of the client.
- Typesense removes `null` from indexed fields. Results have it again for `v.nullable()`, but not for `v.nullish()`.
- `indexDocuments()` throws without documents, unless `allowEmpty` is set, and for a collection with the name of the alias.
- When the document schema changes, index before deploying the app, because searches throw a `ValidationError` for a
  document that doesn't match it. With `onInvalidDocument`, an option of the client and of each search, they leave out and
  report such documents instead.
- `indexDocuments()` only deletes collections that it created. When the alias already points to another one, pass
  `deletePreviousCollection: true`.
- For a collection that something else indexes, `indexClient.collections.verify(letters)` lists the fields that differ from
  the definition.

Searching:

- `f.in()` and similar functions throw for an empty list. Leave out the condition, like `names.length > 0 && f.in(...)`.
- `f.eq()` matches the whole value, and `f.match()` words in it. Both ignore case. `f.notEq()` also matches documents
  without the field.
- `createFilter(letters, (f) => ...)` creates a filter outside of a request. Use it with `filterBy: () => filter`.
- In filters, values with a backtick, and the ID `*`, throw a `FilterValueError`, so handle it when filtering by user input. Selected facet
  values and `getDocument()` don't throw. Never try to escape a backtick with a backslash, which Typesense doesn't support.
- Limit the number of selected facet values from a URL. When a facet has more values than `maxFacetValues`, each selected
  one outside the most frequent takes another search. `addSelectedValues: false` only returns values that documents have.
- A selected value that is only written differently from a counted one, like "NEWS" for "news", is not in the counts.
- Documents without a value are sorted last, but first for a string in `desc` order. Change it with `missingValues` in
  `sortBy`.
- Results have `perPage` and `totalPages`, so don't calculate them.
- `highlightFields` must be in `queryBy`. Highlights are segments of text, not HTML, so render them without
  `innerHTML`.
- `perPage` is at most 250. For all results, use `searchAll()`, or `export()` of the index client.
- `timeout` includes retries, so a request that hangs is only retried with an `attemptTimeout`. Both, and `retries`, are
  options of the client and of each search.
- Searches in a browser send a CORS preflight request, which a proxy in front of Typesense must allow.
- The types of facet values and group keys come from the schema, but only documents are validated.
- `includeFields` and `excludeFields` only accept top-level fields, and not both. They also work for a union of
  objects. They skip checks of the whole document schema, and throw when it transforms the whole document.
- `additionalParams` throws for params that the client sets, like `sort_by` together with `sortBy`, and must not change the shape of the response, like
  `group_by`.

Errors:

- `CollectionNotFoundError`: nothing was indexed yet, which is worth handling in an app.
- `TypesenseImportError`: has the `failures` by document ID.
- `RequestError` is the base of `HttpError`, `TimeoutError`, `NetworkError`, `ValidationError` and others.
  `isServiceUnavailableError()` tells whether trying again later may help.
- When a search in `multiSearch()` fails, all of them throw. The `cause` of the `HttpError` tells which one failed.

## Not supported

Don't look for these in the package, or invent options for them.

| Not supported                                                 | Instead                                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Joins (`reference` fields)                                    | Copy what results show of related records into each document, or search the related collection by ID. `f.raw()` filters by an existing reference |
| Semantic and hybrid search                                    | Send `vector_query` with `additionalParams`. The distance of hits is not returned, and `queryBy` only accepts string fields                      |
| Presets and stopwords                                         | Create them with the HTTP API, and send `preset` or `stopwords` with `additionalParams`                                                          |
| Curation sets                                                 | `pinnedHits` and `hiddenHits` of each search                                                                                                     |
| Partial updates of documents                                  | `upsert()` the whole document                                                                                                                    |
| Changing the fields of a collection                           | Index again with `indexDocuments()`                                                                                                              |
| Generating scoped search keys                                 | Create a key for each collection with the admin client. Searches accept scoped keys that are generated elsewhere                                 |
| Analytics, conversations, natural language and image search   | The HTTP API                                                                                                                                     |
| Fields with `v.intersect()`, `v.lazy()` or `v.record()`       | An object schema with the fields. Types may accept the others, but `defineCollection()` throws                                                   |
| Values of different types in a field, like `string \| number` | A field for each type                                                                                                                            |
| Several nodes of a cluster                                    | A load balancer in front of them. Clients accept one `url`, which retries also use                                                               |
| Caching results                                               | A cache of the app or its framework, or a custom `fetch`, see "Caching" in the readme                                                            |
