import { expect, test } from "bun:test";

/** Ignores what formatting changes, like indentation and trailing commas. */
function normalize(code: string): string {
	return code.replaceAll(/\s+/g, "").replaceAll(/,(?=[)\]}])/g, "");
}

test("the examples of `AGENTS.md` are those that are type checked", async () => {
	const docs = await Bun.file(new URL("../AGENTS.md", import.meta.url)).text();
	const source = await Bun.file(new URL("agents-examples.test-d.ts", import.meta.url)).text();

	const examples = Array.from(docs.matchAll(/```ts\n(.*?)```/gs), ([, code]) => normalize(code!));
	const regions = Array.from(
		source.matchAll(/\/\/ #region \w+\n(.*?)\/\/ #endregion/gs),
		([, code]) => normalize(code!),
	);

	expect(regions.length).toBeGreaterThan(0);
	expect(examples).toStrictEqual(regions);
});
