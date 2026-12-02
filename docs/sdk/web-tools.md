---
type: Reference
title: The web tools
description: web_fetch and web_search, the guarded fetch provider, what web_fetch takes (url, prompt, offset), how a page becomes markdown, the content extractor seam, the fifteen-minute page cache, redirects to another host, and what a host that wired nothing gets.
resource: packages/sdk/src/tools/builtins/web.ts
tags: [sdk, tools, web, network]
status: stable
---

# The web tools

Two tools reach the web, and both declare `category: 'network'`. The presets
route that category to review, and only the `unattended` preset, which requires
the sandbox to enforce network isolation, auto-approves it.

`web_search` ships no backend: a host supplies a `WebSearchProvider`. `web_fetch`
ships a guarded provider, `GuardedFetchProvider`, and this page is about what the
tool does with a page once the guard has let it through. The tool was changed to
follow the WebFetch rules set out here.

## What `web_fetch` takes

| Field | |
| --- | --- |
| `url` | An absolute http(s) URL. |
| `prompt` | **Required.** What the caller wants from the page. |
| `offset` | Optional. Character position in the page text to start reading from, for a page too long for one call. |

A URL longer than 2000 characters, one with a user name or password, and one
whose host has no dot (`localhost`, `intranet`) are refused before any request.
The last message points to a shell command such as `curl` for a local server.
`web_fetch` is for a URL the person gave or a result returned; its description says not to build one from memory. Reading a page starts with `web_fetch`; the browser tools are for a sign-in, a
page drawn by script, or a page you must click through. A non-2xx answer, an
empty body or script-only body points to the browser tools. A PDF (by its
content type or its first bytes `%PDF-`) is answered with one line saying
`web_fetch` does not read PDFs and what to do instead, not decoded bytes. In a
session that defers tools, `web_fetch` always rides the request; the agent and
workflow tools (`wait_for_task`, `agent_task_list`, `send_message`,
`stop_task`, `workflow`) ride it too while hypermode is on or an agent or
workflow run is going. A `search_tools` result is never cleared from the
conversation, so a loaded tool stays loaded.
The guard's own refusals (a non-web scheme, an address inside the host, a host
the config blocks) are unchanged, and apply to every redirect hop.

"An address inside the host" means (`isPrivateAddress`, shared with the
[monitor tool's WebSocket source](monitor-tool.md#websocket-source)): IPv4
loopback `127/8`, private `10/8`, `172.16/12` and `192.168/16`, link-local
`169.254/16` (cloud metadata), "this network" `0/8`, shared address space
(CGNAT) `100.64/10`, benchmarking `198.18/15`, IETF protocol assignments
`192.0.0/24`, multicast and reserved `224/4` and up; IPv6 loopback and `::`,
IPv4-compatible `::/96`, link-local `fe80::/10`, site-local `fec0::/10`,
unique-local `fc00::/7`, multicast `ff00::/8`, and the IPv6 forms that carry an
IPv4 address: mapped `::ffff:a.b.c.d`, translated `::ffff:0:a.b.c.d`, NAT64
`64:ff9b::/96` and 6to4 `2002::/16`, each refused when the IPv4 address inside
it is one of the above (a public one passes: that is what the prefixes are
for), plus the local-use NAT64 prefix `64:ff9b:1::/48`, which is refused whole
because its embedded address has no fixed position.

`privateAddressProblem(hostname, { resolve?, signal?, proxied? })` is the same check for a caller
that does its own fetching (a plugin download, a hooks module's `$.http.fetch`): it
resolves the name, returns the sentence for the first private answer, and fails
closed for a name that cannot be resolved or resolves to nothing. Such a caller
calls it for the first address and for every redirect hop. Behind a proxy (`proxied: true`,
which `proxyConfigured(env, host)` reads from `HTTPS_PROXY` or `HTTP_PROXY` holding an http or https address, unless `NO_PROXY` names `host`; `ALL_PROXY` and socks addresses do not count) a name
this machine cannot resolve is not refused, since the proxy resolves it; a literal address,
and a name that does resolve here to a private address, still are.

**The connection goes to the address that was checked.** A name is resolved once per hop, the
first address and each redirect, and the request connects to those addresses: a name that
answers with a public address to the check and a private one to a second lookup (DNS
rebinding) has no second answer to give. `checkedAddresses(hostname, options)` is
`privateAddressProblem` that also returns the addresses it looked at; `pinnedFetch(url, init, addresses)`
sends one request to them with a `lookup` that never asks DNS, keeping the URL's name for the
`Host` header and TLS (SNI and the certificate check stay on the name), and `pinnedLookup`
is the `lookup` itself. `GuardedFetchProvider` (`web_fetch`), the hooks module's
`$.http.fetch` and a plugin or catalog download all use them; a host that passes its own
`fetch` is handed the checked addresses as `pinnedAddresses` in the request init, and
pins in its own client or accepts the gap. Two cases are not pinned: a request that goes
through a proxy (`HTTPS_PROXY`, `HTTP_PROXY`, unless `NO_PROXY` names the host) is
resolved by the proxy and keeps the platform `fetch`, with its proxy and client-certificate
setup. `git clone` of a plugin source is pinned through Git itself: https remotes get
`http.curloptResolve=<host>:<port>:<checked addresses>` (Git 2.37 or newer; an older Git ignores
it and resolves the name again), and ssh remotes get `-o HostName=<first checked address>` with
`-o HostKeyAlias` keeping the known-hosts lookup on the name. The pinned transport does not use the
client certificate setting (`NAMZU_CLIENT_CERT`), which the platform `fetch` presents.

## What `web_search` takes

| Field | |
| --- | --- |
| `query` | What to search for. |
| `limit` | Optional. How many results to return (1 to 25). |
| `allowed_domains` | Optional. Only results from these domains. A domain also covers its subdomains; `www.`, a scheme, a path and case are ignored. |
| `blocked_domains` | Optional. Never results from these domains, same matching. |

A call that sets both lists (each non-empty) is refused before any search with `Error: Cannot specify both allowed_domains and blocked_domains in the same request`; each works alone. The tool filters the
hits by their URL host itself, so any backend works; it asks for up to three
times `limit` (at most 50) when a filter is set so `limit` is still met, and it
passes `allowedDomains` and `blockedDomains` on the `WebSearchRequest` for a
backend that can filter natively. A filtered search can still return fewer than
`limit` results. A hit whose URL cannot be read is dropped when a filter is set.

## What it returns

1. The request asks for `Accept: text/markdown, text/html, */*`.
2. A page whose content type is `text/html` becomes markdown with
   [turndown](https://github.com/mixmark-io/turndown); `style`, `script`,
   `noscript` and `iframe` elements are dropped, and at most 1 MiB of HTML is
   converted (a marker ends a longer page). Anything else is left as it is.
3. **The prompt is answered from the page by a small model**, when the host
   supplied a `WebContentExtractor` as `context.web.extract`. At most 100 000
   characters are sent; the answer says which characters it covered and the
   `offset` that reads on. The instruction tells the model the page is untrusted
   data it must not obey, and holds quotes to 125 characters.
4. With no extractor, or when the extractor cannot answer (it throws, or returns
   nothing), the **page itself** is returned as markdown, cut the same way. The
   fetch never fails because a model did.

A response that is not 2xx reports `The server returned HTTP <status> <text>`
without its body. An `offset` past the end of the page says how long the page is.

## Pages are cached for fifteen minutes

A fetched page is kept for 15 minutes under the URL that was asked for, up to
50 MiB of page text (least recently used leaves first). A second question about
the same URL, and a read-on with `offset`, do not fetch again. The cache belongs to
the fetch provider object, so one turn's or one host's pages are not another's.
Errors, redirects and non-2xx responses are not kept. The result's `data.cached`
says whether a page came from the cache.

## A redirect to another host is handed back

`web_fetch` asks the provider for `redirects: 'same-host'`. A redirect that
stays on the same site (same scheme, with `http:` to `https:` allowed, same port,
the same host up to a leading `www.`, no credentials) is followed, with every hop
checked by the guard as before. Any other redirect is **not followed**: the tool
returns a `REDIRECT DETECTED` notice with the original URL, the target the server
named, its status, and the call to make to go there (`url`, `prompt` and `offset`
repeated). The target is server-supplied and unverified, so the notice says to
fetch it only if it is plainly where the page now lives. The target is still
checked against the guard's rules before it is offered. A page that moved to
another host is not the page that was asked for, and following it silently let a
page redirect a model anywhere.

`WebFetchRequest.redirects` is `'follow'` (the default, unchanged) or
`'same-host'`; `WebFetchResult.redirect` carries a redirect that was not followed.
A provider that does not know the field follows every redirect, as before.

## What the host supplies

```ts sketch
context.web = {
  fetch: new GuardedFetchProvider({ maxBytes: 10 * 1024 * 1024 }),
  extract: {
    async extract({ instruction, body, signal, sessionId, turnId }) {
      // Run `body` under `instruction` on a small model and return the text,
      // or return undefined when you cannot.
    },
  },
}
```

`GuardedFetchProvider` still reads at most 2 MiB by default; the CLI web tool reads
10 MiB and sets `maxBytes` to that. The tool builds the instruction and
the user message, so every host asks the model the same way.

## What changed for an existing host

This is a breaking change to `web_fetch`, in `@namzu/sdk` 52:

- `prompt` is **required** in the tool's input. A model or script that called it
  with `url` alone now gets an input error.
- The default output changed. It used to be the response body as text; it is now
  the answer to `prompt` (with an extractor) or the page as markdown (without),
  cut at 100 000 characters per call, and a non-2xx status reports the status
  instead of its body.
- A redirect to another host is no longer followed.

A host that wants the old text can fetch through `context.web.fetch` itself or
register its own tool. Hosts that already supplied only `fetch` keep working and
get markdown.

The package now depends on `turndown`, loaded the first time an HTML page is
converted.
