# mera-news-client

The logic of Mera News without its screens: data models, services, scoring, chat and the prompt harness.

## Where this fits

Most people want [the app](https://github.com/Mera-News/mera-app), or to [run Mera News themselves](https://github.com/Mera-News/mera-news-pod).\
This repository is for developers who change the logic the app and the pod share, or build their own host on it.

A host is the program around this package: the phone app is one, the pod is another. The host supplies the platform (storage, network, database) and builds the interface.

Mera News shows headlines and links to the publisher. It does not summarise articles. This package follows the same rule.

## Try it

Node 22.13 or later is required.

```
git clone https://github.com/Mera-News/mera-news-client.git
cd mera-news-client
npm ci
npm run test:unit
```

## A first change

[`lib/home-statement.ts`](lib/home-statement.ts) writes sentences such as "Lives in the Netherlands". Some country names that need "the" are missing from its list, for example the Isle of Man. Add them, with a small test under `test/unit`.

The app and the pod each build on a pinned commit of this package, so a merged change reaches them when they move their pin.

## Use it in your project

The package is not on npm. The `dist` branch holds the built package, one commit per build of `main`. Pin a `dist` commit by its full hash:

```
npm install "git+https://github.com/Mera-News/mera-news-client.git#<dist commit>"
```

A host that compiles TypeScript itself can pin a `main` commit instead and build `lib/` with its own toolchain.

Then pass your platform in before you use anything else: [providing a platform](docs/platform.md). Where each part of the code lives: [code layout](docs/layout.md).

## Not supported yet

- No stable API. Any commit may change what the package exports; pin a commit and read the history before you move.
- No npm releases or version tags.
- The Mera News phone app is not in this repository, and the account, subscription and notification services stay private.
- Requests to Mera Labs' servers carry the account's session, so the server sees the account with each request while it answers. No stored record links an account to a topic. The [Mera News app README](https://github.com/Mera-News/mera-app#what-is-public-and-what-is-private) lists what is public and what is private.
- News comes from a news server's GraphQL API, such as [`mera-news-data-server`](https://github.com/Mera-News/mera-news-data-server). `news-schema.gql` is the public news schema the package's news requests are checked against.

## Scripts

```
npm ci
npm run typecheck          # tsc --noEmit
npm run test:unit          # jest, unit project
npm run test:integration   # jest, integration project
npm run build              # compile lib/ to dist/lib
npm run check:node         # build, then load the package under plain Node
npm run harness:generate   # regenerate the prompt harness files
npm run codegen            # regenerate lib/generated/graphql-types.ts from schema.gql
```

`schema.gql` is a copy of the server's GraphQL schema. To target your own server, replace it with
your server's schema and run `npm run codegen`.

## Contributing

Pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Report a security problem to contact@mera.news, not in a public issue.

Follow Mera News on [LinkedIn](https://www.linkedin.com/company/mera-labs-b-v/), [Instagram](https://www.instagram.com/mera_news_nl), [X](https://x.com/meranewsnl), [YouTube](https://www.youtube.com/@MeraLabsBV) and [Reddit](https://www.reddit.com/r/MeraNews/). It is made by [Abhijeet Chakraborty](https://www.linkedin.com/in/abhijeet1403/) in Amsterdam.

## Licence and name

Copyright Mera Labs B.V.

This code is open source under the GNU Affero General Public License v3.0 (AGPL-3.0-only). See [LICENSE](LICENSE).

In short: you may run it, change it, share it and sell it. If you pass it on, changed or not, you
must offer the people who get it the source code under the same licence. If you change it and let
people use your version over a network, you must offer them its source code too. Running an unchanged
copy as a service does not require that. This summary is not the licence. The `LICENSE` file is.

[LICENSE-EXCEPTIONS.md](LICENSE-EXCEPTIONS.md) adds permissions for closed platform components and Mera News Pod plugins.

The licence does not cover the Mera News and Mera Protocol names and logos. "Mera News" is filed as an EU trademark and is not registered. See [TRADEMARK.md](TRADEMARK.md).
To use the code without sharing your own, see [COMMERCIAL.md](COMMERCIAL.md).
