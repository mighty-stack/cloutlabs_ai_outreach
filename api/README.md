# CloutLabs Outreach Engine API

The current API contract is defined by [OpenAPI 3.1](./openapi.yaml). It covers engine health,
email-code staff sign-in, CloutLabs site-key operations, outreach hooks, partner webhooks, and staff
outreach tools. The detailed integration guide is [CLOUTLABS_API.md](../docs/CLOUTLABS_API.md).

## Validate and generate the reference page

From the repository root:

```bash
npm run api:lint
npx --yes @redocly/cli@2.74.0 build-docs api/openapi.yaml --config api/redocly.yaml -o api/reference.html
```

`api/reference.html` is generated from `openapi.yaml`; regenerate it after changing the contract.
Do not use the historical i-jobs route list as a description of the current service.
