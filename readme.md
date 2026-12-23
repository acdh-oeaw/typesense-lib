# typesense-lib

Monorepo for the `@acdh-oeaw/typesense-lib` package and an example app.

## Layout

- `packages/typesense-lib` – the `@acdh-oeaw/typesense-lib` library
- `apps/example` – example app consuming the built library (`packages/typesense-lib/dist`) via `workspace:*`

See [the package readme](packages/typesense-lib/readme.md) for how to use the library.

## Development

### Prerequisites

- [Bun](https://bun.com) 1.5 or later (CI uses the version range in `devEngines.packageManager` in `package.json`)

### Setup

```sh
bun install
```

### Scripts

```sh
bun run dev           # build packages/typesense-lib, then run the example app in watch mode
bun run build         # build packages/typesense-lib to dist (js + d.ts)
bun run test          # unit tests, without a Typesense server
bun run test:integration # tests against a Typesense server, see below
bun run lint:check    # bun lint (lint:fix to apply fixes)
bun run format:check  # bun fmt --check (format:fix to write)
bun run types:check   # bun check - the example app needs a build of packages/typesense-lib
bun run validate      # format:check + lint:check + build + types:check + test
```

The [validate workflow](.github/workflows/validate.yaml) runs `bun run validate` and the integration tests on every pull
request.

### Typesense

The integration tests and the example app need a Typesense server:

```sh
docker compose --file docker/compose.yaml up --detach --wait
bun run test:integration
bun run build && bun run --filter "@acdh-oeaw/typesense-lib-example" index # sample documents of the example app
bun run dev # http://localhost:3000
```

They use the server and API key in `docker/compose.yaml`, unless `TYPESENSE_URL` and `TYPESENSE_API_KEY` are set.

## Releases

Versioning and changelogs are managed with [changesets](https://github.com/changesets/changesets).
Only `@acdh-oeaw/typesense-lib` is released; the private example app is not versioned.

Changelog entries link to the GitHub commit, PR and author, so `changeset:version` needs a
`GITHUB_TOKEN` (with `read:user` and `repo:status` scopes), either in the environment or in `.env`.

```sh
bun run changeset:add       # describe a change (pick packages + bump type)
bun run changeset:status    # list pending changesets
bun run changeset:version   # apply changesets: bump versions, write CHANGELOG.md, update bun.lock
bun run changeset:publish   # build and publish to npm (uses npm publish under the hood)
```

On every push to `main`, the [release workflow](.github/workflows/release.yaml) either opens/updates
a "version packages" pull request (when there are pending changesets), or – once that pull request
is merged – publishes to npm via trusted publishing and creates GitHub releases.
