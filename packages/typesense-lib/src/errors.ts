import * as v from "valibot";

import { getBodyMessage, HttpError, ParseError, ValidationError } from "./request/errors.ts";

export class CollectionNotFoundError extends Error {
	override readonly name = "CollectionNotFoundError";

	constructor(collection: string, options: { cause: unknown }) {
		super(`The collection "${collection}" does not exist.`, options);
	}
}

/** Creating something that exists, like a collection with the name of another one. */
export class TypesenseConflictError extends Error {
	override readonly name = "TypesenseConflictError";
}

export interface ImportFailure {
	id?: string | undefined;
	error: string;
}

export class TypesenseImportError extends Error {
	override readonly name = "TypesenseImportError";
	readonly failures: ReadonlyArray<ImportFailure>;

	constructor(collection: string, failures: ReadonlyArray<ImportFailure>) {
		super(
			`${String(failures.length)} documents failed to import into "${collection}", like ${failures[0]?.id ?? "one"}: ${failures[0]?.error ?? ""}`,
		);
		this.failures = failures;
	}
}

/**
 * Union searches name the collection, like "`people` collection not found.", and so does deleting a collection, like "No
 * collection with name `people` found.".
 */
const namedCollectionNotFound =
	/^(?:`[^`]+` collection not found\.|No collection with name `[^`]+` found\.)$/;

/** Typesense also responds with 404 when a field does not exist, which is a bug, so the message tells them apart. */
export function isCollectionNotFound(status: number, message: string): boolean {
	return (
		status === 404 && (message === "Collection not found" || namedCollectionNotFound.test(message))
	);
}

/** Maps the errors that callers may handle, and rethrows the others, like a 400 for an invalid request, as they are. */
export async function mapErrors<T>(promise: Promise<T>, collection?: string): Promise<T> {
	try {
		return await promise;
	} catch (error) {
		if (error instanceof HttpError) {
			const message = getBodyMessage(error.body) ?? error.body;

			if (collection != null && isCollectionNotFound(error.status, message)) {
				throw new CollectionNotFoundError(collection, { cause: error });
			}

			if (error.status === 409) {
				throw new TypesenseConflictError(message, { cause: error });
			}
		}

		throw error;
	}
}

/**
 * Parses the parts of a response that depend on the collection, after the request, with the errors of the request. The
 * `cause` is the error of the first issue.
 */
export function parseResponseWith<T>(request: { method: string; url: URL }, parse: () => T): T {
	try {
		return parse();
	} catch (error) {
		const options = { cause: error, method: request.method, url: request.url.href };

		if (error instanceof v.ValiError) {
			throw new ValidationError({
				...options,
				issues: error.issues as [v.BaseIssue<unknown>, ...Array<v.BaseIssue<unknown>>],
			});
		}

		if (error instanceof SyntaxError) {
			throw new ParseError(options);
		}

		throw error;
	}
}

/** A document in a response that does not match the document schema. */
export interface InvalidDocument {
	/** The name or alias that was searched or exported. */
	collection: string;
	id: string | undefined;
	/** Its `issues` tell which fields don't match. */
	error: ValidationError;
}

export type OnInvalidDocument = (document: InvalidDocument) => void;

/** Handles the issues of a document that does not match the schema. */
export type HandleIssues = (
	document: unknown,
	issues: [v.BaseIssue<unknown>, ...Array<v.BaseIssue<unknown>>],
) => void;

/** Reports invalid documents with the error that would be thrown otherwise, or `undefined` without a callback. */
export function createIssuesHandler(
	collection: string,
	request: { method: string; url: URL },
	onInvalidDocument: OnInvalidDocument | undefined,
): HandleIssues | undefined {
	if (onInvalidDocument == null) {
		return undefined;
	}

	return (document, issues) => {
		onInvalidDocument({
			collection,
			id: getId(document),
			error: new ValidationError({ issues, method: request.method, url: request.url.href }),
		});
	};
}

export function getId(document: unknown): string | undefined {
	return typeof document === "object" &&
		document != null &&
		"id" in document &&
		typeof document.id === "string"
		? document.id
		: undefined;
}

export function isNotFound(error: unknown): boolean {
	return error instanceof HttpError && error.status === 404;
}

/** For deleting a collection that something else may have deleted already. */
export async function ignoreCollectionNotFound(promise: Promise<void>): Promise<void> {
	try {
		await promise;
	} catch (error) {
		if (!(error instanceof CollectionNotFoundError)) {
			throw error;
		}
	}
}
