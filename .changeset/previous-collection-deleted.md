---
"@acdh-oeaw/typesense-lib": patch
---

`indexDocuments()` with `deletePreviousCollection` no longer fails when the alias points to a collection that does not
exist anymore. The API key needs the action `collections:get` for that. Fakes of its client need `collections.retrieve`.
