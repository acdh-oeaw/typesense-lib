---
"@acdh-oeaw/typesense-lib": minor
---

Make requests more reliable.

- The path of the `url` is kept, like for a server behind a proxy at `/typesense`.
- Documents in results that don't match the document schema throw a `ValidationError`, rather than the `ValiError` of
  Valibot, which is its `cause`.
- A search that fails in a multi or union search throws an `HttpError` with its status, like other searches.
- `includeFields` and `excludeFields` work with a document schema that has checks in a pipe.
- `facetedSearch()` counts any number of selected values, rather than failing for more than 50 infrequent ones.
- All kinds of searches are retried, not only `search()` and `groupedSearch()`.
- Searches, imports and exports take a `timeout`, and `indexDocuments()` takes `importOptions`.
