---
"@acdh-oeaw/typesense-lib": minor
---

Reject more mistakes with types, and index more schemas.

- Filters, selected facet values, facet counts and group keys have the values of the document schema, like the options of
  a `v.picklist()`, rather than any string. Check user input before filtering by it, like with `v.is()`.
- `multiSearch()` and `unionSearch()` only accept searches of `defineSearch()`, which checks their fields.
- `defaultSortingField` must be a field that all documents have, like Typesense requires.
- `includeFields` and `excludeFields` cannot be combined.
- Unions, variants, and picklists of numbers can be indexed, when all their values have the same type.
