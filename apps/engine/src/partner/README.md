# Partner webhooks

The CloutLabs site uses its `X-Site-Key` to manage signed webhook endpoints under
`/v1/partner/webhooks`. Endpoint registration accepts an HTTPS URL and one or more supported outreach
events. The signing secret is returned only when the endpoint is created; store it securely.

The engine currently emits `outreach.lead_created` and `outreach.batch_sent`. See
[`docs/CLOUTLABS_API.md`](../../../../docs/CLOUTLABS_API.md) for request headers, payloads, and
signature verification.
