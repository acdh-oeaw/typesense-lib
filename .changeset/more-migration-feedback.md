---
"@acdh-oeaw/typesense-lib": minor
---

More improvements from migrating the first apps:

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
