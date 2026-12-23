export {
	type ApiKeyAction,
	type ApiKeyInfo,
	type ApiKeyInput,
	createTypesenseAdminClient,
	isTypesenseHealthy,
	type SynonymItem,
	type SynonymSet,
	type TypesenseAdminClient,
} from "./admin-client.ts";
export {
	type Collection,
	type CollectionMetadata,
	type CollectionOf,
	type CollectionOptions,
	defineCollection,
	type DocumentInputOf,
	type DocumentOf,
	type DocumentSchema,
	type FacetField,
	type Field,
	type FieldOptions,
	type Fields,
	FieldSchemaError,
	type FieldsOptions,
	type FieldType,
	type FilterField,
	type Geopoint,
	type GeopointField,
	type HitDocument,
	type IncludeField,
	type InfixField,
	type NumberField,
	type QueryField,
	type SortField,
	type StringField,
	type TopLevelField,
} from "./collection.ts";
export {
	CollectionNotFoundError,
	type ImportFailure,
	TypesenseConflictError,
	TypesenseImportError,
} from "./errors.ts";
export type {
	FacetBy,
	FacetCount,
	FacetMode,
	FacetQuery,
	FacetRange,
	FacetRanges,
	Facets,
	FacetsOf,
	FacetStats,
} from "./facets.ts";
export {
	type Condition,
	type Filter,
	type FilterBuilder,
	FilterValueError,
	type Range,
} from "./filter.ts";
export type { HighlightSegment } from "./highlight.ts";
export type { ClientOptions } from "./http.ts";
export {
	type Alias,
	type CollectionInfo,
	createTypesenseIndexClient,
	type ImportOptions,
	type TypesenseIndexClient,
} from "./index-client.ts";
export { indexDocuments, type IndexDocumentsOptions } from "./index-documents.ts";
export {
	AbortError,
	HttpError,
	isServiceUnavailableError,
	NetworkError,
	ParseError,
	RequestError,
	TimeoutError,
	ValidationError,
} from "./request/errors.ts";
export type { Fetch } from "./request/request.ts";
export {
	createTypesenseSearchClient,
	defineSearch,
	type FacetedSearchParams,
	type GroupedSearchParams,
	type GroupedSearchResult,
	type GroupKey,
	type Highlights,
	type InfixMode,
	type QueryBy,
	type SearchGroup,
	type SearchHit,
	type SearchOptions,
	type SearchParams,
	type SearchRequest,
	type SearchResult,
	type SortBy,
	type TypesenseSearchClient,
	type UnionSearchResult,
} from "./search-client.ts";
