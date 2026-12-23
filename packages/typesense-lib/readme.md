# @acdh-oeaw/typesense-lib

A typed client for [Typesense](https://typesense.org) 30. Collections are defined with [Valibot](https://valibot.dev)
schemas, which type the documents to index, the fields that searches can use, and the results, and validate the results.

```sh
npm install @acdh-oeaw/typesense-lib valibot
```

It only needs `fetch`, so it runs in Node.js, Bun and browsers.

## Collections

A collection is defined with `defineCollection()`, from
a Valibot schema of its documents and the paths of the fields to index. The Typesense type of each field comes from the
schema, like `int64` for `v.pipe(v.number(), v.integer())`, while numbers that may not be integers need a `type`, like
`{ type: "float" }`. The document schema types the documents to index and
validates those in search results, also the fields that are stored but not indexed. Fields in arrays of objects, like
`persons.name`, are indexed as arrays. TypeScript checks the fields that searches query, filter, facet and sort by:

```ts
const lettersCollection = defineCollection({
	name: "letters",
	documentSchema: v.object({
		id: v.string(),
		title: v.string(),
		year: v.optional(v.pipe(v.number(), v.integer())),
		persons: v.array(v.object({ name: v.string(), hobbies: v.array(v.string()) })),
		thumbnail: v.string(),
	}),
	fields: {
		title: { sort: true },
		year: { facet: true },
		"persons.name": { facet: true },
		"persons.hobbies": {},
	},
});

const result = await client.collection(lettersCollection).search({
	q,
	queryBy: ["title", "persons.hobbies"],
	filterBy: (f) =>
		f.and(names.length > 0 && f.in("persons.name", names), f.range("year", { gte: 1900 })),
	facetBy: ["persons.name"],
	highlightFields: ["persons.hobbies"],
});
```

## Clients

Each client needs the permissions of one kind of API key:

- `createTypesenseSearchClient()` searches
- `createTypesenseIndexClient()` manages collections, aliases and documents
- `createTypesenseAdminClient()` manages API keys and synonym sets, so only use it in scripts

```ts
const client = createTypesenseSearchClient({ url: "http://localhost:8108", apiKey: "..." });
```

`client.collection(lettersCollection)` uses the `name` of the definition. Pass another one for a collection with the same
definition, like for each environment: `client.collection(lettersCollection, { name: "letters-development" })`.
`defineSearch()`, `indexDocuments()` and `collections.create()` have the same option.

## Indexing

`indexDocuments()` indexes into a new collection, like `letters_1767225600000`, then switches an alias to it, so search
keeps working meanwhile, and deletes the previous collections that it created. It fails without documents, unless
`allowEmpty` is set, and for documents that don't match the schema, which keeps the previous ones. Runs must not overlap. Pass an async generator for documents
that don't fit into memory:

```ts
await indexDocuments(lettersCollection, letters, {
	client: createTypesenseIndexClient({ url, apiKey }),
});
```

Options of a field that the client does not support yet go in `additionalOptions`, like `{ num_dim: 256 }` for a vector.

`client.collection(lettersCollection).export()` of the index client reads documents as they are iterated with
`for await`, so that they don't need to fit into memory. `Array.fromAsync()` returns them as an array.

The index API key needs the actions `collections:list`, `collections:create`, `collections:delete`, `documents:import`,
`documents:create` and `aliases:upsert`, for the collections `letters(_[0-9]+)?`. Typesense does not limit aliases to
collections, so an index key can switch any alias on the server. Keep it as safe as an admin key.

An app and its collection usually change at different times, so add fields and index before deploying code that uses them,
and remove fields after deploying code that no longer does.

## Searching

Typesense weighs the fields of `queryBy` by their order, unless they have a `weight`. Entries can be objects with
options for their field, like `{ field: "body", prefix: false, typos: 1 }`. Options like `prioritizeTokenPosition` and
`textMatchType` change the ranking, and `dropTokensThreshold: 0` only finds documents with all words of the query.

`lettersCollection.sortFields`, and the lists of the other kinds, contain the same fields at runtime, like for the
options of a select. A filter on two fields in arrays of objects, like `persons.name` and `persons.hobbies`, matches
documents where the values are in different objects, because Typesense indexes each field as one array.

`facetedSearch()` filters by the selected values of each facet and counts its values, in one request. A facet in
`and` mode matches documents with all selected values, and one in `or` mode those with one of them, so its counts leave
out its own selection, which takes another search:

```ts
const result = await client.collection(lettersCollection).facetedSearch({
	q,
	queryBy: ["title"],
	facets: {
		"persons.name": { mode: "or", selected: names },
		year: { ranges: { old: { lt: 1900 }, new: { gte: 1900 } }, selected: periods },
	},
});
```

Each facet returns at most `maxFacetValues` values, and `result.facetHasMore` whether there are more, like for a "show
more" link. Range facets return all their ranges, in their order. `facetedSearch()` also counts selected values outside
the most frequent ones, after the others. `facetQuery` filters the values of a string facet by what users type, like
a search box for a facet with many values, and counts them like the facet.

`client.multiSearch()` sends several searches in one request. It only accepts searches of `defineSearch()`, which checks
their fields.

`client.unionSearch()` ranks the hits of several searches together, in one list with one page, like a search of all
kinds of records, and `hit.searchIndex` narrows the type of each hit to its search. Typesense needs the searches to sort
by fields of the same types, like `int32` for both, and either all or none of their queries to be `*`. It ignores facets
in a union search, so count them with a search of each collection.

`groupedSearch()` groups hits by the values of facet fields, like letters by their sender, and pages count groups.
`excludeFields` leaves out top-level fields of hits, like a long text, and `includeFields` only returns those and `id`,
like only `["id"]` to collect IDs. The type of their documents omits or picks them. `getDocument()` returns a
document by its ID, or `null`, with the search API key. `export()` of the index client also takes
`includeFields`, like the IDs for a sitemap.

## Filters and highlights

The filter builder escapes values, so filters can contain user input. Filters and selected facet values of a field with a
`v.picklist()`, or a union of literals, only accept its values, so check user input first, like with `v.is()`. The values
in `result.facets` and the keys of groups have the same types, but are not validated, unlike documents. Highlights are segments of text in the shape of
the document, like `highlights.persons[1].hobbies[0]`, to render each match in a `<mark>`, without the
HTML of documents. A long text is highlighted as a snippet around the matches, with `highlightAffixWords` words on each
side, or as a whole with `{ field: "body", full: true }` in `highlightFields`.

Search on the server when possible, so that the search key stays secret. `createTypesenseSearchClient()` also works in the
browser, like for suggestions while typing, but its key is then public, so create a separate one that can only search the
alias. Pass `{ signal }` as the last argument of a search to
abort it, like when a newer search replaces it, or `{ timeout }` in milliseconds, which is 10 seconds by default.

## Errors

Clients throw a `CollectionNotFoundError`, like before the first indexing, a `TypesenseConflictError` when creating
something that exists, or a `TypesenseImportError` with the documents that failed. A `FilterValueError`
is for a value that Typesense cannot filter by, like one with a backtick, so handle it when filtering by user input. A
`FieldSchemaError` is a bug in the definition of a collection. Other failed requests throw a subclass of `RequestError`, like `HttpError`,
`TimeoutError`, or `ValidationError` for a document in a result that doesn't match the document schema, and `isServiceUnavailableError()` tells whether retrying later may succeed.

## Related records

Typesense can join collections with references, but they point to the collection behind an alias when documents are
indexed, so switching the alias of a referenced collection breaks joins until the referencing collection is indexed
again. The client doesn't support them. Instead:

- Copy what results show of related records into each document, like `persons` above, or the title of a work into its
  translations. This also makes them searchable, facetable and sortable.
- Show a few related records of each result, and their number, like the latest translations of each work, with a
  grouped search of the related collection by the ID of the result. The ID field needs `facet: true`, and `perPage` at
  least the number of results, because pages count groups:

  ```ts
  const { groups } = await client.collection(translationsCollection).groupedSearch({
  	q: "*",
  	queryBy: [],
  	filterBy: (f) => f.in("workId", workIds),
  	groupBy: ["workId"],
  	groupLimit: 4,
  	sortBy: [{ field: "year", order: "desc" }],
  	perPage: workIds.length,
  });
  ```

  Each group has at most 4 hits, and `found` counts all translations of the work. Works without translations have no
  group. Skip the search on a page without results, because `f.in()` throws for an empty list.

- Load all related records of a page, like those of each kind on a detail page, with searches by its ID, in one
  `client.multiSearch()`.

## Not supported

| Not supported                                                 | Instead                                                                                                                     |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Joins (`reference` fields)                                    | Copy what results show of related records into each document, or search the related collection by ID                        |
| Semantic and hybrid search                                    | Send `vector_query` with `additionalParams`. The distance of hits is not returned, and `queryBy` only accepts string fields |
| Presets and stopwords                                         | Create them with the HTTP API, and send `preset` or `stopwords` with `additionalParams`                                     |
| Curation sets                                                 | `pinnedHits` and `hiddenHits` of each search                                                                                |
| Partial updates of documents                                  | `upsert()` the whole document                                                                                               |
| Changing the fields of a collection                           | Index again with `indexDocuments()`                                                                                         |
| Generating scoped search keys                                 | Create a key for each collection with the admin client. Searches accept scoped keys that are generated elsewhere            |
| Analytics, conversations, natural language and image search   | The HTTP API                                                                                                                |
| Fields with `v.intersect()`, `v.lazy()` or `v.record()`       | An object schema with the fields. Types may accept the others, but `defineCollection()` throws                              |
| Values of different types in a field, like `string \| number` | A field for each type                                                                                                       |

## Coding agents

[`AGENTS.md`](./AGENTS.md) has examples, pitfalls and gaps for coding agents. They don't look for it in `node_modules`
themselves, so add this to the `AGENTS.md` or `CLAUDE.md` of your project:

```md
Before using `@acdh-oeaw/typesense-lib`, read `node_modules/@acdh-oeaw/typesense-lib/AGENTS.md`.
```
