# @acdh-oeaw/typesense-lib

## 0.3.1

### Patch Changes

- [#51](https://github.com/acdh-oeaw/typesense-lib/pull/51) [`ec5ba61`](https://github.com/acdh-oeaw/typesense-lib/commit/ec5ba610af96a947b3368f91d2139e746f8bc0b5) Thanks [@stefanprobst](https://github.com/stefanprobst)! - `indexDocuments()` with `deletePreviousCollection` no longer fails when the alias points to a collection that does not
  exist anymore. The API key needs the action `collections:get` for that. Fakes of its client need `collections.retrieve`.

## 0.3.0

### Minor Changes

- [#48](https://github.com/acdh-oeaw/typesense-lib/pull/48) [`cb8a0f9`](https://github.com/acdh-oeaw/typesense-lib/commit/cb8a0f9e53f62f76e743d37dbe311182fc6f0026) Thanks [@stefanprobst](https://github.com/stefanprobst)! - Improvements for apps that update a collection in place:

  - Add `syncDocuments()`, which replaces only the documents that match a filter, like those of one of several sources.
  - The index client retries reads, and writes that can be repeated, twice by default. Add the options `retries` and `attemptTimeout`.
  - Add `onInvalidDocument` for `import()`, which leaves out invalid documents, rather than throwing for their batch.
  - Add `deleteByIds()`, for any number of IDs.
  - `delete()` returns whether the document existed, rather than throwing an `HttpError` when it is gone. Fakes need to return a boolean.
  - Filters by the ID `*` throw a `FilterValueError`, because Typesense matches all documents by it, so `deleteByFilter()` would have deleted all of them. `getDocument("*")` returns `null`, rather than any document.
  - `delete()` of the document IDs `.` and `..` no longer sends a request for another path, like that of the collection.
  - Add `createFilter()`, for a filter outside of a request.
  - `includeFields` and `excludeFields` work for a document schema that is a union.

- [#45](https://github.com/acdh-oeaw/typesense-lib/pull/45) [`8fa4f82`](https://github.com/acdh-oeaw/typesense-lib/commit/8fa4f82f358dbb1c1cad9e65a00982222c59f3fb) Thanks [@stefanprobst](https://github.com/stefanprobst)! - More improvements from migrating the first apps:

  - `indexDocuments()` no longer leaves the alias on a deleted collection when runs overlap. The run that started last wins, and an earlier one that it overtakes resolves. Fakes of its client need a `list()` that returns the created collections.
  - `indexDocuments()` ignores previous collections that something else has deleted, and accepts `metadata` of the run.
  - `collections.delete()` throws a `CollectionNotFoundError` for a missing collection, rather than an `HttpError`.
  - Add `ifNotExists` for `collections.create()`, and `collections.reset()`.
  - Results have `null` again for indexed fields like `v.nullable()`, which Typesense removes, rather than throwing a `ValidationError`.
  - `facetedSearch()` no longer adds selected values that are only written differently from a counted one, which counted documents twice.
  - Add `addSelectedValues` for `facetedSearch()`. `false` only returns values that documents have.
  - Add `missingValues` for `sortBy`, for where documents without a value are sorted.
  - `additionalParams` throws for params that the client sets itself, rather than ignoring them.
  - Add `perPage` and `totalPages` to the results of searches.
  - The message of `HttpError` includes that of Typesense.
  - Rolldown, Rollup and webpack remove collection definitions that are not used, and all bundlers more of the library, which is now built as several files.
  - Document caching, metadata, browser bundles, and clusters with several nodes.

## 0.2.0

### Minor Changes

- [#25](https://github.com/acdh-oeaw/typesense-lib/pull/25) [`86dc306`](https://github.com/acdh-oeaw/typesense-lib/commit/86dc306fd85da26b3933a8ac07fabd2446a28cf1) Thanks [@stefanprobst](https://github.com/stefanprobst)! - Improvements from migrating the first apps:

  - Add `searchAll()`, which returns the hits of all pages, and `filterBy` for `export()`.
  - Add `getFacetFilter()`, which returns the filter of `facetedSearch()` for other searches.
  - Add `onInvalidDocument`, which leaves out and reports documents that don't match the document schema, rather than throwing.
  - Add `collections.verify()`, which compares the fields of a definition with those on the server.
  - Add `retries` and `attemptTimeout` for searches. They, `timeout` and `onInvalidDocument` are options of the search client, and of each search.
  - Add `deletePreviousCollection` for `indexDocuments()`, for an alias that points to a collection that something else created. Fakes of its client need `aliases.retrieve`.
  - Export the types `DefinedSearchRequest` and `ResultOf`, for helpers around `multiSearch()`.
  - `facetedSearch()` no longer throws for selected values with a backtick, which match without it, and for blank ones, which match nothing.
  - `facetedSearch()` sends no further request for selected values that no document has, when all values of the facet were returned.
  - `getDocument()` returns `null` for an ID with a backtick, or a blank one, rather than throwing.
  - `multiSearch()` returns an empty list without searches, rather than sending a request that fails.

## 0.1.0

### Minor Changes

- [#4](https://github.com/acdh-oeaw/typesense-lib/pull/4) [`a044e02`](https://github.com/acdh-oeaw/typesense-lib/commit/a044e02d9b6dfec811864bd2792dd6d716ef48f5) Thanks [@stefanprobst](https://github.com/stefanprobst)! - Add a typed Typesense client, with collections defined by Valibot schemas, and separate clients for searching, indexing and administration.
