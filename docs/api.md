# API

Everything the web and phone apps do goes through the server's API under `/api/v2`, so scripts
and other apps can do the same.

## Description

`GET /api/v2/openapi.json` returns an [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0)
description of the whole API. It is read from the server's own route table when first asked
for, so it always matches the version you run. Each operation says who may call it (anyone,
anyone signed in, members, or admins). Request and response bodies are described only as JSON
objects; the web app's code and the `@biblionox/api-client` package show their exact shapes.

Load it into any OpenAPI tool, for example:

```sh
curl -s https://books.example.com/api/v2/openapi.json -o biblionox-openapi.json
```

## Signing in

- **API keys**: make one under **Account, API keys**. A key can be limited to reading. Send it as
  `X-Api-Key: <key>` or `Authorization: Bearer <key>`.
- **Session tokens**: `POST /api/v2/login` with `{"username": "...", "password": "..."}` returns a
  token (and asks for the second factor when two-factor sign-in is on). Send it as
  `Authorization: Bearer <token>`.

A request without a valid token gets `401` with `WWW-Authenticate: Bearer`.

## Errors

Refusals come back with a status code and `{"error": "what went wrong"}`: `400` for a bad
request, `401` when not signed in, `403` when the account may not do it, `404` when the thing
isn't there or isn't visible to the account.

## Device protocols

E-readers and reading apps use their own protocols (OPDS, KOReader sync, Kobo sync); see
[E-readers and reading apps](/devices). Those aren't part of this description.
