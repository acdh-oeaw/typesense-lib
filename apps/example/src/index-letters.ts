import { createTypesenseIndexClient, indexDocuments } from "@acdh-oeaw/typesense-lib";

import { alias, type Letter, lettersCollection, typesense } from "./letters.ts";

const letters: Array<Letter> = [
	{
		id: "1",
		title: "Letter from Vienna",
		body: "The Danube is frozen, and the trams are late again.",
		year: 1890,
		persons: [{ name: "Anna" }, { name: "Berta" }],
	},
	{
		id: "2",
		title: "Postcard from Graz",
		body: "We climbed the Schlossberg this morning, and could see all of Styria.",
		year: 1905,
		persons: [{ name: "Berta" }],
	},
	{
		id: "3",
		title: "Letter from Innsbruck",
		body: "Snow on the mountains, but the trams run on time. <b>Greetings</b> from Tyrol.",
		year: 1911,
		persons: [{ name: "Anna" }, { name: "Clara" }],
	},
];

await indexDocuments(lettersCollection, alias, letters, {
	client: createTypesenseIndexClient(typesense),
});

console.log(`Indexed ${String(letters.length)} letters.`);
