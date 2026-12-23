---
"@acdh-oeaw/typesense-lib": minor
---

Bind the name of a collection to its definition, so that a search cannot use the definition of another collection.

- `defineCollection()` needs a `name`. `client.collection(letters).search(params)` replaces
  `client.search(letters, "letters", params)`, also for the other searches of a collection, and for the documents of the
  index client, like `client.collection(letters).import(documents)`. A `name` option replaces that of the definition.
- `defineSearch(letters, params)`, `indexDocuments(letters, documents, options)` and `collections.create(letters)` also
  use the name of the definition, or their `name` option.
- `export()` returns an async iterable, which reads documents as they are iterated. Its `timeout` limits the wait for each
  part of the response. Use `Array.fromAsync()` for an array.
- `additionalOptions` of a field are options of Typesense that the client does not support yet.
