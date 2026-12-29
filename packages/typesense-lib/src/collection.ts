import * as v from "valibot";

/** Latitude and longitude, which a tuple of two numbers in the document schema is indexed as. */
export type Geopoint = readonly [number, number];

type NumberType = "float" | "int32" | "int64";

export type FieldType =
	| "string"
	| "string[]"
	| NumberType
	| `${NumberType}[]`
	| "bool"
	| "bool[]"
	| "geopoint"
	| "geopoint[]";

interface BaseFieldOptions {
	/** Counts the values of the field in search results. */
	facet?: boolean | undefined;
	/**
	 * Options of Typesense that the client does not support yet, like `num_dim` for a vector. They cannot replace the name,
	 * the type, or options that the client supports, which types depend on.
	 *
	 * @see {@link https://typesense.org/docs/latest/api/collections.html#field-parameters}
	 */
	additionalOptions?: Readonly<Record<string, unknown>> | undefined;
}

interface StringFieldOptions extends BaseFieldOptions {
	/** Matches a query anywhere in a word, not only at its start, which needs more memory. */
	infix?: boolean | undefined;
	/**
	 * Language of the values, for languages that need their own tokenizer, like Japanese.
	 *
	 * @see {@link https://typesense.org/docs/latest/api/collections.html#field-parameters}
	 */
	locale?: string | undefined;
	/** Matches other forms of the same word, like "cities" for "city". */
	stem?: boolean | undefined;
}

interface NumberFieldOptions extends BaseFieldOptions {
	/**
	 * The default is `int64` for a schema with `v.integer()` or `v.safeInteger()`. Other numbers need a type, because
	 * `float` only has 32 bits, which is not enough for values like timestamps in milliseconds.
	 */
	type?: NumberType | undefined;
}

interface StringSortOptions {
	/** Allows sorting by the field, which is the default for numbers, but not for strings. */
	sort?: boolean | undefined;
}

interface NumberSortOptions {
	/** `false` saves memory for numbers that are never sorted by. */
	sort?: boolean | undefined;
}

/** Fields in arrays, also in arrays of objects, cannot be sorted by. */
type FieldOptionsOf<TType extends FieldType> = TType extends "string"
	? StringFieldOptions & StringSortOptions
	: TType extends "string[]"
		? StringFieldOptions
		: TType extends NumberType
			? NumberFieldOptions & NumberSortOptions
			: TType extends `${NumberType}[]`
				? NumberFieldOptions
				: TType extends "bool"
					? BaseFieldOptions & NumberSortOptions
					: BaseFieldOptions;

/** The options of all field types, which the options of each type are a subset of. */
export type FieldOptions = StringFieldOptions & NumberFieldOptions & { sort?: boolean | undefined };

export interface Field<
	TType extends FieldType = FieldType,
	TOptions extends FieldOptions = FieldOptions,
	TValue = unknown,
> {
	/** At runtime, the exact type, like `int32`, which types only know as a number type. */
	type: TType;
	/** Documents may leave out the field, also when it is in an array of objects, which may be empty. */
	optional: boolean;
	options: TOptions;
	/** Only in types: the values that documents store, like the options of a picklist, or those of the items of an array. */
	readonly "~value"?: TValue;
}

/** The values of a field, like the options of a picklist. */
export type ValueOfField<TField> = TField extends { readonly "~value"?: infer TValue }
	? TValue
	: never;

export type Fields = Record<string, Field>;

/** The documents of every collection have an `id`, which Typesense indexes itself. */
export type DocumentSchema = v.GenericSchema<{ id: string }, { id: string }>;

type Join<TPrefix extends string, TKey extends string> = TPrefix extends ""
	? TKey
	: `${TPrefix}.${TKey}`;

interface Leaf<
	TPath extends string,
	TValue,
	TIsArray extends boolean,
	TIsOptional extends boolean = boolean,
> {
	path: TPath;
	value: TValue;
	isArray: TIsArray;
	isOptional: TIsOptional;
}

type IsOptionalKey<T, TKey extends keyof T> =
	Record<never, never> extends Pick<T, TKey>
		? true
		: null extends T[TKey]
			? true
			: undefined extends T[TKey]
				? true
				: false;

/** The paths that Typesense can index, through objects and arrays of objects, with the scalar value at each path. */
type LeavesOf<
	T,
	TPrefix extends string,
	TIsArray extends boolean,
	TIsOptional extends boolean,
> = T extends Geopoint
	? Leaf<TPrefix, Geopoint, TIsArray, TIsOptional>
	: T extends ReadonlyArray<infer TItem>
		? LeavesOf<NonNullable<TItem>, TPrefix, true, TIsOptional>
		: T extends string | number | boolean
			? Leaf<TPrefix, T, TIsArray, TIsOptional>
			: T extends object
				? {
						[K in keyof T & string]-?: LeavesOf<
							NonNullable<T[K]>,
							Join<TPrefix, K>,
							TIsArray,
							TIsOptional extends true ? true : IsOptionalKey<T, K>
						>;
					}[keyof T & string]
				: never;

type LeavesOfSchema<TSchema extends DocumentSchema> = Exclude<
	LeavesOf<v.InferInput<TSchema>, "", false, false>,
	{ path: "id" }
>;

/** Fields that documents may leave out. */
type OptionalPath<TSchema extends DocumentSchema> = Extract<
	LeavesOfSchema<TSchema>,
	{ isOptional: true }
>["path"];

/** `never` for a value that is only sometimes in an array, which Typesense cannot index. */
type WithArray<TType extends string, TIsArray extends boolean> = [TIsArray] extends [true]
	? `${TType}[]`
	: [TIsArray] extends [false]
		? TType
		: never;

type FieldTypeOf<TLeaf extends Leaf<string, unknown, boolean>> = [TLeaf["value"]] extends [Geopoint]
	? WithArray<"geopoint", TLeaf["isArray"]>
	: [TLeaf["value"]] extends [string]
		? WithArray<"string", TLeaf["isArray"]>
		: [TLeaf["value"]] extends [number]
			? WithArray<NumberType, TLeaf["isArray"]>
			: [TLeaf["value"]] extends [boolean]
				? WithArray<"bool", TLeaf["isArray"]>
				: never;

/** The type of the field at a path of the document schema. */
export type FieldTypeAt<TSchema extends DocumentSchema, TPath extends string> = FieldTypeOf<
	Extract<LeavesOfSchema<TSchema>, { path: TPath }>
>;

/** The values of the field at a path of the document schema, or of its items. */
type FieldValueAt<TSchema extends DocumentSchema, TPath extends string> = Extract<
	LeavesOfSchema<TSchema>,
	{ path: TPath }
>["value"];

/** The fields to index, by their path in the document schema. Documents keep all other fields, without indexing them. */
export type FieldsOptions<TSchema extends DocumentSchema> = {
	[TPath in LeavesOfSchema<TSchema>["path"]]?: FieldOptionsOf<FieldTypeAt<TSchema, TPath>>;
};

type IsSortable<TField extends Field> =
	TField extends Field<"string">
		? TField["options"] extends { sort: true }
			? true
			: false
		: TField extends Field<NumberType | "bool">
			? TField["options"] extends { sort: false }
				? false
				: true
			: false;

type KeysWhere<TFields extends Fields, TCondition extends Field> = {
	[K in keyof TFields & string]: TFields[K] extends TCondition ? K : never;
}[keyof TFields & string];

/** Fields that a query can search. */
export type QueryField<TFields extends Fields> = KeysWhere<TFields, Field<"string" | "string[]">>;

/** String fields with `infix: true`, which queries can match in the middle of a word. */
export type InfixField<TFields extends Fields> = KeysWhere<
	TFields,
	Field<"string" | "string[]", { infix: true }>
>;

export type FacetField<TFields extends Fields> = KeysWhere<
	TFields,
	Field<FieldType, { facet: true }>
>;

export type SortField<TFields extends Fields> = {
	[K in keyof TFields & string]: IsSortable<TFields[K]> extends true ? K : never;
}[keyof TFields & string];

export type GeopointField<TFields extends Fields> = KeysWhere<
	TFields,
	Field<"geopoint" | "geopoint[]">
>;

export type StringField<TFields extends Fields> = KeysWhere<TFields, Field<"string" | "string[]">>;

export type NumberField<TFields extends Fields> = KeysWhere<
	TFields,
	Field<NumberType | `${NumberType}[]`>
>;

export type BoolField<TFields extends Fields> = KeysWhere<TFields, Field<"bool" | "bool[]">>;

/** Fields that a filter can compare with values, which excludes geopoints, which are filtered by distance. */
export type FilterField<TFields extends Fields> =
	StringField<TFields> | NumberField<TFields> | BoolField<TFields>;

/** Any collection, which clients accept, and every collection of `defineCollection()` is assignable to. */
export type CollectionMetadata = Readonly<Record<string, unknown>>;

export interface Collection {
	/** The name or alias that clients use, unless they are given another one. */
	name: string;
	documentSchema: DocumentSchema;
	fields: Fields;
	queryFields: ReadonlyArray<string>;
	facetFields: ReadonlyArray<string>;
	sortFields: ReadonlyArray<string>;
	filterFields: ReadonlyArray<string>;
	/** Checked against the fields in `defineCollection()`, so here a plain string. */
	defaultSortingField?: string | undefined;
	tokenSeparators?: ReadonlyArray<string> | undefined;
	symbolsToIndex?: ReadonlyArray<string> | undefined;
	synonymSets?: ReadonlyArray<string> | undefined;
	metadata?: CollectionMetadata | undefined;
}

export interface CollectionOf<
	TSchema extends DocumentSchema,
	TFields extends Fields,
> extends Collection {
	/** Types the documents to index, and validates the documents in search results. */
	documentSchema: TSchema;
	fields: TFields;
	/** The fields of each kind, like for the options of a select, or `v.picklist()` in search params. */
	queryFields: ReadonlyArray<QueryField<TFields>>;
	facetFields: ReadonlyArray<FacetField<TFields>>;
	sortFields: ReadonlyArray<SortField<TFields>>;
	filterFields: ReadonlyArray<FilterField<TFields>>;
}

/** What Typesense stores, and the indexing client accepts. */
export type DocumentInputOf<TCollection extends Collection> = v.InferInput<
	TCollection["documentSchema"]
>;

/** What search results contain, after validation, which may transform values, like a date string to a `Date`. */
export type DocumentOf<TCollection extends Collection> = v.InferOutput<
	TCollection["documentSchema"]
>;

/** Top-level fields of the document schema, also those that are not indexed, other than `id`. */
export type TopLevelField<TCollection extends Collection> = Exclude<
	keyof DocumentInputOf<TCollection> & string,
	"id"
>;

/** Top-level fields that hits can include, also `id` alone, like the IDs for a sitemap. */
export type IncludeField<TCollection extends Collection> = keyof DocumentInputOf<TCollection> &
	string;

/** The fields that hits include or exclude, which the type of their documents picks or omits. */
export type FieldSelection<TExclude extends string, TInclude extends string> = [TInclude] extends [
	never,
]
	? [TExclude] extends [never]
		? never
		: { exclude: TExclude }
	: { include: TInclude };

export type HitDocument<TCollection extends Collection, TSelect> = [TSelect] extends [never]
	? DocumentOf<TCollection>
	: TSelect extends { include: infer TInclude extends string }
		? Pick<DocumentOf<TCollection>, Extract<"id" | TInclude, keyof DocumentOf<TCollection>>>
		: TSelect extends { exclude: infer TExclude extends string }
			? Omit<DocumentOf<TCollection>, TExclude>
			: never;

type FieldsOf<TSchema extends DocumentSchema, TOptions extends FieldsOptions<TSchema>> = {
	[TPath in keyof TOptions & string]: Field<
		FieldTypeAt<TSchema, TPath>,
		NonNullable<TOptions[TPath]>,
		FieldValueAt<TSchema, TPath>
	>;
};

export interface CollectionOptions<
	TSchema extends DocumentSchema,
	TOptions extends FieldsOptions<TSchema>,
> {
	/** The name of the collection, or of its alias, like for `indexDocuments()`. */
	name: string;
	documentSchema: TSchema;
	/** Paths that are not in the document schema are rejected, like a misspelled field. */
	fields: TOptions & Record<Exclude<keyof TOptions, LeavesOfSchema<TSchema>["path"]>, never>;
	/**
	 * Sorts results with the same relevance, by default by the order in which documents were indexed. A number or boolean
	 * that all documents have.
	 */
	defaultSortingField?:
		| Exclude<
				SortField<FieldsOf<TSchema, TOptions>>,
				StringField<FieldsOf<TSchema, TOptions>> | OptionalPath<TSchema>
		  >
		| undefined;
	/** Characters that separate words, in addition to spaces, like `-` to find "Baden" in "Baden-Baden". */
	tokenSeparators?: ReadonlyArray<string> | undefined;
	/** Characters that are indexed, rather than removed, like `+` to tell "C" from "C++". */
	symbolsToIndex?: ReadonlyArray<string> | undefined;
	/** Names of the synonym sets that searches use, created with the admin client. */
	synonymSets?: ReadonlyArray<string> | undefined;
	/**
	 * Stored with the collection, like a description, for those who manage the Typesense server. `indexDocuments()` also
	 * accepts metadata of a run, like the revision of the content.
	 */
	metadata?: CollectionMetadata | undefined;
}

export class FieldSchemaError extends Error {
	override readonly name = "FieldSchemaError";
}

/** Schemas and actions in a pipe. A schema that is itself a pipe has its own items. */
interface PipeItem {
	kind: string;
	type: string;
	pipe?: ReadonlyArray<PipeItem>;
}

/** Valibot schemas, which are only read along the paths of indexed fields. */
interface SchemaNode {
	type: string;
	wrapped?: SchemaNode;
	entries?: Record<string, SchemaNode>;
	item?: SchemaNode;
	items?: ReadonlyArray<SchemaNode>;
	options?: ReadonlyArray<unknown> | Record<string, unknown>;
	literal?: unknown;
	pipe?: ReadonlyArray<PipeItem>;
}

const optionalTypes = new Set([
	"exact_optional",
	"nullable",
	"nullish",
	"optional",
	"undefinedable",
]);

const emptyTypes = new Set(["null", "undefined"]);

const unionTypes = new Set(["union", "variant"]);

const objectTypes = new Set(["loose_object", "object", "object_with_rest", "strict_object"]);

const valueTypes = new Set(["picklist", "enum", "literal"]);

interface Unwrapped {
	/** More than one for a union. */
	nodes: Array<SchemaNode>;
	isOptional: boolean;
}

function unwrap(node: SchemaNode): Unwrapped {
	if (optionalTypes.has(node.type) && node.wrapped != null) {
		return { nodes: unwrap(node.wrapped).nodes, isOptional: true };
	}

	if (emptyTypes.has(node.type)) {
		return { nodes: [], isOptional: true };
	}

	if (unionTypes.has(node.type)) {
		return unwrapAll(Object.values(node.options ?? {}) as Array<SchemaNode>);
	}

	return { nodes: [node], isOptional: false };
}

function unwrapAll(nodes: ReadonlyArray<SchemaNode>): Unwrapped {
	const unwrapped = nodes.map(unwrap);

	return {
		nodes: unwrapped.flatMap(({ nodes }) => nodes),
		isOptional: unwrapped.some(({ isOptional }) => isOptional),
	};
}

/** The values of a schema that lists them, or `null`. */
function getValues(node: SchemaNode): Array<unknown> | null {
	if (!valueTypes.has(node.type)) {
		return null;
	}

	return node.type === "literal" ? [node.literal] : Object.values(node.options ?? {});
}

function isGeopoint(node: SchemaNode): boolean {
	return (
		node.type === "tuple" &&
		node.items?.length === 2 &&
		node.items.every((item) => {
			const { nodes } = unwrap(item);

			return nodes.length > 0 && nodes.every(({ type }) => type === "number");
		})
	);
}

/** Like `string`, for a schema whose values all have this type. */
function getKind(node: SchemaNode): string | null {
	if (isGeopoint(node)) {
		return "geopoint";
	}

	const kinds = new Set(getValues(node)?.map((value) => typeof value) ?? [node.type]);

	return kinds.size === 1 ? [...kinds][0]! : null;
}

const integerTypes = new Set(["integer", "safe_integer"]);

/** Valibot also calls these transformations, but they only change the type, not the value. */
const typeOnlyTransformations = new Set(["brand", "flavor", "readonly"]);

function flattenPipe(items: ReadonlyArray<PipeItem> = []): Array<PipeItem> {
	return items.flatMap((item) => (item.pipe != null ? flattenPipe(item.pipe) : [item]));
}

/** Whether the input is an integer, which is what Typesense stores, so checks after a transformation don't count. */
function isInteger(node: SchemaNode): boolean {
	const values = getValues(node);

	if (values != null) {
		return values.every((value) => Number.isInteger(value));
	}

	for (const { kind, type } of flattenPipe(node.pipe)) {
		if (integerTypes.has(type)) {
			return true;
		}

		if (kind === "transformation" && !typeOnlyTransformations.has(type)) {
			return false;
		}
	}

	return false;
}

function getScalarType(
	nodes: ReadonlyArray<SchemaNode>,
	path: string,
	options: FieldOptions,
): string {
	const kinds = new Set(nodes.map(getKind));
	const [kind] = kinds;

	if (kinds.size === 1) {
		if (kind === "string" || kind === "geopoint") {
			return kind;
		}

		if (kind === "boolean") {
			return "bool";
		}

		if (kind === "number") {
			if (options.type != null) {
				return options.type;
			}

			if (nodes.every(isInteger)) {
				return "int64";
			}

			throw new FieldSchemaError(
				`The number field "${path}" needs a \`type\`, or \`v.integer()\` in its schema. \`float\` only has 32 bits, so use \`int64\` for large integers, like timestamps.`,
			);
		}
	}

	throw new FieldSchemaError(
		`Cannot index "${path}" with a schema of type ${nodes.map(({ type }) => `"${type}"`).join(" or ") || "null"}.`,
	);
}

/** The schemas of the items, when the schemas are arrays. */
function getItems(nodes: ReadonlyArray<SchemaNode>, path: string): Unwrapped | null {
	const items = nodes.flatMap(({ type, item }) => (type === "array" && item != null ? [item] : []));

	if (items.length === 0) {
		return null;
	}

	if (items.length < nodes.length) {
		throw new FieldSchemaError(`Cannot index "${path}", which is only sometimes in an array.`);
	}

	return unwrapAll(items);
}

/**
 * Resolves the type of an indexed field from the document schema, by its path through objects and arrays. In a union of
 * objects, the field may only be in some of them.
 */
function resolveField(schema: SchemaNode, path: string, options: FieldOptions): Field {
	let { nodes, isOptional } = unwrap(schema);
	let isArray = false;

	for (const key of path.split(".")) {
		const items = getItems(nodes, path);

		if (items != null) {
			/** Typesense rejects a required field in an array of objects, when the array is empty. */
			isArray = true;
			isOptional = true;
			({ nodes } = items);
		}

		const children = nodes.flatMap((node) => {
			const child = objectTypes.has(node.type) ? node.entries?.[key] : undefined;

			return child != null ? [child] : [];
		});

		if (children.length === 0) {
			throw new FieldSchemaError(`Cannot find "${path}" in the document schema.`);
		}

		const unwrapped = unwrapAll(children);
		isOptional ||= unwrapped.isOptional || children.length < nodes.length;
		({ nodes } = unwrapped);
	}

	const items = getItems(nodes, path);

	if (items != null) {
		isArray = true;
		({ nodes } = items);
	}

	const type = getScalarType(nodes, path, options);

	return { type: (isArray ? `${type}[]` : type) as FieldType, optional: isOptional, options };
}

function isSortable(field: Field): boolean {
	switch (field.type) {
		case "string": {
			return field.options.sort === true;
		}
		case "float":
		case "int32":
		case "int64":
		case "bool": {
			return field.options.sort !== false;
		}
		case "string[]":
		case "float[]":
		case "int32[]":
		case "int64[]":
		case "bool[]":
		case "geopoint":
		case "geopoint[]": {
			return false;
		}
	}
}

function isStringType(type: FieldType): boolean {
	return type === "string" || type === "string[]";
}

/**
 * Defines a collection by the schema of its documents, and the paths of the fields to index, whose Typesense types are
 * derived from the schema. Searches use it for the fields that they can query, filter, facet and sort by, and to type
 * and validate the documents in their results.
 */
/* @__NO_SIDE_EFFECTS__ */
export function defineCollection<
	const TSchema extends DocumentSchema,
	const TOptions extends FieldsOptions<TSchema>,
>(
	options: CollectionOptions<TSchema, TOptions>,
): CollectionOf<TSchema, FieldsOf<TSchema, TOptions>> {
	const { documentSchema, fields: fieldsOptions, ...collectionOptions } = options;

	const fields: Fields = {};
	for (const [path, fieldOptions] of Object.entries<FieldOptions>(fieldsOptions)) {
		fields[path] = resolveField(documentSchema, path, fieldOptions);
	}

	const { defaultSortingField } = collectionOptions;

	/** Also for a field that only some objects of a union have, which types don't know. */
	if (defaultSortingField != null && fields[defaultSortingField]?.optional === true) {
		throw new FieldSchemaError(
			`Cannot sort by "${defaultSortingField}" by default, because documents may leave it out.`,
		);
	}

	const entries = Object.entries(fields);
	const pathsWhere = (predicate: (field: Field) => boolean) =>
		entries.filter(([, field]) => predicate(field)).map(([path]) => path);

	/** The lists match the types of each kind, which are derived from the same options. */
	return {
		...collectionOptions,
		documentSchema,
		fields,
		queryFields: pathsWhere((field) => isStringType(field.type)),
		facetFields: pathsWhere((field) => field.options.facet === true),
		sortFields: pathsWhere(isSortable),
		filterFields: pathsWhere((field) => !field.type.startsWith("geopoint")),
	} as unknown as CollectionOf<TSchema, FieldsOf<TSchema, TOptions>>;
}

type AnyObjectSchema = v.ObjectSchema<v.ObjectEntries, undefined>;

/**
 * The object schemas of the documents, which are several for a union, without checks in a pipe, which may need the fields
 * that are left out. A pipe that transforms the documents has no output for some of their fields.
 */
function getObjectSchemas(schema: SchemaNode): Array<AnyObjectSchema> {
	let current = schema;

	while (current.pipe != null) {
		const [inner, ...items] = current.pipe;

		if (
			items.some(
				({ kind, type }) =>
					kind === "schema" || (kind === "transformation" && !typeOnlyTransformations.has(type)),
			)
		) {
			throw new TypeError(
				"Cannot include or exclude fields with a document schema that transforms the whole document.",
			);
		}

		current = inner as unknown as SchemaNode;
	}

	if (unionTypes.has(current.type)) {
		const schemas = (Object.values(current.options ?? {}) as Array<SchemaNode>).flatMap((option) =>
			getObjectSchemas(option),
		);

		/**
		 * Without the discriminator of a variant, a document can match several objects, and the first one removes fields that
		 * only others have, so those with more fields come first.
		 */
		return current.type === "variant"
			? schemas.toSorted((a, b) => Object.keys(b.entries).length - Object.keys(a.entries).length)
			: schemas;
	}

	if (!objectTypes.has(current.type)) {
		throw new TypeError(
			"Including or excluding fields needs an object schema of the documents, or a union of them.",
		);
	}

	return [current as unknown as AnyObjectSchema];
}

/**
 * The schema of documents with only the included fields and `id`, or without the excluded ones, like Typesense returns
 * them. Needs an object schema of the documents, or a union of them.
 */
function selectDocumentSchema(
	collection: Collection,
	selection: {
		includeFields?: ReadonlyArray<string> | undefined;
		excludeFields?: ReadonlyArray<string> | undefined;
	},
): v.GenericSchema {
	const schema = collection.documentSchema;
	const includeFields = selection.includeFields ?? [];
	const excludeFields = selection.excludeFields ?? [];

	if (excludeFields.length === 0 && includeFields.length === 0) {
		return schema;
	}

	const included = new Set(["id", ...includeFields]);
	const excluded = new Set(excludeFields);

	const [first, ...others] = getObjectSchemas(schema as unknown as SchemaNode).map(
		(objectSchema): v.GenericSchema => {
			/** Only its own fields, because an object of a union may not have all of them. */
			const keys = Object.keys(objectSchema.entries).filter((key) =>
				excluded.size > 0 ? !excluded.has(key) : included.has(key),
			);

			return v.pick(objectSchema, keys as [string, ...Array<string>]);
		},
	);

	return others.length > 0 ? v.union([first!, ...others]) : first!;
}

/** Entries whose key a document can leave out. */
const optionalKeyTypes = new Set(["exact_optional", "nullish", "optional"]);

function acceptsNull(node: SchemaNode): boolean {
	if (node.type === "null" || node.type === "nullable" || node.type === "nullish") {
		return true;
	}

	if (unionTypes.has(node.type)) {
		return (Object.values(node.options ?? {}) as Array<SchemaNode>).some(acceptsNull);
	}

	return node.wrapped != null && acceptsNull(node.wrapped);
}

/**
 * Validates the documents that Typesense returns, with the selected fields. Typesense removes `null` from indexed
 * top-level fields when it stores a document, so a field like `v.nullable()`, which must exist, is `null` again.
 */
export function createDocumentParser(
	collection: Collection,
	selection: Parameters<typeof selectDocumentSchema>[1],
): (document: unknown) => v.SafeParseResult<v.GenericSchema> {
	const schema = selectDocumentSchema(collection, selection);
	const { nodes } = unwrap(schema as unknown as SchemaNode);
	const nullableFields = Object.keys(collection.fields).filter((field) =>
		nodes.some(({ entries }) => {
			const entry = entries?.[field];

			return entry != null && !optionalKeyTypes.has(entry.type) && acceptsNull(entry);
		}),
	);

	return (document) => {
		const result = v.safeParse(schema, document);

		if (result.success || typeof document !== "object" || document == null) {
			return result;
		}

		const removedFields = nullableFields.filter((field) => !(field in document));

		return removedFields.length > 0
			? v.safeParse(schema, {
					...document,
					...Object.fromEntries(removedFields.map((field) => [field, null])),
				})
			: result;
	};
}

export interface CollectionNameOptions {
	/** Replaces the name of the definition, like for each environment, or for a version behind an alias. */
	name?: string | undefined;
}

/** The request body that creates the collection. */
export function getCollectionSchema(name: string, collection: Collection): Record<string, unknown> {
	const paths = Object.keys(collection.fields);

	return {
		name,
		fields: Object.entries(collection.fields).map(([path, field]) => {
			const { type: _type, additionalOptions, ...options } = field.options;

			return Object.assign(
				{},
				additionalOptions,
				{ name: path, type: field.type },
				field.optional ? { optional: true } : undefined,
				options,
			);
		}),
		/** Indexes fields in nested objects, which documents then keep as objects. */
		...(paths.some((path) => path.includes(".")) ? { enable_nested_fields: true } : undefined),
		default_sorting_field: collection.defaultSortingField,
		token_separators: collection.tokenSeparators,
		symbols_to_index: collection.symbolsToIndex,
		synonym_sets: collection.synonymSets,
		metadata: collection.metadata,
	};
}
