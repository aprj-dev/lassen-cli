# Working on the Lassen CLI

Use Bun 1.4.5. Run `bun install --frozen-lockfile --ignore-scripts` followed by `bun run verify`. This builds the release archive, installs it in a temporary home and tests the installed command and local MCP server. Add a regression test for a changed command or protocol.

Keep the package guide in `packages/lassen-cli/README.md` in sync with command changes. Examples should work offline or start with `lassen login --read-only`. Use the loopback account in the tests. Keep credentials, real customer data, live calls, calendar changes and billing operations out of tests and examples.

The [public server](https://lassen.site/docs/api#mcp) answers pricing and setup questions. The local `lassen mcp` server prepares changes for one approved business. Preserve business and revision checks. Only the owner may review and apply a plan with setup access. See the [agent guide](https://lassen.site/docs/agent-setup.md) for the consent flow.

Use a pull request. Only increase the package version for an intended release. The main branch stages that archive for maintainer approval on npm. Never add a registry token or publish directly from a checkout.
