import type { Fetch } from "./request/request.ts";

export interface ClientOptions {
	url: string;
	apiKey: string;
	/**
	 * Replaces the global `fetch` for all requests, like to cache the responses of searches, or for tests. Receives a URL,
	 * and options with the `method`, `headers`, `body` and `signal`. Called again for each retry.
	 */
	fetch?: Fetch | undefined;
}

export type Endpoint = (
	path: string,
	searchParams?: Record<string, string | number | boolean | undefined>,
) => URL;

export function createEndpoint(url: string): Endpoint {
	return (path, searchParams = {}) => {
		/** Keeps the path of the URL, like of a server behind a proxy at `/typesense`. */
		const base = new URL(url);
		const endpoint = new URL(base.pathname.replace(/\/+$/, "") + path, base);

		for (const [key, value] of Object.entries(searchParams)) {
			if (value !== undefined) {
				endpoint.searchParams.set(key, String(value));
			}
		}

		return endpoint;
	};
}

/** The API key goes in a header, so that it does not end up in logs and error messages with the URL. */
export function createHeaders(apiKey: string): Record<string, string> {
	return { "x-typesense-api-key": apiKey };
}

/** Path segments like the name of a collection, which may contain characters like `/`. */
export function segment(value: string | number): string {
	return encodeURIComponent(String(value));
}
