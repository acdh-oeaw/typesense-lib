---
"@acdh-oeaw/typesense-lib": minor
---

Reject data that would break searches later, and send long searches.

- Documents are validated with the document schema before they are indexed, and throw a `TypesenseImportError`.
- Number fields need a `type`, unless their schema has `v.integer()` or `v.safeInteger()`, also in nested pipes. They
  were indexed as `float` before, which loses the precision of values like timestamps.
- `indexDocuments()` fails without documents, unless `allowEmpty` is set, and only deletes collections that it created,
  which it marks in their metadata. Delete collections of earlier versions by hand once.
- Searches that are too long for a URL, like with a filter by many IDs, are sent as a multi search.
