# Lassen CLI

Use [Lassen](https://lassen.site/) to answer business calls, book appointments and connect your CRM. This CLI lets you draft a receptionist offline, inspect one approved business and prepare changes with a local MCP client.

## Try a receptionist draft

Use [Bun 1.4.5](https://bun.com/). Run these commands in a new directory so you keep any existing draft.

```sh
bun install -g @aprj.dev/lassen-cli
lassen init > receptionist.json
lassen validate receptionist.json
```

Edit the greeting and instructions, then validate the file again. These commands run locally without an account. For a one-off command, use `bunx @aprj.dev/lassen-cli --help`.

## Connect a business

```sh
lassen login --read-only
lassen status
lassen get account
```

Confirm the business in your browser and enter the approval code in the terminal that started login. Keep credentials and customer data out of chat. For another business, set `LASSEN_CONFIG_DIR` to a different private directory before signing in.

## Use an MCP client

For pricing, model comparisons and setup guidance, connect to the [public MCP server](https://lassen.site/docs/api#mcp) at `https://lassen.site/mcp` over Streamable HTTP. These tools require no sign-in. Keep private business data out of requests.

For your own business, have your client launch `lassen mcp` over stdio with the same private configuration directory as your login.

```json
{
  "mcpServers": {
    "lassen": { "command": "lassen", "args": ["mcp"] }
  }
}
```

Try asking for a draft that accepts appointments on weekdays from 9 a.m. to noon on an existing calendar. The local tools can read the business and prepare drafts. They cannot apply changes, place calls or spend credit.

Save the returned `setup` object as `setup.json`. The owner can review it privately with `lassen setup plan setup.json`. Check replaced text, time zones and omitted days before authorizing changes. Run `lassen logout` to revoke access. Restart the MCP server after a new login. Use a separate owner-controlled session for setup access, which also permits phone and billing changes.

[Setup guide](https://lassen.site/docs/agent-setup.md) · [API reference](https://lassen.site/docs/api) · [Authentication](https://lassen.site/auth.md) · [Source and releases](https://github.com/aprj-dev/lassen-cli)
