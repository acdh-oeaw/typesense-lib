---
"@acdh-oeaw/typesense-lib": minor
---

Improvements from migrating the first apps:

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
