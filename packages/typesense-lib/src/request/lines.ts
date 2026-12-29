import { AbortError, NetworkError, TimeoutError } from "./errors.ts";
import { type Fetch, isNetworkError, request } from "./request.ts";

interface RequestLinesOptions {
	fetch?: Fetch | undefined;
	headers: Record<string, string>;
	/** Milliseconds to wait for the response, and then for each part of it, or `false` for no limit. */
	timeout: number | false;
	/** Only until the response starts, because the lines that were already read cannot be read again. */
	retries?: number | undefined;
}

/**
 * Requests lines of text, and reads them as they are iterated, so that they don't need to fit into memory. The timeout
 * only runs while waiting for the server, not while the caller handles a line. The lines must be iterated, which
 * releases the connection, also when the iteration stops early.
 */
export async function requestLines(
	url: URL,
	{ fetch, headers, retries, timeout }: RequestLinesOptions,
): Promise<AsyncGenerator<string, void, undefined>> {
	const controller = new AbortController();
	const errorOptions = { method: "GET", url: url.href };

	async function withTimeout<T>(wait: () => Promise<T>): Promise<T> {
		const timer =
			timeout !== false
				? setTimeout(() => {
						controller.abort();
					}, timeout)
				: undefined;

		try {
			return await wait();
		} catch (error) {
			/** Only the timeout aborts the request. */
			if (controller.signal.aborted) {
				throw new TimeoutError({
					...errorOptions,
					cause: error instanceof AbortError ? error.cause : error,
				});
			}

			throw isNetworkError(error) ? new NetworkError({ ...errorOptions, cause: error }) : error;
		} finally {
			clearTimeout(timer);
		}
	}

	const { data: body } = await withTimeout(() =>
		request(url, {
			fetch,
			headers,
			responseType: "stream",
			retries,
			signal: controller.signal,
			timeout: false,
		}),
	);

	async function* readLines(): AsyncGenerator<string, void, undefined> {
		if (body == null) {
			return;
		}

		const reader = body.getReader();
		const decoder = new TextDecoder();
		let rest = "";

		try {
			while (true) {
				const { done, value } = await withTimeout(() => reader.read());
				const lines = (rest + decoder.decode(value, { stream: !done })).split("\n");
				rest = done ? "" : lines.pop()!;

				yield* lines.filter((line) => line !== "");

				if (done) {
					return;
				}
			}
		} finally {
			await reader.cancel().catch(() => undefined);
		}
	}

	return readLines();
}
