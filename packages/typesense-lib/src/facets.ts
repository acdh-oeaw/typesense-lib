import type {
	Collection,
	FacetField,
	Field,
	Fields,
	NumberField,
	StringField,
	ValueOfField,
} from "./collection.ts";
import {
	type Filter,
	type FilterBuilder,
	FilterValueError,
	getFilterBuilder,
	matchNothing,
	type Range,
} from "./filter.ts";
import type { HighlightSegment } from "./highlight.ts";

export type StringFacetField<TFields extends Fields> = FacetField<TFields> & StringField<TFields>;

export type NumberFacetField<TFields extends Fields> = FacetField<TFields> & NumberField<TFields>;

/** Typesense includes the lower bound and excludes the upper one, and rejects ranges with gaps between them. */
export type FacetRange =
	{ gte: number; lt?: number | undefined } | { gte?: number | undefined; lt: number };

/** Labels are keys, which the app translates, because Typesense cannot escape them. */
export type FacetRanges = Readonly<Record<string, FacetRange>>;

export type FacetBy<TFields extends Fields> =
	| FacetField<TFields>
	/** Values in alphabetical order, rather than by count. */
	| { field: StringFacetField<TFields>; sort: "alpha"; order?: "asc" | "desc" | undefined }
	/** Counts of documents in each range, by its label. */
	| { field: NumberFacetField<TFields>; ranges: FacetRanges };

export type FacetKey<TFacet> = TFacet extends string
	? TFacet
	: TFacet extends { field: infer TKey }
		? TKey
		: never;

/** The label of a range, a value of a string field, like an option of a picklist, or any other value as a string. */
type FacetValue<TFacet, TKey, TFields extends Fields> = [
	Extract<TFacet, { field: TKey; ranges: FacetRanges }>,
] extends [never]
	? TKey extends StringField<TFields>
		? ValueOfField<TFields[TKey]> & string
		: string
	: keyof Extract<TFacet, { field: TKey; ranges: FacetRanges }>["ranges"] & string;

export interface FacetCount<TValue extends string = string> {
	/** Also for numbers, as Typesense returns them, and the label of a range. */
	value: TValue;
	count: number;
	/** Only for the field of `facetQuery`. */
	highlight?: Array<HighlightSegment>;
}

/** The values are typed by the document schema, but not validated, unlike the documents of hits. */
export type Facets<TFacet, TFields extends Fields = Fields> = {
	[K in FacetKey<TFacet> & string]: Array<FacetCount<FacetValue<TFacet, K, TFields>>>;
};

/** Of the documents that match, like the bounds of a slider. */
export interface FacetStats {
	min: number;
	max: number;
	avg: number;
	sum: number;
}

/** Filters the values of a facet by a prefix, like a search box for the values of a facet with many. */
export interface FacetQuery<TField extends string> {
	field: TField;
	/** Text that users type, which Typesense reads as words, so it needs no escaping. Empty matches all values. */
	prefix: string;
}

/**
 * `and` matches documents with all selected values, so the counts include the selection, and show what remains when
 * adding a value. `or` matches documents with one of them, so the counts leave out the selection of the facet, and show
 * what adding a value would add.
 */
export type FacetMode = "and" | "or";

interface ValueFacet<TValue> {
	mode: FacetMode;
	selected?: ReadonlyArray<TValue> | undefined;
}

/** The selected labels of a range facet, which documents match one of. */
interface RangeFacet {
	ranges: FacetRanges;
	selected?: ReadonlyArray<string> | undefined;
}

type FacetOf<TFields extends Fields, TKey extends string> =
	TKey extends StringFacetField<TFields>
		? ValueFacet<ValueOfField<TFields[TKey]>> & {
				sort?: "alpha" | undefined;
				order?: "asc" | "desc" | undefined;
			}
		: TKey extends NumberFacetField<TFields>
			? ValueFacet<ValueOfField<TFields[TKey]>> | RangeFacet
			: ValueFacet<boolean>;

export type FacetsOf<TFields extends Fields> = { [K in FacetField<TFields>]?: FacetOf<TFields, K> };

/** Rejects selected labels that are not ranges of the facet. */
export type CheckedFacets<TFacets> = {
	[K in keyof TFacets]: TFacets[K] extends { ranges: infer TRanges }
		? { selected?: ReadonlyArray<keyof TRanges & string> | undefined }
		: unknown;
};

/** The facets as `facetBy` of a search, which types the facets of the result. */
export type FacetByOf<TFacets> = {
	[K in keyof TFacets & string]: TFacets[K] extends { ranges: infer TRanges }
		? { field: K; ranges: TRanges }
		: K;
}[keyof TFacets & string];

/** Fields of any collection, which every condition accepts, because `never` is assignable to each field type. */
export type AnyFields = Record<string, Field<never>>;

/** Any facet of any collection, which the implementation handles without the types of its fields. */
export interface AnyFacet {
	mode?: FacetMode | undefined;
	selected?: ReadonlyArray<string | number | boolean> | undefined;
	sort?: "alpha" | undefined;
	order?: "asc" | "desc" | undefined;
	ranges?: FacetRanges | undefined;
}

export type AnyFacetBy =
	| string
	| {
			field: string;
			sort?: "alpha" | undefined;
			order?: "asc" | "desc" | undefined;
			ranges?: FacetRanges | undefined;
	  };

const labelPattern = /^[\p{L}\p{N}_-]+$/u;

function formatBound(bound: number | undefined): string {
	if (bound == null) {
		return "";
	}

	if (!Number.isFinite(bound)) {
		throw new FilterValueError(`Cannot count a range with ${String(bound)}.`);
	}

	return String(bound);
}

export function formatFacetBy(facetBy: AnyFacetBy): string {
	if (typeof facetBy === "string") {
		return facetBy;
	}

	if (facetBy.ranges != null) {
		const ranges = Object.entries(facetBy.ranges).map(([label, range]) => {
			if (!labelPattern.test(label)) {
				throw new FilterValueError(`Cannot count a range with the label "${label}".`);
			}

			return `${label}:[${formatBound(range.gte)}, ${formatBound(range.lt)}]`;
		});

		return `${facetBy.field}(${ranges.join(", ")})`;
	}

	if (facetBy.sort === "alpha") {
		return `${facetBy.field}(sort_by:_alpha:${facetBy.order ?? "asc"})`;
	}

	return facetBy.field;
}

export function getFacetBy(field: string, facet: AnyFacet): AnyFacetBy {
	return { field, sort: facet.sort, order: facet.order, ranges: facet.ranges };
}

/**
 * A selected value as Typesense can filter by it, or `null` when no document can match it, because selected values often
 * come from a URL, which should have no results, rather than an error. Typesense ignores symbols when it compares strings,
 * so a value with backticks, which cannot be escaped, still matches without them.
 */
function toFilterValue(value: string | number | boolean): string | number | boolean | null {
	if (typeof value === "string") {
		const text = value.replaceAll("`", "");

		/** Typesense rejects blank values. */
		return text.trim() !== "" ? text : null;
	}

	return typeof value === "number" && !Number.isFinite(value) ? null : value;
}

/** The filter of the selected values of a facet, or `null` without a selection. */
export function getFacetCondition(
	f: FilterBuilder<AnyFields>,
	field: string,
	facet: AnyFacet,
): Filter | null {
	const selected = facet.selected ?? [];

	if (selected.length === 0) {
		return null;
	}

	if (facet.ranges != null) {
		const { ranges } = facet;

		return f.or(
			...selected.map((label) => {
				const range = ranges[String(label)];

				if (range == null) {
					throw new FilterValueError(`The facet "${field}" has no range "${String(label)}".`);
				}

				return f.range(field, range as Range);
			}),
		);
	}

	/** Typesense compares the values with those of the field, which the types of the facet check. */
	const values = selected
		.map((value) => toFilterValue(value))
		.filter((value) => value != null) as Array<string>;

	if (values.length === 0 || (facet.mode === "and" && values.length < selected.length)) {
		return matchNothing;
	}

	return facet.mode === "and"
		? f.and(...values.map((value) => f.eq(field, value)))
		: f.in(field, values);
}

/**
 * The filter of `facetedSearch()` for the selected values of all facets, or `null` without a selection, to use in
 * `filterBy` of other searches, like to download all results.
 */
export function getFacetFilter<
	TCollection extends Collection,
	const TFacets extends FacetsOf<TCollection["fields"]>,
>(
	/** Only for the types of its fields. */
	_collection: TCollection,
	facets: TFacets & CheckedFacets<TFacets>,
): Filter | null {
	const f = getFilterBuilder<AnyFields>();

	return f.and(
		...Object.entries<AnyFacet>(facets).map(([field, facet]) => getFacetCondition(f, field, facet)),
	);
}

/**
 * Equal for values that a filter may not tell apart: Typesense ignores case, accents and symbols of strings, and returns
 * the values of a number facet with six digits. May also be equal for other values.
 */
export function getComparisonKey(value: string | number | boolean): string {
	if (typeof value === "number") {
		return value.toPrecision(6);
	}

	/** Upper case, which replaces "ß" with "SS", like Typesense. */
	return String(value)
		.normalize("NFKD")
		.toUpperCase()
		.replaceAll(/[^\p{L}\p{N}]/gu, "");
}

/** Facets that need their own search for their counts, without their own selection. */
export function isDisjunctive(facet: AnyFacet): boolean {
	return (facet.ranges != null || facet.mode === "or") && (facet.selected?.length ?? 0) > 0;
}
