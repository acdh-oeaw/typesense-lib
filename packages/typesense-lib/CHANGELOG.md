# @acdh-oeaw/typesense-lib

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
