import { defineCollection, type DocumentInputOf } from "@acdh-oeaw/typesense-lib";
import * as v from "valibot";

export const alias = "typesense-lib-example";

export const typesense: { url: string; apiKey: string } = {
	url: process.env.TYPESENSE_URL ?? "http://localhost:8108",
	apiKey: process.env.TYPESENSE_API_KEY ?? "typesense",
};

export const lettersCollection = defineCollection({
	documentSchema: v.object({
		id: v.string(),
		title: v.string(),
		body: v.string(),
		year: v.pipe(v.number(), v.integer()),
		persons: v.array(v.object({ name: v.string() })),
	}),
	fields: {
		title: {},
		body: {},
		year: { facet: true },
		"persons.name": { facet: true },
	},
});

export type Letter = DocumentInputOf<typeof lettersCollection>;
