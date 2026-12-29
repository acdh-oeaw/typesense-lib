---
"@acdh-oeaw/typesense-lib": minor
---

Improvements for apps that update a collection in place:

- Add `syncDocuments()`, which replaces only the documents that match a filter, like those of one of several sources.
- The index client retries reads, and writes that can be repeated, twice by default. Add the options `retries` and `attemptTimeout`.
- Add `onInvalidDocument` for `import()`, which leaves out invalid documents, rather than throwing for their batch.
- Add `deleteByIds()`, for any number of IDs.
- `delete()` returns whether the document existed, rather than throwing an `HttpError` when it is gone. Fakes need to return a boolean.
- Filters by the ID `*` throw a `FilterValueError`, because Typesense matches all documents by it, so `deleteByFilter()` would have deleted all of them. `getDocument("*")` returns `null`, rather than any document.
- `delete()` of the document IDs `.` and `..` no longer sends a request for another path, like that of the collection.
- Add `createFilter()`, for a filter outside of a request.
- `includeFields` and `excludeFields` work for a document schema that is a union.
