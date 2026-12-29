import { describe, expect, test } from "bun:test";

import * as v from "valibot";

import { defineCollection, FieldSchemaError, getCollectionSchema } from "./collection.ts";

const documentSchema = v.object({
	id: v.string(),
	title: v.string(),
	kind: v.picklist(["letter", "postcard"]),
	tags: v.array(v.string()),
	year: v.optional(v.pipe(v.number(), v.integer())),
	rating: v.number(),
	isPublished: v.boolean(),
	location: v.nullish(v.tuple([v.number(), v.number()])),
	meta: v.object({ subtitle: v.string() }),
	persons: v.array(v.object({ name: v.string(), hobbies: v.array(v.string()), age: v.number() })),
	/** Stored, but not indexed, so its schema can be anything. */
	thumbnail: v.union([v.string(), v.null()]),
});

const collection = defineCollection({
	name: "letters",
	documentSchema,
	fields: {
		title: { sort: true, locale: "de" },
		kind: { facet: true },
		tags: { facet: true },
		year: { type: "int32" },
		rating: { sort: false, type: "float" },
		isPublished: {},
		location: {},
		"meta.subtitle": {},
		"persons.name": { facet: true },
		"persons.hobbies": {},
		"persons.age": { type: "float" },
	},
	defaultSortingField: "isPublished",
	tokenSeparators: ["-"],
	synonymSets: ["places"],
	metadata: { description: "Letters" },
});

describe("getCollectionSchema", () => {
	test("derives the type of each field from the document schema", () => {
		expect(getCollectionSchema("letters_1", collection)).toStrictEqual({
			name: "letters_1",
			fields: [
				{ name: "title", type: "string", sort: true, locale: "de" },
				{ name: "kind", type: "string", facet: true },
				{ name: "tags", type: "string[]", facet: true },
				{ name: "year", type: "int32", optional: true },
				{ name: "rating", type: "float", sort: false },
				{ name: "isPublished", type: "bool" },
				{ name: "location", type: "geopoint", optional: true },
				{ name: "meta.subtitle", type: "string" },
				/** Optional, because Typesense rejects documents with an empty array otherwise. */
				{ name: "persons.name", type: "string[]", optional: true, facet: true },
				{ name: "persons.hobbies", type: "string[]", optional: true },
				{ name: "persons.age", type: "float[]", optional: true },
			],
			enable_nested_fields: true,
			default_sorting_field: "isPublished",
			token_separators: ["-"],
			symbols_to_index: undefined,
			synonym_sets: ["places"],
			metadata: { description: "Letters" },
		});
	});

	test("uses `int64` for integers, and doesn't index nested fields without nested paths", () => {
		const flat = defineCollection({
			name: "documents",
			documentSchema: v.object({ id: v.string(), year: v.pipe(v.number(), v.integer()) }),
			fields: { year: {} },
		});

		expect(getCollectionSchema("flat", flat)).toMatchObject({
			fields: [{ name: "year", type: "int64" }],
		});
		expect(getCollectionSchema("flat", flat)).not.toHaveProperty("enable_nested_fields");
	});

	test("finds integers in nested pipes, and safe integers", () => {
		const integer = v.pipe(v.number(), v.integer());
		const { fields } = defineCollection({
			name: "documents",
			documentSchema: v.object({
				id: v.string(),
				nested: v.pipe(integer, v.minValue(0)),
				safe: v.pipe(v.number(), v.safeInteger()),
				branded: v.pipe(v.number(), v.brand("Year"), v.integer()),
				list: v.array(integer),
			}),
			fields: { nested: {}, safe: {}, branded: {}, list: {} },
		});

		expect(Object.values(fields).map(({ type }) => type)).toStrictEqual([
			"int64",
			"int64",
			"int64",
			"int64[]",
		]);
	});

	test("rejects numbers without a type that may not be integers, rather than losing precision", () => {
		expect(() =>
			defineCollection({
				name: "documents",
				documentSchema: v.object({ id: v.string(), createdAt: v.number() }),
				fields: { createdAt: {} },
			}),
		).toThrow(FieldSchemaError);

		/** Only the output is an integer, but Typesense stores the input. */
		expect(() =>
			defineCollection({
				name: "documents",
				documentSchema: v.object({
					id: v.string(),
					value: v.pipe(v.number(), v.transform(Math.round), v.integer()),
				}),
				fields: { value: {} },
			}),
		).toThrow(FieldSchemaError);
	});

	test("rejects fields with a schema that Typesense cannot index", () => {
		expect(() =>
			defineCollection({
				name: "documents",
				documentSchema: v.object({ id: v.string(), value: v.union([v.string(), v.number()]) }),
				// @ts-expect-error -- also rejected by the types
				fields: { value: {} },
			}),
		).toThrow(FieldSchemaError);
	});
});

test("sends additional options, which cannot replace those that types depend on", () => {
	const { fields } = getCollectionSchema(
		"vectors",
		defineCollection({
			name: "vectors",
			documentSchema: v.object({ id: v.string(), embedding: v.array(v.number()) }),
			fields: {
				embedding: { type: "float", additionalOptions: { num_dim: 3, type: "string", name: "x" } },
			},
		}),
	);

	expect(fields).toStrictEqual([{ num_dim: 3, name: "embedding", type: "float[]" }]);
});

test("indexes a string whose pipe validates the options of a picklist", () => {
	const { fields } = defineCollection({
		name: "letters",
		documentSchema: v.object({
			id: v.string(),
			kind: v.pipe(v.string(), v.picklist(["letter", "postcard"])),
		}),
		fields: { kind: { facet: true } },
	});

	expect(fields.kind.type).toBe("string");
});

describe("unions", () => {
	test("indexes unions of values of the same type", () => {
		const { fields } = defineCollection({
			name: "documents",
			documentSchema: v.object({
				id: v.string(),
				kind: v.union([v.literal("letter"), v.literal("postcard")]),
				rating: v.picklist([1, 2, 3]),
				score: v.union([v.literal(0.5), v.literal(1)]),
				note: v.union([v.string(), v.null()]),
				isPublished: v.literal(true),
				tags: v.optional(v.array(v.union([v.picklist(["a", "b"]), v.literal("c")]))),
			}),
			fields: {
				kind: {},
				rating: {},
				score: { type: "float" },
				note: {},
				isPublished: {},
				tags: {},
			},
		});

		expect(
			Object.entries(fields).map(([path, { type, optional }]) => [path, type, optional]),
		).toStrictEqual([
			["kind", "string", false],
			["rating", "int64", false],
			["score", "float", false],
			["note", "string", true],
			["isPublished", "bool", false],
			["tags", "string[]", true],
		]);
	});

	test("indexes fields of a union of objects, which are optional when some objects don't have them", () => {
		const { fields } = defineCollection({
			name: "documents",
			documentSchema: v.object({
				id: v.string(),
				source: v.variant("type", [
					v.object({ type: v.literal("archive"), name: v.string(), shelf: v.string() }),
					v.object({ type: v.literal("web"), name: v.string() }),
				]),
			}),
			fields: { "source.type": {}, "source.name": {}, "source.shelf": {} },
		});

		expect(Object.values(fields).map(({ type, optional }) => [type, optional])).toStrictEqual([
			["string", false],
			["string", false],
			["string", true],
		]);
	});

	test("rejects values of different types, and values that are only sometimes in an array", () => {
		expect(() =>
			defineCollection({
				name: "documents",
				documentSchema: v.object({ id: v.string(), value: v.picklist(["a", 1]) }),
				// @ts-expect-error -- also rejected by the types
				fields: { value: {} },
			}),
		).toThrow(FieldSchemaError);

		expect(() =>
			defineCollection({
				name: "documents",
				documentSchema: v.object({
					id: v.string(),
					value: v.union([v.string(), v.array(v.string())]),
				}),
				// @ts-expect-error -- also rejected by the types
				fields: { value: {} },
			}),
		).toThrow(FieldSchemaError);
	});
});

test("rejects an optional default sorting field, like Typesense", () => {
	expect(() =>
		defineCollection({
			name: "documents",
			documentSchema: v.object({
				id: v.string(),
				year: v.optional(v.pipe(v.number(), v.integer())),
			}),
			fields: { year: {} },
			// @ts-expect-error -- also rejected by the types
			defaultSortingField: "year",
		}),
	).toThrow(FieldSchemaError);
});

describe("field lists", () => {
	test("lists the fields of each kind", () => {
		expect(collection.queryFields).toStrictEqual([
			"title",
			"kind",
			"tags",
			"meta.subtitle",
			"persons.name",
			"persons.hobbies",
		]);
		expect(collection.facetFields).toStrictEqual(["kind", "tags", "persons.name"]);
		/** Not strings without `sort`, numbers with `sort: false`, or fields in arrays. */
		expect(collection.sortFields).toStrictEqual(["title", "year", "isPublished"]);
		expect(collection.filterFields).not.toContain("location");
	});
});
