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

Typesense removes `null` from indexed fields when it stores a document. Results have it again for a field that must exist,
like `v.nullable()`, and leave out one that can be missing, like `v.nullish()`.

Results only contain the fields of the document schema: `v.object()` removes others that are stored, without an error, so
add all fields that an app needs, like when it offers documents as a download.

### Browser bundles

`defineCollection()` runs when its module is loaded, so importing anything from that module in a client component, like
the options of a picklist to validate search params, can add this library and Valibot to the browser bundle. Rolldown,
which Vite uses, Rollup and webpack remove a definition that is not used, but esbuild and Bun keep it. Keep such
constants in their own module, which the definition imports:

```ts
// letter-kinds.ts, which client components can import
export const letterKinds = ["letter", "postcard"] as const;

// letters-collection.ts, only for the server
import { letterKinds } from "./letter-kinds.ts";

export const lettersCollection = defineCollection({
	name: "letters",
	documentSchema: v.object({ id: v.string(), kind: v.picklist(letterKinds) }),
	fields: { kind: { facet: true } },
});
```

## Clients

Each client needs the permissions of one kind of API key:

- `createTypesenseSearchClient()` searches
- `createTypesenseIndexClient()` manages collections, aliases and documents. To only export documents, like in an app that
  never indexes, a key with the action `documents:export` is enough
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
`allowEmpty` is set, and for documents that don't match the schema, which keeps the previous ones. Pass an async generator for documents
that don't fit into memory:

```ts
await indexDocuments(lettersCollection, letters, {
	client: createTypesenseIndexClient({ url, apiKey }),
});
```

Avoid runs that overlap, because each indexes all documents. When they do, like when several server processes update the
index, the one that started last wins, and an earlier one that it overtakes resolves without switching the alias to its
own documents.

`metadata` is stored with the new collection, in addition to that of the definition. With the revision of the content, an
app can skip indexing when nothing changed. `collections.retrieve()` also accepts the alias, and needs a key with the
action `collections:get` for it:

```ts
const info = await indexClient.collections.retrieve(lettersCollection.name);

if (info?.metadata.revision !== revision) {
	await indexDocuments(lettersCollection, letters, { client: indexClient, metadata: { revision } });
}
```

When the alias already points to a collection that something else created, like a previous indexing script, that
collection is kept, unless `deletePreviousCollection` is set. The first run then deletes it after switching the alias, and
the index key also needs the action `aliases:get`, and access to that collection. When that collection was already
deleted, the run repairs the alias, but the key also needs the action `collections:get` for its name.

Options of a field that the client does not support yet go in `additionalOptions`, like `{ num_dim: 256 }` for a vector.

`client.collection(lettersCollection).export()` of the index client reads documents as they are iterated with
`for await`, so that they don't need to fit into memory. `Array.fromAsync()` returns them as an array. It accepts a
`filterBy` like searches.

The index API key needs the actions `collections:list`, `collections:create`, `collections:delete`, `documents:import`,
`documents:create` and `aliases:upsert`, for the collections `letters(_[0-9]+)?`. Typesense does not limit aliases to
collections, so an index key can switch any alias on the server. Keep it as safe as an admin key.

An app and its collection usually change at different times, so add fields and index before deploying code that uses them,
and remove fields after deploying code that no longer does.

### Updating a part of a collection

`indexDocuments()` replaces all documents. When several sources write to one collection, `syncDocuments()` replaces only
those of one source, in place:

```ts
const { importedCount, deletedCount } = await syncDocuments(pagesCollection, pages, {
	client: indexClient,
	filterBy: (f) => f.eq("source", "website"),
});
```

It imports the documents, and then deletes the others that match the filter, so all documents of the run must match it
too. It fails without documents, unless `allowEmpty` is set, and deletes nothing when the import fails. Runs with the same
filter must not overlap. The API key needs the actions `documents:import`, `documents:export` and `documents:delete`.

One document that doesn't match the schema keeps its batch, and all later ones, from being imported. With
`onInvalidDocument`, an option of `import()`, and of `syncDocuments()` in `importOptions`, it is left out and reported
instead, and `syncDocuments()` keeps its previous version.

For single documents, `client.collection(pagesCollection)` has `upsert()`, `delete()`, which returns whether the document
existed, `deleteByIds()` for any number of IDs, and `deleteByFilter()`, whose filter should be short, because it is sent
in the URL. Unlike in the official client, `import()` without documents does not throw, but returns a `count` of 0, so
check it before deleting others.

The index client retries requests that can be repeated twice, after network errors and statuses like 503: those that
read, `upsert()`, `import()` with `action: "upsert"`, deleting documents, and switching an alias. `retries` and
`attemptTimeout` are options of the client. Others, like `import()` with the default action `create`, which
`indexDocuments()` uses, are sent once.

### Collections without an alias

For a collection with a fixed name, like one that another application writes to, and an app only creates for development
and tests, the index client has two helpers. Both also need the action `collections:get`:

```ts
/** Keeps a collection or alias that exists, also when its fields differ, which `collections.verify()` tells. */
await indexClient.collections.create(lettersCollection, { ifNotExists: true });

/** Deletes the collection with its documents, if it exists, and creates it again. Throws for an alias. */
await indexClient.collections.reset(lettersCollection);
```

`collections.delete()` throws a `CollectionNotFoundError` for a collection that does not exist. Typesense also accepts the
name of an alias, and then deletes the collection behind it.

### Collections that are indexed elsewhere

A definition can also describe a collection that something else indexes, only to search it. Two things help when they may
not match:

- `collections.verify()` of the index client returns the fields that differ on the server, like a facet that is not one
  there, for a check in CI. It needs the action `collections:get`:

  ```ts
  const differences = await indexClient.collections.verify(lettersCollection);
  // [{ field: "year", option: "facet", expected: true, actual: false }]
  ```

- `onInvalidDocument`, an option of the search client, of each search, and of `export()`, leaves out documents that don't
  match the document schema, and reports them, rather than throwing a `ValidationError` for all results. `found` still
  counts them. `getDocument()` always throws:

  ```ts
  const client = createTypesenseSearchClient({
  	url,
  	apiKey,
  	onInvalidDocument: ({ collection, id, error }) => {
  		console.error(`Invalid document ${id} in ${collection}`, error.issues);
  	},
  });
  ```

  It also helps when an app and its collection change at different times, like a preview deployment that shares the
  collection of production.

## Searching

Typesense weighs the fields of `queryBy` by their order, unless they have a `weight`. Entries can be objects with
options for their field, like `{ field: "body", prefix: false, typos: 1 }`. Options like `prioritizeTokenPosition` and
`textMatchType` change the ranking, and `dropTokensThreshold: 0` only finds documents with all words of the query.

Results have `found`, `page`, `perPage` and `totalPages` for a pagination.

Documents without a value for a field of `sortBy` are sorted last, except for a string in `desc` order, where they are
first. `{ field: "year", order: "desc", missingValues: "first" }` changes that.

`createFilter(lettersCollection, (f) => f.eq("kind", "letter"))` creates a filter outside of a request, like to store it
with the results. Pass it to a request with `filterBy: () => filter`.

`additionalParams` sends params that the client does not support yet. It throws for one that the client sets itself, like
`sort_by` together with `sortBy`.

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
the most frequent ones, after the others, and those that no document has, with a count of 0. It leaves out a selected
value that is only written differently from a counted one, like "NEWS" for "news", which Typesense treats as the same. With
`addSelectedValues: false`, it only returns values that documents have, like when selected values come from a URL.
`facetQuery` filters the values of a string facet by what users type, like
a search box for a facet with many values, and counts them like the facet.

`searchAll()` returns the hits of all pages, like to download the results of a search, and requests each page when the
iteration needs it. `getFacetFilter()` returns the filter of `facetedSearch()` for the same facets:

```ts
const facets = {
	year: { ranges: { old: { lt: 1900 }, new: { gte: 1900 } }, selected: ["new"] },
} as const satisfies FacetsOf<typeof lettersCollection.fields>;

for await (const { document } of client.collection(lettersCollection).searchAll({
	q,
	queryBy: ["title"],
	filterBy: () => getFacetFilter(lettersCollection, facets),
})) {
	// ...
}
```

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

To accept any string in filters, like from a URL, but still validate documents, define the field as a string that is
checked in a pipe. A value that is not an option then matches nothing, rather than being dropped, which would show
unfiltered results. The field is still indexed as `string`, but facet values and the documents to index are then typed as
`string` too:

```ts
kind: v.pipe(v.string(), v.picklist(["letter", "postcard"])),
```

Search on the server when possible, so that the search key stays secret. `createTypesenseSearchClient()` also works in the
browser, like for suggestions while typing, but its key is then public, so create a separate one that can only search the
alias. Pass `{ signal }` as the last argument of a search to
abort it, like when a newer search replaces it.

Searches from a browser on another origin are preceded by a CORS preflight request, because the API key is sent in a
header. Typesense needs `enable-cors`, and a proxy in front of it must let `OPTIONS` requests through, and the headers
`content-type` and `x-typesense-api-key`.

Searches time out after 10 seconds, including two retries after network errors and statuses like 503. `timeout`, `retries`
and `attemptTimeout`, all but `retries` in milliseconds, are options of the client, and of each search in its last
argument. A request that hangs uses up the whole `timeout`, unless `attemptTimeout` limits each attempt, so that it is
retried:

```ts
const client = createTypesenseSearchClient({ url, apiKey, attemptTimeout: 3000 });

await client.collection(lettersCollection).search(params, { retries: 0, signal });
```

### Caching

The clients don't cache anything, unlike the official one with `cacheSearchResultsForSeconds`. Prefer the cache of your
framework around the function that searches, which also saves validating the results.

Otherwise, pass a custom `fetch`, which clients call with a URL as a string, and options with `method`, `headers`, `body`
and `signal`. Searches are `GET` or `POST` requests, so the key of a cache needs the `body`:

```ts
const maxAge = 60_000;
const maxEntries = 500;
const cache = new Map<string, { body: string; expires: number }>();

const client = createTypesenseSearchClient({
	url,
	apiKey,
	async fetch(input, init) {
		const key = JSON.stringify([input, init?.body]);
		const cached = cache.get(key);

		if (cached != null && cached.expires > Date.now()) {
			return new Response(cached.body);
		}

		const response = await fetch(input, init);

		if (!response.ok) {
			return response;
		}

		const body = await response.text();
		cache.delete(key);
		cache.set(key, { body, expires: Date.now() + maxAge });

		if (cache.size > maxEntries) {
			cache.delete(cache.keys().next().value!);
		}

		return new Response(body);
	},
});
```

Only use such a `fetch` for a search client, with a cache for each API key. Typesense responds to a failed search of
`multiSearch()` and `facetedSearch()` with status 200, so its error is cached too. Typesense also has a cache on the
server, with `additionalParams: { use_cache: true }`.

## Errors

Clients throw a `CollectionNotFoundError`, like before the first indexing, a `TypesenseConflictError` when creating
something that exists, or a `TypesenseImportError` with the documents that failed. A `FilterValueError`
is for a value that Typesense cannot filter by, like one with a backtick, or the ID `*`, which would match all documents, so handle it when filtering by user input.
Selected facet values don't throw: they match without the backtick, which Typesense ignores in strings, and blank ones match
nothing. `getDocument()` returns `null` for such an ID. A
`FieldSchemaError` is a bug in the definition of a collection. Other failed requests throw a subclass of `RequestError`, like `HttpError`, whose message includes that of Typesense,
`TimeoutError`, or `ValidationError` for a document in a result that doesn't match the document schema, and `isServiceUnavailableError()` tells whether retrying later may succeed.

## Related records

Typesense can join collections with references, but they point to the collection behind an alias when documents are
indexed, so switching the alias of a referenced collection breaks joins until the referencing collection is indexed
again. The client doesn't support them, so there is no option to include fields of joined documents. For a collection that
already has a reference, `f.raw("$works(id:*)")` filters by it, but the document schema removes the joined documents
that Typesense then adds to the results. Instead:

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

## Coding agents

[`AGENTS.md`](./AGENTS.md) has examples, pitfalls and gaps for coding agents. They don't look for it in `node_modules`
themselves, so add this to the `AGENTS.md` or `CLAUDE.md` of your project:

```md
Before using `@acdh-oeaw/typesense-lib`, read `node_modules/@acdh-oeaw/typesense-lib/AGENTS.md`.
```
