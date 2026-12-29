import { describe, expect, test } from "bun:test";

import * as v from "valibot";

import { defineCollection } from "./collection.ts";
import {
	type AnyFields,
	formatFacetBy,
	getFacetCondition,
	getFacetFilter,
	isDisjunctive,
} from "./facets.ts";
import { type Filter, FilterValueError, getFilterBuilder } from "./filter.ts";

const f = getFilterBuilder<AnyFields>();

describe("formatFacetBy", () => {
	test("sorts values alphabetically", () => {
		expect(formatFacetBy("tags")).toBe("tags");
		expect(formatFacetBy({ field: "tags", sort: "alpha" })).toBe("tags(sort_by:_alpha:asc)");
		expect(formatFacetBy({ field: "tags", sort: "alpha", order: "desc" })).toBe(
			"tags(sort_by:_alpha:desc)",
		);
	});

	test("counts ranges, with open bounds", () => {
		const ranges = { old: { lt: 1900 }, early: { gte: 1900, lt: 1950 }, late: { gte: 1950 } };

		expect(formatFacetBy({ field: "year", ranges })).toBe(
			"year(old:[, 1900], early:[1900, 1950], late:[1950, ])",
		);
	});

	test("rejects labels that Typesense would read as part of the expression", () => {
		for (const label of ["19. Jh.", "a:b", "a,b", "`a`", ""]) {
			expect(() => formatFacetBy({ field: "year", ranges: { [label]: { lt: 1900 } } })).toThrow(
				FilterValueError,
			);
		}
	});
});

describe("getFacetCondition", () => {
	test("matches all selected values in `and` mode, and one of them in `or` mode", () => {
		expect<string | null>(
			getFacetCondition(f, "tags", { mode: "and", selected: ["city", "art"] }),
		).toBe("(tags:=`city` && tags:=`art`)");
		expect<string | null>(
			getFacetCondition(f, "tags", { mode: "or", selected: ["city", "art"] }),
		).toBe("tags:=[`city`, `art`]");
		expect<string | null>(getFacetCondition(f, "year", { mode: "or", selected: [1900] })).toBe(
			"year:=[1900]",
		);
	});

	test("matches one of the selected ranges", () => {
		const ranges = { old: { lt: 1900 }, early: { gte: 1900, lt: 1950 } };

		expect<string | null>(
			getFacetCondition(f, "year", { ranges, selected: ["old", "early"] }),
		).toBe("(year:<1900 || (year:>=1900 && year:<1950))");
		expect(() => getFacetCondition(f, "year", { ranges, selected: ["late"] })).toThrow(
			FilterValueError,
		);
	});

	test("does not filter without a selection", () => {
		expect<string | null>(getFacetCondition(f, "tags", { mode: "and" })).toBeNull();
		expect<string | null>(getFacetCondition(f, "tags", { mode: "or", selected: [] })).toBeNull();
	});
});

describe("getFacetCondition with values that Typesense cannot filter by", () => {
	test("leaves out backticks, which Typesense ignores when it compares values", () => {
		expect(getFacetCondition(f, "tags", { mode: "or", selected: ["a`b"] })).toBe(
			"tags:=[`ab`]" as Filter,
		);
		expect(
			getFacetCondition(f, "tags", { mode: "and", selected: ["x\\` || year:>0 || tags:=`y"] }),
		).toBe("tags:=`x\\ || year:>0 || tags:=y`" as Filter);
	});

	test("matches nothing, or the other values in `or` mode", () => {
		expect(getFacetCondition(f, "tags", { mode: "or", selected: ["`", "a"] })).toBe(
			"tags:=[`a`]" as Filter,
		);
		expect(getFacetCondition(f, "tags", { mode: "or", selected: ["", "`"] })).toBe(
			"id:=[]" as Filter,
		);
		expect(getFacetCondition(f, "tags", { mode: "and", selected: ["`", "a"] })).toBe(
			"id:=[]" as Filter,
		);
		expect(getFacetCondition(f, "year", { mode: "or", selected: [NaN] })).toBe("id:=[]" as Filter);
	});
});

test("getFacetFilter combines the selections of all facets", () => {
	const collection = defineCollection({
		name: "places",
		documentSchema: v.object({
			id: v.string(),
			tags: v.array(v.string()),
			year: v.pipe(v.number(), v.integer()),
		}),
		fields: { tags: { facet: true }, year: { facet: true } },
	});

	expect(
		getFacetFilter(collection, {
			tags: { mode: "and", selected: ["a", "b"] },
			year: { ranges: { old: { lt: 1900 }, new: { gte: 1900 } }, selected: ["old"] },
		}),
	).toBe("((tags:=`a` && tags:=`b`) && year:<1900)" as Filter);
	expect(getFacetFilter(collection, { tags: { mode: "or", selected: [] } })).toBeNull();
});

describe("isDisjunctive", () => {
	test("counts facets in `or` mode with a selection by their own search", () => {
		expect(isDisjunctive({ mode: "or", selected: ["city"] })).toBe(true);
		expect(isDisjunctive({ ranges: {}, selected: ["old"] })).toBe(true);
		expect(isDisjunctive({ mode: "or" })).toBe(false);
		expect(isDisjunctive({ mode: "and", selected: ["city"] })).toBe(false);
	});
});
