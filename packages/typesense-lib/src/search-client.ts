import * as v from "valibot";

import { HttpError } from "./request/errors.ts";
import { request } from "./request/request.ts";
import {
	type Collection,
	type CollectionNameOptions,
	createDocumentParser,
	type DocumentInputOf,
	type DocumentOf,
	type FacetField,
	type Field,
	type Fields,
	type FieldSelection,
	type FieldType,
	type GeopointField,
	type HitDocument,
	type IncludeField,
	type InfixField,
	type NumberField,
	type QueryField,
	type SortField,
	type StringField,
	type TopLevelField,
	type ValueOfField,
} from "./collection.ts";
import {
	CollectionNotFoundError,
	createIssuesHandler,
	type HandleIssues,
	isCollectionNotFound,
	mapErrors,
	type OnInvalidDocument,
	parseResponseWith,
} from "./errors.ts";
import {
	type AnyFacet,
	type AnyFacetBy,
	type AnyFields,
	type CheckedFacets,
	type FacetBy,
	type FacetByOf,
	type FacetCount,
	type FacetKey,
	type FacetQuery,
	type FacetRanges,
	type Facets,
	type FacetsOf,
	type FacetStats,
	formatFacetBy,
	getComparisonKey,
	getFacetBy,
	getFacetCondition,
	isDisjunctive,
} from "./facets.ts";
import {
	buildFilter,
	type Condition,
	type Filter,
	type FilterBuilder,
	getFilterBuilder,
	isWildcardId,
	matchNothing,
} from "./filter.ts";
import {
	highlightEndTag,
	type HighlightSegment,
	highlightStartTag,
	parseHighlight,
} from "./highlight.ts";
import { type ClientOptions, createEndpoint, createHeaders, segment } from "./http.ts";

type FieldsOf<TCollection extends Collection> = TCollection["fields"];

export type SortBy<TFields extends Fields> =
	| {
			field: SortField<TFields> | "_text_match";
			order: "asc" | "desc";
			missingValues?: undefined;
	  }
	| {
			field: SortField<TFields>;
			order: "asc" | "desc";
			/**
			 * Where documents without a value are sorted. By default last, except for a string in `desc` order, where they are
			 * first.
			 */
			missingValues?: "first" | "last" | undefined;
	  }
	/** By the distance from a point of latitude and longitude. */
	| {
			field: GeopointField<TFields>;
			from: readonly [number, number];
			order: "asc" | "desc";
			missingValues?: undefined;
	  };

export type InfixMode = "off" | "always" | "fallback";

interface QueryOptions<TInfix> {
	/**
	 * A non-negative integer, on all fields or none. Without weights, Typesense weighs fields by their order in
	 * `queryBy`.
	 */
	weight?: number | undefined;
	/** `false` only matches whole words, so "vien" no longer finds "Vienna". The default is `true`. */
	prefix?: boolean | undefined;
	/** The default is 2. */
	typos?: 0 | 1 | 2 | undefined;
	/** `fallback` matches the middle of words when nothing else matches. Only for fields with `infix: true`. */
	infix?: TInfix | undefined;
}

/** A field, or a field with options, which the client sends as lists in the order of `queryBy`. */
export type QueryBy<TFields extends Fields> =
	| QueryField<TFields>
	| {
			[K in QueryField<TFields>]: { field: K } & QueryOptions<
				K extends InfixField<TFields> ? InfixMode : never
			>;
	  }[QueryField<TFields>];

export type QueryKey<TQuery> = TQuery extends string
	? TQuery
	: TQuery extends { field: infer TKey }
		? TKey
		: never;

export interface SearchParams<
	TCollection extends Collection,
	TFacet extends FacetBy<FieldsOf<TCollection>> = never,
	THighlight extends QueryField<FieldsOf<TCollection>> = never,
	TQuery extends QueryBy<FieldsOf<TCollection>> = QueryBy<FieldsOf<TCollection>>,
	TSort extends SortBy<FieldsOf<TCollection>> = SortBy<FieldsOf<TCollection>>,
	TExclude extends TopLevelField<TCollection> = never,
	TInclude extends IncludeField<TCollection> = never,
> {
	/** `*` matches all documents, like to list them by a filter. */
	q: string;
	queryBy: ReadonlyArray<TQuery>;
	filterBy?: ((f: FilterBuilder<FieldsOf<TCollection>>) => Condition) | undefined;
	/** Fields, or objects with options, like ranges to count. */
	facetBy?: ReadonlyArray<TFacet> | undefined;
	/** Of a string facet in `facetBy`, at most one for each search. */
	facetQuery?:
		FacetQuery<NoInfer<FacetKey<TFacet>> & StringField<FieldsOf<TCollection>>> | undefined;
	/** Values of each facet, except ranges, which are all counted. The default is 10. */
	maxFacetValues?: number | undefined;
	/** At most three, after which Typesense sorts by relevance. */
	sortBy?: ReadonlyArray<TSort> | undefined;
	/**
	 * Results only contain highlights for these fields, which must be in `queryBy`, because Typesense ignores others.
	 * `full` highlights the whole value of a long text, rather than a snippet around the matches.
	 */
	highlightFields?:
		ReadonlyArray<THighlight | { field: THighlight; full?: boolean | undefined }> | undefined;
	/** Words before and after the matches in a snippet. The default is 4. */
	highlightAffixWords?: number | undefined;
	/** Ranks documents that match a whole field exactly first. The default is `true`. */
	prioritizeExactMatch?: boolean | undefined;
	/** Ranks documents whose matches are closer to the start of a field first. The default is `false`. */
	prioritizeTokenPosition?: boolean | undefined;
	/** Ranks documents that match in more fields first. The default is `true`. */
	prioritizeNumMatchingFields?: boolean | undefined;
	/**
	 * How the scores of the queried fields combine: the best field, also by its weight, or the sum of all fields. The
	 * default is `max_score`.
	 */
	textMatchType?: "max_score" | "max_weight" | "sum_score" | undefined;
	/**
	 * Drops words from the end of the query, one at a time, while fewer documents than this match, like 0 to only find
	 * documents with all words. The default is 1.
	 */
	dropTokensThreshold?: number | undefined;
	/** Searches for words with typos while fewer documents than this match. The default is 1. */
	typoTokensThreshold?: number | undefined;
	/** Documents at fixed positions, starting at 1, also those that don't match, like a featured document. */
	pinnedHits?: ReadonlyArray<{ id: string; position: number }> | undefined;
	/** Documents to leave out, also when they are pinned. */
	hiddenHits?: ReadonlyArray<string> | undefined;
	/** Top-level fields that hits leave out, like a long text, which the type of their documents omits. */
	excludeFields?: ReadonlyArray<TExclude> | undefined;
	/**
	 * Top-level fields that hits only contain, and `id`, which the type of their documents picks. Not with
	 * `excludeFields`.
	 */
	includeFields?: ReadonlyArray<TInclude> | undefined;
	/** Starts at 1. */
	page?: number | undefined;
	/** The default is 10, and the maximum 250. */
	perPage?: number | undefined;
	/**
	 * Parameters that the client does not support yet, which must not change the shape of the response. Throws for one that
	 * the client sends itself, like `sort_by` together with `sortBy`.
	 *
	 * @see {@link https://typesense.org/docs/latest/api/search.html#search-parameters}
	 */
	additionalParams?: Record<string, string | number | boolean> | undefined;
}

type FirstKey<TPath extends string> = TPath extends `${infer TKey}.${string}` ? TKey : TPath;

type RestPaths<TPath extends string, TKey extends string> = TPath extends TKey
	? ""
	: TPath extends `${TKey}.${infer TRest}`
		? TRest
		: never;

/**
 * The highlights of the fields at the paths, in the shape of the document, with an entry for each item of an array,
 * also for those that don't match, so that the highlight of a person's name stays with their hobbies.
 */
export type Highlights<T, TPath extends string> =
	T extends ReadonlyArray<infer TItem>
		? Array<Highlights<NonNullable<TItem>, TPath>>
		: "" extends TPath
			? Array<HighlightSegment>
			: {
					[K in keyof T & string as K extends FirstKey<TPath> ? K : never]?: Highlights<
						NonNullable<T[K]>,
						RestPaths<TPath, K>
					>;
				};

/** The geopoint fields that results are sorted by the distance of. */
export type DistanceField<TSort> = TSort extends {
	field: infer TField extends string;
	from: unknown;
}
	? TField
	: never;

export interface SearchHit<
	TCollection extends Collection,
	THighlight extends string,
	TDistance extends string = never,
	TSelect = never,
> {
	document: HitDocument<TCollection, TSelect>;
	/** Typesense highlights the values that it stores, which are those of the input of the document schema. */
	highlights: Highlights<DocumentInputOf<TCollection>, THighlight>;
	/** In metres, for the fields that results are sorted by the distance of. */
	distances: Record<TDistance, number>;
	/** Pinned, rather than ranked, like for a "featured" label. */
	isCurated: boolean;
}

export interface SearchResult<
	TCollection extends Collection,
	TFacet,
	THighlight extends string,
	TDistance extends string = never,
	TSelect = never,
> {
	found: number;
	/** Number of documents in the collection. */
	outOf: number;
	page: number;
	/** That the search used, also by default. */
	perPage: number;
	/** Pages with hits, or 0 when `perPage` is 0. For a grouped search, pages count groups. */
	totalPages: number;
	hits: Array<SearchHit<TCollection, THighlight, TDistance, TSelect>>;
	/** A facet without values is an empty list, not missing. */
	facets: Facets<TFacet, FieldsOf<TCollection>>;
	/** Of the number facets, when documents have values. */
	facetStats: Partial<Record<FacetKey<TFacet> & NumberField<FieldsOf<TCollection>>, FacetStats>>;
	/** Whether a facet has more values than `maxFacetValues`, like for a "show more" link. */
	facetHasMore: Record<FacetKey<TFacet> & string, boolean>;
}

declare const searchRequestBrand: unique symbol;

/** Only `defineSearch()` checks the params with the fields of the collection, so searches must be created with it. */
interface SearchRequestBrand {
	readonly [searchRequestBrand]: true;
}

/** Rejects `includeFields` together with `excludeFields`. */
type CheckedSelection<TExclude, TInclude> = [TExclude] extends [never]
	? unknown
	: [TInclude] extends [never]
		? unknown
		: { includeFields?: undefined };

/** A search of a collection, created with `defineSearch()`, which keeps the types of each search in `multiSearch()`. */
export interface SearchRequest<
	TCollection extends Collection,
	TFacet extends FacetBy<FieldsOf<TCollection>>,
	THighlight extends QueryField<FieldsOf<TCollection>>,
	TQuery extends QueryBy<FieldsOf<TCollection>>,
	TSort extends SortBy<FieldsOf<TCollection>>,
	TExclude extends TopLevelField<TCollection>,
	TInclude extends IncludeField<TCollection>,
> extends SearchRequestBrand {
	collection: TCollection;
	/** Name or alias of the collection. */
	name: string;
	params: SearchParams<TCollection, TFacet, THighlight, TQuery, TSort, TExclude, TInclude>;
}

/** The params of any collection, which the implementation handles without the types of its fields. */
interface AnySearchParams extends Omit<
	SearchParams<Collection>,
	| "excludeFields"
	| "facetBy"
	| "facetQuery"
	| "filterBy"
	| "highlightFields"
	| "includeFields"
	| "queryBy"
	| "sortBy"
> {
	excludeFields?: ReadonlyArray<string> | undefined;
	includeFields?: ReadonlyArray<string> | undefined;
	queryBy: ReadonlyArray<string | ({ field: string } & QueryOptions<InfixMode>)>;
	/** `never`, so that the function of any collection is assignable, which receives the builder for its fields. */
	filterBy?: ((f: never) => Condition) | undefined;
	facetBy?: ReadonlyArray<AnyFacetBy> | undefined;
	facetQuery?: FacetQuery<string> | undefined;
	sortBy?:
		| ReadonlyArray<{
				field: string;
				from?: readonly [number, number] | undefined;
				order: "asc" | "desc";
				missingValues?: "first" | "last" | undefined;
		  }>
		| undefined;
	highlightFields?:
		ReadonlyArray<string | { field: string; full?: boolean | undefined }> | undefined;
}

interface AnySearchRequest {
	collection: Collection;
	name: string;
	params: AnySearchParams;
}

/** Any search of `defineSearch()`, like for the type parameter of a helper around `multiSearch()`. */
export type DefinedSearchRequest = AnySearchRequest & SearchRequestBrand;

interface AnySearchResult extends Omit<SearchResult<Collection, string, string>, "facetStats"> {
	facetStats: Record<string, FacetStats>;
}

interface AnyGroupedSearchResult extends Omit<AnySearchResult, "hits"> {
	foundDocuments: number;
	groups: Array<{ key: Array<unknown>; found: number; hits: AnySearchResult["hits"] }>;
}

export function defineSearch<
	TCollection extends Collection,
	const TQuery extends QueryBy<FieldsOf<TCollection>>,
	const TFacet extends FacetBy<FieldsOf<TCollection>> = never,
	const THighlight extends NoInfer<QueryKey<TQuery>> & QueryField<FieldsOf<TCollection>> = never,
	const TSort extends SortBy<FieldsOf<TCollection>> = never,
	const TExclude extends TopLevelField<TCollection> = never,
	const TInclude extends IncludeField<TCollection> = never,
>(
	collection: TCollection,
	params: SearchParams<TCollection, TFacet, THighlight, TQuery, TSort, TExclude, TInclude> &
		CheckedSelection<TExclude, TInclude>,
	{ name = collection.name }: CollectionNameOptions = {},
	/** Inferred from the params only, not from the array of `multiSearch()`, which would widen them to all fields. */
): SearchRequest<
	TCollection,
	NoInfer<TFacet>,
	NoInfer<THighlight>,
	NoInfer<TQuery>,
	NoInfer<TSort>,
	NoInfer<TExclude>,
	NoInfer<TInclude>
> {
	/** The brand only exists in types. */
	return { collection, name, params } satisfies Omit<
		SearchRequest<TCollection, TFacet, THighlight, TQuery, TSort, TExclude, TInclude>,
		keyof SearchRequestBrand
	> as unknown as SearchRequest<TCollection, TFacet, THighlight, TQuery, TSort, TExclude, TInclude>;
}

/** The result of a search of `defineSearch()`. */
export type ResultOf<TRequest> =
	TRequest extends SearchRequest<
		infer TCollection,
		infer TFacet,
		infer THighlight,
		infer _TQuery,
		infer TSort,
		infer TExclude,
		infer TInclude
	>
		? SearchResult<
				TCollection,
				TFacet,
				THighlight,
				DistanceField<TSort>,
				FieldSelection<TExclude, TInclude>
			>
		: never;

/** A hit of a union search, with the index of the search that found it, which narrows its document and highlights. */
type UnionHitOf<TRequests extends ReadonlyArray<unknown>> = {
	[K in keyof TRequests]: K extends `${infer TIndex extends number}`
		? ResultOf<TRequests[K]> extends { hits: Array<infer THit> }
			? THit & { searchIndex: TIndex }
			: never
		: never;
}[number];

export interface UnionSearchResult<THit> {
	/** Of all searches. */
	found: number;
	/** Number of documents in the collections. */
	outOf: number;
	page: number;
	/** That the search used, also by default. */
	perPage: number;
	/** Pages with hits, or 0 when `perPage` is 0. */
	totalPages: number;
	/** Ranked together, like the hits of one search. */
	hits: Array<THit>;
}

/** Typesense ignores facets in a union search, so a search of a union has none. */
type UnionSearchRequest = DefinedSearchRequest & {
	params: { facetBy?: ReadonlyArray<never> | undefined };
};

/** A search with facets, by their field, and the values that are selected in each. */
export interface FacetedSearchParams<
	TCollection extends Collection,
	TFacets,
	THighlight extends QueryField<FieldsOf<TCollection>>,
	TQuery extends QueryBy<FieldsOf<TCollection>>,
	TSort extends SortBy<FieldsOf<TCollection>>,
	TExclude extends TopLevelField<TCollection>,
	TInclude extends IncludeField<TCollection>,
> extends Omit<
	SearchParams<TCollection, never, THighlight, TQuery, TSort, TExclude, TInclude>,
	"facetBy" | "facetQuery"
> {
	/** Filters the documents by the selected values, in addition to `filterBy`, and counts the values of each facet. */
	facets: TFacets;
	/**
	 * Adds selected values of facets in `or` mode that are not in the counts, like those outside the most frequent ones, or
	 * those that no document has, with a count of 0. A value that is only written differently from one in the counts, like
	 * in another case, is never added. The default is `true`. `false` only returns the values of documents, and never
	 * sends a second request.
	 */
	addSelectedValues?: boolean | undefined;
	/** Of a string facet, counted like the facet, so without its own selection in `or` mode. */
	facetQuery?:
		FacetQuery<NoInfer<keyof TFacets & string> & StringField<FieldsOf<TCollection>>> | undefined;
}

/** A search without pages and facets. */
export type SearchAllParams<
	TCollection extends Collection,
	THighlight extends QueryField<FieldsOf<TCollection>>,
	TQuery extends QueryBy<FieldsOf<TCollection>>,
	TSort extends SortBy<FieldsOf<TCollection>>,
	TExclude extends TopLevelField<TCollection>,
	TInclude extends IncludeField<TCollection>,
> = Omit<
	SearchParams<TCollection, never, THighlight, TQuery, TSort, TExclude, TInclude>,
	"facetBy" | "facetQuery" | "maxFacetValues" | "page" | "perPage"
>;

type FieldValue<TField> =
	TField extends Field<`${string}[]` & FieldType>
		? Array<ValueOfField<TField>>
		: ValueOfField<TField>;

/** The values of the fields of `groupBy`, in their order, with a list for an array field. */
export type GroupKey<TFields extends Fields, TGroup extends ReadonlyArray<string>> = {
	-readonly [I in keyof TGroup]: FieldValue<TFields[TGroup[I]]>;
};

export interface GroupedSearchParams<
	TCollection extends Collection,
	TFacet extends FacetBy<FieldsOf<TCollection>>,
	THighlight extends QueryField<FieldsOf<TCollection>>,
	TQuery extends QueryBy<FieldsOf<TCollection>>,
	TSort extends SortBy<FieldsOf<TCollection>>,
	TExclude extends TopLevelField<TCollection>,
	TInclude extends IncludeField<TCollection>,
	TGroup extends ReadonlyArray<FacetField<FieldsOf<TCollection>>>,
> extends SearchParams<TCollection, TFacet, THighlight, TQuery, TSort, TExclude, TInclude> {
	/** Facet fields, whose values group the hits. Pages count groups, rather than hits. */
	groupBy: TGroup;
	/** Hits in each group, from 1 to 99. The default is 3. */
	groupLimit?: number | undefined;
}

export interface SearchGroup<
	TCollection extends Collection,
	THighlight extends string,
	TDistance extends string,
	TSelect,
	TKey,
> {
	/** Empty for documents without values for the fields. */
	key: TKey | [];
	/** Number of documents in the group. */
	found: number;
	hits: Array<SearchHit<TCollection, THighlight, TDistance, TSelect>>;
}

export interface GroupedSearchResult<
	TCollection extends Collection,
	TFacet,
	THighlight extends string,
	TDistance extends string,
	TSelect,
	TKey,
> extends Omit<SearchResult<TCollection, TFacet, THighlight, TDistance, TSelect>, "hits"> {
	/** Number of groups. */
	found: number;
	foundDocuments: number;
	groups: Array<SearchGroup<TCollection, THighlight, TDistance, TSelect, TKey>>;
}

/** Options of the request, rather than of the search. */
export interface SearchOptions extends SearchDefaults {
	/** Aborts the request, like a search that a newer one replaces, which throws an `AbortError`. */
	signal?: AbortSignal | undefined;
}

/** Options that the client has for all searches, and each search can replace. */
export interface SearchDefaults {
	/**
	 * Milliseconds, including retries, or `false` for no limit. The default is 10 seconds. A faceted search can send
	 * further requests, for selected values outside the most frequent ones, with their own timeout.
	 */
	timeout?: number | false | undefined;
	/**
	 * Milliseconds for each attempt, after which it is retried within the `timeout`. There is none by default, so that a
	 * request that hangs uses up the `timeout`, and is not retried.
	 */
	attemptTimeout?: number | undefined;
	/**
	 * Retries after network errors, an `attemptTimeout`, and HTTP 408, 429 and 5xx, within the `timeout`. The default is 2,
	 * and 0 turns them off, like for suggestions while typing.
	 */
	retries?: number | undefined;
	/**
	 * Leaves out hits whose document doesn't match the document schema, and calls this function for each, rather than
	 * throwing a `ValidationError` for the whole search, like for a collection that something else indexes. A page then has
	 * fewer hits, but `found` still counts them. Not for `getDocument()`, which always throws.
	 */
	onInvalidDocument?: OnInvalidDocument | undefined;
}

export interface SearchClientOptions extends ClientOptions, SearchDefaults {}

/** What a search responded with, and the request, for errors when parsing it. */
interface SearchResponse {
	data: unknown;
	method: string;
	url: URL;
}

/** Searches of a collection. */
export interface CollectionSearch<TCollection extends Collection> {
	/** Throws a `CollectionNotFoundError` when neither an alias nor a collection with the name exists. */
	search: <
		const TQuery extends QueryBy<FieldsOf<TCollection>>,
		const TFacet extends FacetBy<FieldsOf<TCollection>> = never,
		const THighlight extends NoInfer<QueryKey<TQuery>> & QueryField<FieldsOf<TCollection>> = never,
		const TSort extends SortBy<FieldsOf<TCollection>> = never,
		const TExclude extends TopLevelField<TCollection> = never,
		const TInclude extends IncludeField<TCollection> = never,
	>(
		params: SearchParams<TCollection, TFacet, THighlight, TQuery, TSort, TExclude, TInclude> &
			CheckedSelection<TExclude, TInclude>,
		options?: SearchOptions,
	) => Promise<
		SearchResult<
			TCollection,
			TFacet,
			THighlight,
			DistanceField<TSort>,
			FieldSelection<TExclude, TInclude>
		>
	>;
	/** Groups the hits by the values of facet fields, like letters by their sender. */
	groupedSearch: <
		const TQuery extends QueryBy<FieldsOf<TCollection>>,
		const TGroup extends ReadonlyArray<FacetField<FieldsOf<TCollection>>>,
		const TFacet extends FacetBy<FieldsOf<TCollection>> = never,
		const THighlight extends NoInfer<QueryKey<TQuery>> & QueryField<FieldsOf<TCollection>> = never,
		const TSort extends SortBy<FieldsOf<TCollection>> = never,
		const TExclude extends TopLevelField<TCollection> = never,
		const TInclude extends IncludeField<TCollection> = never,
	>(
		params: GroupedSearchParams<
			TCollection,
			TFacet,
			THighlight,
			TQuery,
			TSort,
			TExclude,
			TInclude,
			TGroup
		> &
			CheckedSelection<TExclude, TInclude>,
		options?: SearchOptions,
	) => Promise<
		GroupedSearchResult<
			TCollection,
			TFacet,
			THighlight,
			DistanceField<TSort>,
			FieldSelection<TExclude, TInclude>,
			GroupKey<FieldsOf<TCollection>, TGroup>
		>
	>;
	/**
	 * Filters by the selected values of each facet, and counts the values of each facet as its mode needs, in one
	 * request: facets in `or` mode with a selection are counted by their own search, without their own selection.
	 */
	facetedSearch: <
		const TQuery extends QueryBy<FieldsOf<TCollection>>,
		const TFacets extends FacetsOf<FieldsOf<TCollection>>,
		const THighlight extends NoInfer<QueryKey<TQuery>> & QueryField<FieldsOf<TCollection>> = never,
		const TSort extends SortBy<FieldsOf<TCollection>> = never,
		const TExclude extends TopLevelField<TCollection> = never,
		const TInclude extends IncludeField<TCollection> = never,
	>(
		params: FacetedSearchParams<
			TCollection,
			TFacets & CheckedFacets<TFacets>,
			THighlight,
			TQuery,
			TSort,
			TExclude,
			TInclude
		> &
			CheckedSelection<TExclude, TInclude>,
		options?: SearchOptions,
	) => Promise<
		SearchResult<
			TCollection,
			FacetByOf<TFacets>,
			THighlight,
			DistanceField<TSort>,
			FieldSelection<TExclude, TInclude>
		>
	>;
	/**
	 * The hits of all pages, like to download the results of a search. Requests each page when the iteration needs it, with
	 * 250 hits, so that they don't need to fit into memory, and throws errors while iterating. `Array.fromAsync()` returns
	 * them as an array. The `timeout` applies to each page. When documents change meanwhile, hits can be missing or repeated.
	 */
	searchAll: <
		const TQuery extends QueryBy<FieldsOf<TCollection>>,
		const THighlight extends NoInfer<QueryKey<TQuery>> & QueryField<FieldsOf<TCollection>> = never,
		const TSort extends SortBy<FieldsOf<TCollection>> = never,
		const TExclude extends TopLevelField<TCollection> = never,
		const TInclude extends IncludeField<TCollection> = never,
	>(
		params: SearchAllParams<TCollection, THighlight, TQuery, TSort, TExclude, TInclude> &
			CheckedSelection<TExclude, TInclude>,
		options?: SearchOptions,
	) => AsyncIterable<
		SearchHit<TCollection, THighlight, DistanceField<TSort>, FieldSelection<TExclude, TInclude>>
	>;
	/**
	 * The document with the ID, or `null`, also for an ID with a backtick, which Typesense cannot filter by. A search,
	 * rather than a retrieval, so that the search API key is enough, and the filters that a scoped key embeds apply.
	 */
	getDocument: (
		id: string,
		options?: Omit<SearchOptions, "onInvalidDocument">,
	) => Promise<DocumentOf<TCollection> | null>;
}

/**
 * Needs an API key with the `documents:search` action. Services depend on this interface, so that tests can pass a
 * fake.
 */
export interface TypesenseSearchClient {
	/** Searches of the collection, or of another one with the same definition, with the `name` of the options. */
	collection: <TCollection extends Collection>(
		collection: TCollection,
		options?: CollectionNameOptions,
	) => CollectionSearch<TCollection>;
	/**
	 * Several searches of `defineSearch()` in one request, like the results and the facet counts without a filter. Without
	 * searches, it returns an empty list, and sends no request.
	 */
	multiSearch: <const TRequests extends ReadonlyArray<DefinedSearchRequest>>(
		requests: TRequests,
		options?: SearchOptions,
	) => Promise<{ -readonly [K in keyof TRequests]: ResultOf<TRequests[K]> }>;
	/**
	 * Several searches, whose hits are ranked together in one list, with one page, like a search of all kinds of records.
	 * Each search must sort by fields of the same types, and all queries must be `*`, or none. The searches have no
	 * facets, page and number of hits per page, which Typesense ignores.
	 */
	unionSearch: <const TRequests extends ReadonlyArray<UnionSearchRequest>>(
		requests: TRequests,
		params?: { page?: number | undefined; perPage?: number | undefined },
		options?: SearchOptions,
	) => Promise<UnionSearchResult<UnionHitOf<TRequests>>>;
}

function formatSortBy(sortBy: NonNullable<AnySearchParams["sortBy"]>[number]): string {
	if (sortBy.from != null) {
		return `${sortBy.field}(${String(sortBy.from[0])}, ${String(sortBy.from[1])}):${sortBy.order}`;
	}

	if (sortBy.missingValues != null) {
		return `${sortBy.field}(missing_values: ${sortBy.missingValues}):${sortBy.order}`;
	}

	return `${sortBy.field}:${sortBy.order}`;
}

/** The options of the fields as lists in the order of `queryBy`, only for options that a field sets. */
function getQueryParameters(queryBy: AnySearchParams["queryBy"]): Record<string, string> {
	const fields = queryBy.map((entry) => (typeof entry === "string" ? { field: entry } : entry));
	const weights = fields.map(({ weight }) => weight);
	const parameters: Record<string, string> = {
		query_by: fields.map(({ field }) => field).join(","),
	};

	if (weights.some((weight) => weight != null)) {
		/** Typesense ignores weights that are not integers, without an error. */
		if (!weights.every((weight) => weight != null && Number.isInteger(weight) && weight >= 0)) {
			throw new TypeError("Query weights must be non-negative integers, on all fields or none.");
		}

		parameters.query_by_weights = weights.join(",");
	}

	if (fields.some(({ prefix }) => prefix != null)) {
		parameters.prefix = fields.map(({ prefix }) => String(prefix ?? true)).join(",");
	}

	if (fields.some(({ typos }) => typos != null)) {
		parameters.num_typos = fields.map(({ typos }) => String(typos ?? 2)).join(",");
	}

	if (fields.some(({ infix }) => infix != null)) {
		parameters.infix = fields.map(({ infix }) => infix ?? "off").join(",");
	}

	return parameters;
}

/** Typesense reads the IDs of pinned and hidden hits without escaping, separated by `,` and `:`. */
function formatHitId(id: string): string {
	if (id.includes(",") || id.includes(":")) {
		throw new TypeError(`Cannot pin or hide the document "${id}", whose id contains "," or ":".`);
	}

	return id;
}

function formatPinnedHit({ id, position }: { id: string; position: number }): string {
	if (!Number.isInteger(position) || position < 1) {
		throw new TypeError(`Cannot pin the document "${id}" at position ${String(position)}.`);
	}

	return `${formatHitId(id)}:${String(position)}`;
}

const defaultMaxFacetValues = 10;

/**
 * One value more than `maxFacetValues`, to know whether a facet has more, and at least the number of ranges of each
 * facet, which Typesense would leave out otherwise. The limit applies to all facets of a search.
 */
function getFacetLimit(
	facetBy: ReadonlyArray<AnyFacetBy>,
	maxFacetValues = defaultMaxFacetValues,
): number {
	const rangeCounts = facetBy.map((entry) =>
		typeof entry === "string" || entry.ranges == null ? 0 : Object.keys(entry.ranges).length,
	);

	return Math.max(maxFacetValues + 1, ...rangeCounts);
}

type SearchParameters = Record<string, string | number | boolean>;

export function getSearchParameters(
	params: AnySearchParams,
	groupParameters?: SearchParameters,
): SearchParameters {
	const parameters = { ...getOwnParameters(params), ...groupParameters };
	const conflicts = Object.keys(params.additionalParams ?? {}).filter((key) => key in parameters);

	if (conflicts.length > 0) {
		throw new TypeError(
			`The client sets ${conflicts.map((key) => `\`${key}\``).join(", ")} itself, so \`additionalParams\` cannot.`,
		);
	}

	return { ...params.additionalParams, ...parameters };
}

/** The parameters that the client sets. */
function getOwnParameters(params: AnySearchParams): SearchParameters {
	/** Typesense would exclude the fields from those it includes. */
	if ((params.excludeFields?.length ?? 0) > 0 && (params.includeFields?.length ?? 0) > 0) {
		throw new TypeError("Cannot both include and exclude fields.");
	}

	const filter = buildFilter(
		params.filterBy as ((f: FilterBuilder<Fields>) => Condition) | undefined,
	);
	const highlightFields = (params.highlightFields ?? []).map((entry) =>
		typeof entry === "string"
			? { field: entry, full: false }
			: { field: entry.field, full: entry.full === true },
	);
	const fullHighlightFields = highlightFields.filter(({ full }) => full).map(({ field }) => field);

	return {
		q: params.q,
		...getQueryParameters(params.queryBy),
		...(filter != null ? { filter_by: filter } : undefined),
		...(params.facetBy != null && params.facetBy.length > 0
			? { facet_by: params.facetBy.map(formatFacetBy).join(",") }
			: undefined),
		/** Typesense reads the rest after the field as text, so it needs no escaping, and matches all values when empty. */
		...(params.facetQuery != null && params.facetQuery.prefix.trim() !== ""
			? { facet_query: `${params.facetQuery.field}:${params.facetQuery.prefix}` }
			: undefined),
		...(params.facetBy != null && params.facetBy.length > 0
			? { max_facet_values: getFacetLimit(params.facetBy, params.maxFacetValues) }
			: undefined),
		...(params.sortBy != null && params.sortBy.length > 0
			? { sort_by: params.sortBy.map(formatSortBy).join(",") }
			: undefined),
		/** Highlights all queried fields by default. */
		highlight_fields:
			highlightFields.length > 0 ? highlightFields.map(({ field }) => field).join(",") : "none",
		...(fullHighlightFields.length > 0
			? { highlight_full_fields: fullHighlightFields.join(",") }
			: undefined),
		...(params.highlightAffixWords != null
			? { highlight_affix_num_tokens: params.highlightAffixWords }
			: undefined),
		highlight_start_tag: highlightStartTag,
		highlight_end_tag: highlightEndTag,
		/** Leaves out the deprecated `highlights`, which repeat `highlight`. */
		enable_highlight_v1: false,
		...(params.pinnedHits != null && params.pinnedHits.length > 0
			? { pinned_hits: params.pinnedHits.map(formatPinnedHit).join(",") }
			: undefined),
		...(params.hiddenHits != null && params.hiddenHits.length > 0
			? { hidden_hits: params.hiddenHits.map(formatHitId).join(",") }
			: undefined),
		...(params.excludeFields != null && params.excludeFields.length > 0
			? { exclude_fields: params.excludeFields.join(",") }
			: undefined),
		...(params.includeFields != null && params.includeFields.length > 0
			? { include_fields: [...new Set(["id", ...params.includeFields])].join(",") }
			: undefined),
		...(params.prioritizeExactMatch != null
			? { prioritize_exact_match: params.prioritizeExactMatch }
			: undefined),
		...(params.prioritizeTokenPosition != null
			? { prioritize_token_position: params.prioritizeTokenPosition }
			: undefined),
		...(params.prioritizeNumMatchingFields != null
			? { prioritize_num_matching_fields: params.prioritizeNumMatchingFields }
			: undefined),
		...(params.textMatchType != null ? { text_match_type: params.textMatchType } : undefined),
		...(params.dropTokensThreshold != null
			? { drop_tokens_threshold: params.dropTokensThreshold }
			: undefined),
		...(params.typoTokensThreshold != null
			? { typo_tokens_threshold: params.typoTokensThreshold }
			: undefined),
		...(params.page != null ? { page: params.page } : undefined),
		...(params.perPage != null ? { per_page: params.perPage } : undefined),
	};
}

/** Additional params of a page, which searches that only count documents set themselves. */
const pageParameters = new Set(["limit", "offset", "page", "per_page"]);

/** The params that decide which documents match, which searches that count them need too. */
function getMatchingParams(
	params: AnySearchParams,
): Pick<
	AnySearchParams,
	"q" | "queryBy" | "dropTokensThreshold" | "typoTokensThreshold" | "additionalParams"
> {
	return {
		q: params.q,
		queryBy: params.queryBy,
		dropTokensThreshold: params.dropTokensThreshold,
		typoTokensThreshold: params.typoTokensThreshold,
		additionalParams: Object.fromEntries(
			Object.entries(params.additionalParams ?? {}).filter(([key]) => !pageParameters.has(key)),
		),
	};
}

const snippetSchema = v.object({ snippet: v.string(), value: v.optional(v.string()) });

/** Not read from the schema, because bundlers then cannot remove it when it is not used. */
const hitEntries = {
	document: v.unknown(),
	highlight: v.optional(v.record(v.string(), v.unknown()), {}),
	/** Only when sorting by distance. */
	geo_distance_meters: v.optional(v.record(v.string(), v.number()), {}),
	curated: v.optional(v.boolean(), false),
};

const hitSchema = v.object(hitEntries);

const defaultPerPage = 10;

function getTotalPages(found: number, perPage: number): number {
	return perPage > 0 ? Math.ceil(found / perPage) : 0;
}

const responseSchema = v.object({
	found: v.number(),
	out_of: v.number(),
	page: v.number(),
	/** Also has the value of a scoped key or a preset. */
	request_params: v.optional(v.object({ per_page: v.optional(v.number()) }), {}),
	/** Grouped searches respond with `grouped_hits` instead. */
	hits: v.optional(v.array(hitSchema), []),
	found_docs: v.optional(v.number()),
	grouped_hits: v.optional(
		v.array(
			v.object({ group_key: v.array(v.unknown()), found: v.number(), hits: v.array(hitSchema) }),
		),
		[],
	),
	facet_counts: v.optional(
		v.array(
			v.object({
				field_name: v.string(),
				counts: v.array(
					v.object({ value: v.string(), count: v.number(), highlighted: v.optional(v.string()) }),
				),
				stats: v.optional(
					v.object({
						min: v.optional(v.number()),
						max: v.optional(v.number()),
						avg: v.optional(v.number()),
						sum: v.optional(v.number()),
					}),
				),
			}),
		),
		[],
	),
});

/**
 * The paths of the highlighted fields as a tree, like `persons` with `name` and `hobbies`. For a field, whether it is
 * highlighted in full.
 */
type PathTree = Map<string, PathTree | HighlightKind>;

type HighlightKind = "snippet" | "full";

function getPathTree(highlightFields: AnySearchParams["highlightFields"] = []): PathTree {
	const root: PathTree = new Map();

	for (const entry of highlightFields) {
		const path = typeof entry === "string" ? entry : entry.field;
		const kind: HighlightKind =
			typeof entry !== "string" && entry.full === true ? "full" : "snippet";
		const keys = path.split(".");
		const last = keys.pop()!;
		let tree = root;

		for (const key of keys) {
			const node = tree.get(key);
			const child = typeof node === "object" ? node : new Map<string, PathTree | HighlightKind>();
			tree.set(key, child);
			tree = child;
		}

		tree.set(last, kind);
	}

	return root;
}

/** Follows the paths, rather than looking for snippets, which a document may also have as a field. */
function parseHighlights(value: unknown, tree: PathTree | HighlightKind): unknown {
	if (Array.isArray(value)) {
		return value.map((item: unknown) => parseHighlights(item, tree));
	}

	if (typeof tree === "string") {
		const { snippet, value: fullValue } = v.parse(snippetSchema, value);

		/** Typesense highlights short values in full in the snippet too. */
		return parseHighlight(tree === "full" ? (fullValue ?? snippet) : snippet);
	}

	const highlights: Record<string, unknown> = {};

	if (typeof value === "object" && value != null) {
		for (const [key, child] of tree) {
			const fieldValue = (value as Record<string, unknown>)[key];

			if (fieldValue != null) {
				highlights[key] = parseHighlights(fieldValue, child);
			}
		}
	}

	return highlights;
}

/** Returns `null` for a hit with an invalid document that was handled. */
type HitParser = (hit: v.InferOutput<typeof hitSchema>) => AnySearchResult["hits"][number] | null;

function createHitParser(
	collection: Collection,
	params: AnySearchParams,
	handleIssues?: HandleIssues,
): HitParser {
	const highlightTree = getPathTree(params.highlightFields);
	const parseDocument = createDocumentParser(collection, params);

	return (hit) => {
		const document = parseDocument(hit.document);

		if (!document.success) {
			if (handleIssues == null) {
				throw new v.ValiError(document.issues);
			}

			handleIssues(hit.document, document.issues);

			return null;
		}

		return {
			document: document.output as DocumentOf<Collection>,
			/** `Highlights` types them for callers, from the paths. */
			highlights: parseHighlights(
				hit.highlight,
				highlightTree,
			) as AnySearchResult["hits"][number]["highlights"],
			distances: hit.geo_distance_meters,
			isCurated: hit.curated,
		};
	};
}

function parseHits(
	hits: ReadonlyArray<v.InferOutput<typeof hitSchema>>,
	parseHit: HitParser,
): AnySearchResult["hits"] {
	return hits.map(parseHit).filter((hit) => hit != null);
}

function parseResponse(
	collection: Collection,
	params: AnySearchParams,
	data: unknown,
	handleIssues?: HandleIssues,
): {
	response: v.InferOutput<typeof responseSchema>;
	parseHit: HitParser;
	result: AnySearchResult;
} {
	const response = v.parse(responseSchema, data);
	const parseHit = createHitParser(collection, params, handleIssues);

	const maxFacetValues = params.maxFacetValues ?? defaultMaxFacetValues;
	const ranges = new Map<string, FacetRanges>();
	const facets: Record<string, Array<FacetCount>> = {};
	const facetStats: Record<string, FacetStats> = {};
	const facetHasMore: Record<string, boolean> = {};
	for (const facetBy of params.facetBy ?? []) {
		const field = typeof facetBy === "string" ? facetBy : facetBy.field;
		facets[field] = [];
		facetHasMore[field] = false;

		if (typeof facetBy !== "string" && facetBy.ranges != null) {
			ranges.set(field, facetBy.ranges);
			/** Also when Typesense leaves out the facet, like without documents. */
			facets[field] = Object.keys(facetBy.ranges).map((label) => {
				return { value: label, count: 0 };
			});
		}
	}
	for (const facet of response.facet_counts) {
		const isQueried = params.facetQuery?.field === facet.field_name;
		const counts = facet.counts.map(({ value, count, highlighted }): FacetCount =>
			isQueried
				? { value, count, highlight: parseHighlight(highlighted ?? value) }
				: { value, count },
		);
		const facetRanges = ranges.get(facet.field_name);

		if (facetRanges == null) {
			facets[facet.field_name] = counts.slice(0, maxFacetValues);
			facetHasMore[facet.field_name] = counts.length > maxFacetValues;
		} else {
			/** In the order of their definition, also ranges without documents, which Typesense leaves out. */
			facets[facet.field_name] = Object.keys(facetRanges).map((label) => {
				return { value: label, count: counts.find(({ value }) => value === label)?.count ?? 0 };
			});
		}

		const { min, max, avg, sum } = facet.stats ?? {};
		if (min != null && max != null && avg != null && sum != null) {
			facetStats[facet.field_name] = { min, max, avg, sum };
		}
	}

	const perPage = response.request_params.per_page ?? params.perPage ?? defaultPerPage;
	const result = {
		found: response.found,
		outOf: response.out_of,
		page: response.page,
		perPage,
		totalPages: getTotalPages(response.found, perPage),
		hits: parseHits(response.hits, parseHit),
		facets,
		facetStats,
		facetHasMore,
	};

	return { response, parseHit, result };
}

export function parseSearchResponse(
	collection: Collection,
	params: AnySearchParams,
	data: unknown,
	handleIssues?: HandleIssues,
): AnySearchResult {
	return parseResponse(collection, params, data, handleIssues).result;
}

export function parseGroupedSearchResponse(
	collection: Collection,
	params: AnySearchParams,
	data: unknown,
	handleIssues?: HandleIssues,
): AnyGroupedSearchResult {
	const { response, parseHit, result } = parseResponse(collection, params, data, handleIssues);
	const { hits: _hits, ...rest } = result;

	return {
		...rest,
		foundDocuments: response.found_docs ?? 0,
		groups: response.grouped_hits.map((group) => {
			return { key: group.group_key, found: group.found, hits: parseHits(group.hits, parseHit) };
		}),
	};
}

/** Typesense rejects longer query strings. Counted with escaping, so that it is never exceeded. */
const maxQueryLength = 4000;

/** Searches only read, also those that are sent with `post`. */
const defaultRetries = 2;

/** The most that Typesense returns. */
const maxPerPage = 250;

/** Typesense rejects more searches in one request, unless its `limit_multi_searches` is higher. */
const maxMultiSearches = 50;

const multiSearchErrorSchema = v.object({ code: v.number(), error: v.string() });

/** The error of a request with the status of the search. Its `cause` tells which search failed. */
function createSearchError(
	url: URL,
	search: string,
	{ code, error }: v.InferOutput<typeof multiSearchErrorSchema>,
): HttpError {
	const body = JSON.stringify({ message: error });

	return new HttpError({
		body,
		cause: new Error(`${search} failed with ${String(code)}: ${error}`),
		method: "POST",
		response: new Response(body, { status: code }),
		url: url.href,
	});
}

const multiSearchResponseSchema = v.object({ results: v.array(v.unknown()) });

const unionSearchResponseSchema = v.union([
	multiSearchErrorSchema,
	v.object({
		found: v.number(),
		out_of: v.number(),
		page: v.number(),
		hits: v.array(v.object({ ...hitEntries, search_index: v.number() })),
	}),
]);

/** What Typesense compares the sorting of union searches by. */
function getSortTypes(request: AnySearchRequest): Array<string> {
	return (request.params.sortBy ?? []).map((sortBy) => {
		if (sortBy.field === "_text_match") {
			return "_text_match";
		}

		return sortBy.from != null
			? "geopoint distance"
			: (request.collection.fields[sortBy.field]?.type ?? "unknown");
	});
}

/** Rejects what Typesense would reject or ignore, with the fields in the message. */
function assertUnionSearches(requests: ReadonlyArray<AnySearchRequest>): void {
	const [first, ...rest] = requests;

	if (first == null) {
		throw new TypeError("A union search needs at least one search.");
	}

	for (const [index, { params }] of requests.entries()) {
		if (
			(params.facetBy?.length ?? 0) > 0 ||
			params.facetQuery != null ||
			params.page != null ||
			params.perPage != null
		) {
			throw new TypeError(
				`Search ${String(index)} of the union has facets or a page, which Typesense ignores in a union search.`,
			);
		}
	}

	/** Only queries other than `*` sort by relevance. */
	if (rest.some(({ params }) => (params.q === "*") !== (first.params.q === "*"))) {
		throw new TypeError("The searches of a union must all have the query `*`, or none.");
	}

	const describe = (request: AnySearchRequest) => {
		const types = getSortTypes(request);

		return (
			(request.params.sortBy ?? [])
				.map(({ field }, index) => `${field} (${types[index]!})`)
				.join(", ") || "none"
		);
	};
	const firstTypes = getSortTypes(first).join();

	for (const [index, request] of rest.entries()) {
		if (getSortTypes(request).join() !== firstTypes) {
			throw new TypeError(
				`The searches of a union must sort by fields of the same types, but search 0 sorts by ${describe(first)}, and search ${String(index + 1)} by ${describe(request)}.`,
			);
		}
	}
}

/** @see {@link https://typesense.org/docs/latest/api/search.html} */
export function createTypesenseSearchClient(options: SearchClientOptions): TypesenseSearchClient {
	const { apiKey, fetch } = options;

	const endpoint = createEndpoint(options.url);
	const headers = createHeaders(apiKey);

	/** The options of the search, or those of the client. */
	function getRequestOptions(searchOptions: SearchOptions) {
		return {
			fetch,
			headers,
			signal: searchOptions.signal,
			timeout: searchOptions.timeout ?? options.timeout,
			attemptTimeout: searchOptions.attemptTimeout ?? options.attemptTimeout,
			retries: searchOptions.retries ?? options.retries ?? defaultRetries,
		};
	}

	function getIssuesHandler(
		name: string,
		response: { method: string; url: URL },
		searchOptions: SearchOptions,
	): HandleIssues | undefined {
		return createIssuesHandler(
			name,
			response,
			searchOptions.onInvalidDocument ?? options.onInvalidDocument,
		);
	}

	/** Sends a search that is too long for a URL, like with a filter by many IDs, in the body of a multi search. */
	async function sendSearch(
		name: string,
		parameters: Record<string, string | number | boolean>,
		searchOptions: SearchOptions,
	): Promise<SearchResponse> {
		const url = endpoint(`/collections/${segment(name)}/documents/search`, parameters);

		if (url.search.length <= maxQueryLength) {
			const { data } = await mapErrors(
				request(url, { ...getRequestOptions(searchOptions), responseType: "json" }),
				name,
			);

			return { data, method: "GET", url };
		}

		return mapErrors(sendLongSearch(name, parameters, searchOptions), name);
	}

	async function sendLongSearch(
		name: string,
		parameters: Record<string, string | number | boolean>,
		searchOptions: SearchOptions,
	): Promise<SearchResponse> {
		const url = endpoint("/multi_search");
		const { data } = await request(url, {
			...getRequestOptions(searchOptions),
			method: "post",
			json: { searches: [{ collection: name, ...parameters }] },
			responseType: "json",
			schema: multiSearchResponseSchema,
			isRepeatable: true,
		});
		const [result] = data.results;

		/** Responds with 200, and the error in the result, which callers get like that of a short search. */
		if (v.is(multiSearchErrorSchema, result)) {
			throw createSearchError(url, `The search of "${name}"`, result);
		}

		return { data: result, method: "POST", url };
	}

	async function search(
		collection: Collection,
		name: string,
		params: AnySearchParams,
		searchOptions: SearchOptions = {},
	): Promise<AnySearchResult> {
		const response = await sendSearch(name, getSearchParameters(params), searchOptions);

		return parseResponseWith(response, () =>
			parseSearchResponse(
				collection,
				params,
				response.data,
				getIssuesHandler(name, response, searchOptions),
			),
		);
	}

	async function groupedSearch(
		collection: Collection,
		name: string,
		params: AnySearchParams & { groupBy: ReadonlyArray<string>; groupLimit?: number | undefined },
		searchOptions: SearchOptions = {},
	): Promise<AnyGroupedSearchResult> {
		const { groupBy, groupLimit, ...searchParams } = params;

		/** Typesense rejects other values. */
		if (
			groupLimit != null &&
			!(Number.isInteger(groupLimit) && groupLimit >= 1 && groupLimit <= 99)
		) {
			throw new TypeError("The group limit must be an integer from 1 to 99.");
		}

		const parameters = getSearchParameters(searchParams, {
			group_by: groupBy.join(","),
			...(groupLimit != null ? { group_limit: groupLimit } : undefined),
		});

		const response = await sendSearch(name, parameters, searchOptions);

		return parseResponseWith(response, () =>
			parseGroupedSearchResponse(
				collection,
				searchParams,
				response.data,
				getIssuesHandler(name, response, searchOptions),
			),
		);
	}

	async function getDocument(
		collection: Collection,
		name: string,
		id: string,
		searchOptions: SearchOptions = {},
	): Promise<DocumentOf<Collection> | null> {
		/** Typesense cannot filter by these, and IDs often come from a URL. */
		if (id.includes("`") || id.trim() === "" || isWildcardId(id)) {
			return null;
		}

		const params: AnySearchParams = {
			q: "*",
			queryBy: [],
			filterBy: () => getFilterBuilder<AnyFields>().eq("id", id),
			perPage: 1,
		};
		const response = await sendSearch(name, getSearchParameters(params), searchOptions);
		/** Without `onInvalidDocument`, because `null` would mean that the document does not exist. */
		const result = parseResponseWith(response, () =>
			parseSearchResponse(collection, params, response.data),
		);

		return result.hits[0]?.document ?? null;
	}

	async function* searchAll(
		collection: Collection,
		name: string,
		params: Omit<AnySearchParams, "page" | "perPage">,
		searchOptions?: SearchOptions,
	): AsyncGenerator<AnySearchResult["hits"][number], void, undefined> {
		for (let page = 1; ; page++) {
			const { found, hits } = await search(
				collection,
				name,
				{ ...params, page, perPage: maxPerPage },
				searchOptions,
			);

			yield* hits;

			/** Not by the number of hits, which leaves out invalid documents. */
			if (page * maxPerPage >= found) {
				return;
			}
		}
	}

	async function multiSearch(
		requests: ReadonlyArray<AnySearchRequest>,
		searchOptions: SearchOptions = {},
	): Promise<Array<AnySearchResult>> {
		/** Typesense rejects a request without searches. */
		if (requests.length === 0) {
			return [];
		}

		const url = endpoint("/multi_search");
		const { data } = await request(url, {
			...getRequestOptions(searchOptions),
			method: "post",
			json: {
				searches: requests.map(({ name, params }) => {
					return { collection: name, ...getSearchParameters(params) };
				}),
			},
			responseType: "json",
			schema: multiSearchResponseSchema,
			isRepeatable: true,
		});

		/** Responds with 200, and an error for each search that failed. */
		return data.results.map((result, index) => {
			const { collection, name, params } = requests[index]!;

			if (v.is(multiSearchErrorSchema, result)) {
				if (isCollectionNotFound(result.code, result.error)) {
					throw new CollectionNotFoundError(name, { cause: result });
				}

				throw createSearchError(url, `Search ${String(index)} of "${name}"`, result);
			}

			return parseResponseWith({ method: "POST", url }, () =>
				parseSearchResponse(
					collection,
					params,
					result,
					getIssuesHandler(name, { method: "POST", url }, searchOptions),
				),
			);
		});
	}

	async function unionSearch(
		requests: ReadonlyArray<AnySearchRequest>,
		params: { page?: number | undefined; perPage?: number | undefined } = {},
		searchOptions: SearchOptions = {},
	): Promise<UnionSearchResult<AnySearchResult["hits"][number] & { searchIndex: number }>> {
		assertUnionSearches(requests);

		const parameters = {
			/** Otherwise Typesense responds with page 0. */
			page: params.page ?? 1,
			...(params.perPage != null ? { per_page: params.perPage } : undefined),
		};

		const url = endpoint("/multi_search", parameters);
		const { data } = await request(url, {
			...getRequestOptions(searchOptions),
			method: "post",
			json: {
				union: true,
				searches: requests.map(({ name, params: searchParams }) => {
					return { collection: name, ...getSearchParameters(searchParams) };
				}),
			},
			responseType: "json",
			schema: unionSearchResponseSchema,
			isRepeatable: true,
		});

		/** Responds with 200, and an error for the union. */
		if ("error" in data) {
			if (isCollectionNotFound(data.code, data.error)) {
				const missing = requests.find(({ name }) => data.error.includes(`\`${name}\``));
				throw new CollectionNotFoundError(
					missing?.name ?? requests.map(({ name }) => name).join(", "),
					{
						cause: data,
					},
				);
			}

			throw createSearchError(url, "The union search", data);
		}

		const parsers = requests.map(({ collection, name, params: searchParams }) =>
			createHitParser(
				collection,
				searchParams,
				getIssuesHandler(name, { method: "POST", url }, searchOptions),
			),
		);

		const perPage = params.perPage ?? defaultPerPage;

		return {
			found: data.found,
			outOf: data.out_of,
			page: data.page,
			perPage,
			totalPages: getTotalPages(data.found, perPage),
			hits: data.hits.flatMap((hit) => {
				const parseHit = parsers[hit.search_index];

				if (parseHit == null) {
					throw new Error(
						`The union search responded with a hit of the unknown search ${String(hit.search_index)}.`,
					);
				}

				const parsed = parseResponseWith({ method: "POST", url }, () => parseHit(hit));

				return parsed != null ? [{ ...parsed, searchIndex: hit.search_index }] : [];
			}),
		};
	}

	async function facetedSearch(
		collection: Collection,
		name: string,
		params: Omit<AnySearchParams, "facetBy"> & {
			facets: Readonly<Record<string, AnyFacet>>;
			addSelectedValues?: boolean | undefined;
		},
		searchOptions?: SearchOptions,
	): Promise<AnySearchResult> {
		const { addSelectedValues = true, facets, filterBy, facetQuery, ...searchParams } = params;

		const f = getFilterBuilder<AnyFields>();
		const filter = buildFilter(filterBy as ((f: FilterBuilder<Fields>) => Condition) | undefined);
		const entries = Object.entries(facets);
		const conditions = new Map(
			entries.map(([field, facet]) => [field, getFacetCondition(f, field, facet)]),
		);

		/** The filter without the selection of one facet, for its counts. */
		function getFilter(except?: string): Filter | null {
			return f.and(
				filter,
				...entries.filter(([field]) => field !== except).map(([field]) => conditions.get(field)),
			);
		}

		const disjunctive = entries.filter(([, facet]) => isDisjunctive(facet));
		/** The facet query goes to the search that counts its facet. */
		const isFacetQueryOwn = disjunctive.some(([field]) => field === facetQuery?.field);

		const [result, ...facetResults] = await multiSearch(
			[
				{
					collection,
					name,
					params: {
						...searchParams,
						filterBy: () => getFilter(),
						facetBy: entries.map(([field, facet]) => getFacetBy(field, facet)),
						facetQuery: isFacetQueryOwn ? undefined : facetQuery,
					},
				},
				...disjunctive.map(([field, facet]): AnySearchRequest => {
					return {
						collection,
						name,
						params: {
							...getMatchingParams(searchParams),
							filterBy: () => getFilter(field),
							facetBy: [getFacetBy(field, facet)],
							facetQuery: facetQuery?.field === field ? facetQuery : undefined,
							maxFacetValues: searchParams.maxFacetValues,
							perPage: 0,
						},
					};
				}),
			],
			searchOptions,
		);

		/** The counts and stats of each facet in `or` mode with a selection come from its own search. */
		const facetFields = new Set(disjunctive.map(([field]) => field));
		const merged = {
			...result!,
			facets: { ...result!.facets },
			facetStats: Object.fromEntries(
				Object.entries(result!.facetStats).filter(([field]) => !facetFields.has(field)),
			),
			facetHasMore: { ...result!.facetHasMore },
		};
		for (const [index, [field]] of disjunctive.entries()) {
			const facetResult = facetResults[index]!;
			merged.facets[field] = facetResult.facets[field] ?? [];
			merged.facetHasMore[field] = facetResult.facetHasMore[field] ?? false;

			const stats = facetResult.facetStats[field];
			if (stats != null) {
				merged.facetStats[field] = stats;
			}
		}

		if (!addSelectedValues) {
			return merged;
		}

		/**
		 * Selected values that are not in the counts are added after them. Not for the field of the facet query, which leaves
		 * out values that don't match.
		 */
		const missing = disjunctive.flatMap(([field, facet]) => {
			if (facet.ranges != null || field === facetQuery?.field) {
				return [];
			}

			/** Also of the selected values that were added, which may only differ in how they are written too. */
			const keys = new Set(
				(merged.facets[field] ?? []).map(({ value }) => getComparisonKey(collection, field, value)),
			);
			const isComplete = merged.facetHasMore[field] !== true;

			return (facet.selected ?? []).flatMap((value) => {
				const key = getComparisonKey(collection, field, value);

				/** Its documents are already counted by the other value. */
				if (keys.has(key)) {
					return [];
				}

				keys.add(key);

				const condition = getFacetCondition(f, field, { mode: "and", selected: [value] });
				/** All values were returned, so no document has another one. */
				const isKnownEmpty = condition === matchNothing || isComplete;
				const facetCount: FacetCount = { value: String(value), count: 0 };
				merged.facets[field] = [...(merged.facets[field] ?? []), facetCount];

				return [{ field, condition, facetCount, isKnownEmpty }];
			});
		});
		/** Typesense left these out, so they are counted by their own searches, only when there are any. */
		const uncounted = missing.filter(({ isKnownEmpty }) => !isKnownEmpty);

		/** One batch after the other, so that a long selection, like from a URL, doesn't flood Typesense. */
		for (let start = 0; start < uncounted.length; start += maxMultiSearches) {
			const uncountedBatch = uncounted.slice(start, start + maxMultiSearches);
			const counts = await multiSearch(
				uncountedBatch.map(({ field, condition }): AnySearchRequest => {
					return {
						collection,
						name,
						params: {
							...getMatchingParams(searchParams),
							filterBy: () => f.and(getFilter(field), condition),
							perPage: 0,
						},
					};
				}),
				searchOptions,
			);

			for (const [index, { facetCount }] of uncountedBatch.entries()) {
				facetCount.count = counts[index]!.found;
			}
		}

		return merged;
	}

	/** The results cannot be implemented without casts, because TypeScript cannot relate them to the params. */
	return {
		collection: <TCollection extends Collection>(
			collection: TCollection,
			{ name = collection.name }: CollectionNameOptions = {},
		) => {
			return {
				search: search.bind(null, collection, name),
				groupedSearch: groupedSearch.bind(null, collection, name),
				facetedSearch: facetedSearch.bind(null, collection, name),
				searchAll: searchAll.bind(null, collection, name),
				getDocument: getDocument.bind(null, collection, name),
			} as unknown as CollectionSearch<TCollection>;
		},
		multiSearch: multiSearch as unknown as TypesenseSearchClient["multiSearch"],
		unionSearch: unionSearch as unknown as TypesenseSearchClient["unionSearch"],
	};
}
