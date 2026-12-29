import { describe, expect, test } from "bun:test";

import * as v from "valibot";

import { defineCollection } from "./collection.ts";
import { createFakeFetch, json } from "./fake-fetch.ts";
import { createTypesenseIndexClient } from "./index-client.ts";
import { syncDocuments, type SyncDocumentsOptions } from "./sync-documents.ts";

const collection = defineCollection({
	name: "pages",
	documentSchema: v.object({
		/** Transforms the ID, which must not be compared with those that are stored. */
		id: v.pipe(
			v.string(),
			v.transform((id) => `/${id}`),
		),
		source: v.string(),
	}),
	fields: { source: {} },
});

const website = (id: string) => ({ id, source: "website" });

function sync(
	documents: Array<{ id: string; source: string }>,
	responses: Array<Response>,
	options: Partial<SyncDocumentsOptions<typeof collection>> = {},
) {
	const { fetch, calls } = createFakeFetch(responses);
	const client = createTypesenseIndexClient({ url: "http://typesense", apiKey: "key", fetch });
	const result = syncDocuments(collection, documents, {
		client,
		filterBy: (f) => f.eq("source", "website"),
		...options,
	}).catch((error: unknown) => error);

	return { calls, result };
}

const lines = (...values: Array<unknown>) =>
	new Response(values.map((value) => JSON.stringify(value)).join("\n"));

describe("syncDocuments", () => {
	test("imports the documents, and deletes others that match the filter", async () => {
		const { calls, result } = sync(
			[website("1"), website("2")],
			[
				lines({ success: true }, { success: true }),
				lines({ id: "1" }, { id: "2" }, { id: "3" }),
				json({ num_deleted: 1 }),
			],
			{ name: "pages-development" },
		);

		expect(await result).toStrictEqual({ importedCount: 2, deletedCount: 1 });
		expect(calls.map(({ method, url }) => `${method} ${url.pathname}`)).toStrictEqual([
			"POST /collections/pages-development/documents/import",
			"GET /collections/pages-development/documents/export",
			"DELETE /collections/pages-development/documents",
		]);
		expect(calls[0]!.url.searchParams.get("action")).toBe("upsert");
		expect(Object.fromEntries(calls[1]!.url.searchParams)).toStrictEqual({
			filter_by: "source:=`website`",
			include_fields: "id",
		});
		expect(calls[2]!.url.searchParams.get("filter_by")).toBe("id:=[`3`]");
	});

	test("deletes nothing without documents, unless it is allowed", async () => {
		const { calls, result } = sync([], []);
		expect(await result).toBeInstanceOf(Error);
		expect(calls).toHaveLength(0);

		const allowed = sync([], [lines({ id: "1" }), json({ num_deleted: 1 })], { allowEmpty: true });
		expect(await allowed.result).toStrictEqual({ importedCount: 0, deletedCount: 1 });
	});

	test("deletes nothing when the import fails, or without a filter", async () => {
		const failed = sync([website("1")], [lines({ success: false, id: "1", error: "Bad." })]);
		expect(await failed.result).toBeInstanceOf(Error);
		expect(failed.calls).toHaveLength(1);

		const unfiltered = sync([website("1")], [], { filterBy: () => null });
		expect(await unfiltered.result).toBeInstanceOf(Error);
		expect(unfiltered.calls).toHaveLength(0);
	});

	test("keeps the previous version of an invalid document", async () => {
		const invalid: Array<string | undefined> = [];
		const { calls, result } = sync(
			[website("1"), { id: "2" } as ReturnType<typeof website>],
			[lines({ success: true }), lines({ id: "1" }, { id: "2" })],
			{ importOptions: { onInvalidDocument: ({ id }) => invalid.push(id) } },
		);

		expect(await result).toStrictEqual({ importedCount: 1, deletedCount: 0 });
		expect(invalid).toStrictEqual(["2"]);
		expect(calls).toHaveLength(2);
	});
});
