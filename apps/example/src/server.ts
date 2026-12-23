import {
	CollectionNotFoundError,
	createTypesenseSearchClient,
	type HighlightSegment,
} from "@acdh-oeaw/typesense-lib";

import { alias, lettersCollection, typesense } from "./letters.ts";

const client = createTypesenseSearchClient(typesense);

function highlight(segments: Array<HighlightSegment> | undefined, text: string): string {
	return (segments ?? [{ text, isMatch: false }])
		.map((segment) => {
			const html = Bun.escapeHTML(segment.text);

			return segment.isMatch ? `<mark>${html}</mark>` : html;
		})
		.join("");
}

async function renderResults(q: string, persons: Array<string>): Promise<string> {
	const result = await client.facetedSearch(lettersCollection, alias, {
		q: q === "" ? "*" : q,
		queryBy: ["title", "body"],
		highlightFields: ["title", "body"],
		facets: { "persons.name": { mode: "or", selected: persons } },
	});

	const facets = result.facets["persons.name"].map(({ value, count }) => {
		const name = Bun.escapeHTML(value);
		const checked = persons.includes(value) ? " checked" : "";

		return `<label><input type="checkbox" name="person" value="${name}"${checked}> ${name} (${String(count)})</label>`;
	});

	const hits = result.hits.map(({ document, highlights }) => {
		const title = highlight(highlights.title, document.title);
		const body = highlight(highlights.body, document.body);

		return `<li><h2>${title} (${String(document.year)})</h2><p>${body}</p></li>`;
	});

	return `<fieldset><legend>Persons</legend>${facets.join("")}</fieldset>
<p role="status">${String(result.found)} letters</p>
<ul>${hits.join("")}</ul>`;
}

const server = Bun.serve({
	port: process.env.PORT ?? 3000,
	routes: {
		"/": async (request) => {
			const { searchParams } = new URL(request.url);
			const q = searchParams.get("q") ?? "";

			let results: string;

			try {
				results = await renderResults(q, searchParams.getAll("person"));
			} catch (error) {
				if (!(error instanceof CollectionNotFoundError)) {
					throw error;
				}

				results = "<p>There are no letters yet. Run <code>bun run index</code>.</p>";
			}

			return new Response(
				`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Letters</title>
<main>
<h1>Letters</h1>
<form>
<label>Search <input type="search" name="q" value="${Bun.escapeHTML(q)}"></label>
<button>Search</button>
${results}
</form>
</main>
</html>`,
				{ headers: { "content-type": "text/html; charset=utf-8" } },
			);
		},
	},
});

console.log(`Listening on ${server.url.href}`);
