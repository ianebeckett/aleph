# Security and abuse controls

This document specifies requirements for the MVP, not implemented or verified
protections. It complements the [design](design.md), [decisions](design_decisions.md),
and [database proposal](schema.md).

## Accepted MVP risk: targeted data poisoning

The MVP explicitly accepts that one malicious actor controlling multiple
registered installations can fabricate corroboration for a particular creator's
videos. Automatic tokens identify installations, not independent people or
authentic YouTube presentations. Two-installation corroboration, local
deduplication, enrollment limits, and request budgets reduce duplication and
abuse volume but do not prevent this attack.

Retain open participation with automatic installation tokens and no user login.
Do not introduce a central YouTube collector, automated verification requests,
a trusted-contributor allowlist, or creator confirmation as a publication gate.
Reports that meet validation, moderation, recency, and corroboration rules may
enter shared results without independent verification against YouTube.

Treat shared findings as crowdsourced observations, not verified experiment
status or proof that a creator is A/B testing. Keep the agreed UI label
"Multiple titles observed recently" and explain the crowdsourced nature and
potential for false reports in product documentation. Passing the corroboration
threshold is not a guarantee of truth.

Maintain the existing budgets, revocation, and quarantine controls to contain
and respond to discovered abuse. Accepting this integrity risk does not relax
injection protection, URL restrictions, privacy boundaries, or operational
resource limits. Reassess the policy if targeted poisoning occurs or a stronger
trust requirement becomes necessary; independent verification remains a future
option rather than an MVP dependency.

## Trust boundaries and corroboration

Treat page content, content-script messages, API submissions, and API responses
as untrusted. Format-valid titles and thumbnail URLs do not prove that YouTube
served them. CORS, an extension ID in a request, and a shared API key shipped in
the extension are not evidence of a genuine client or click.

The requested corroboration policy is at least two different user clients
reporting each eligible title or thumbnail within the six-hour window. Evaluate
title support independently by normalized title and thumbnail support by
`custom_N`, within the video and comparable context. Two different alternatives
each need corroboration before the shared multiple-variants indicator qualifies;
two reports of only one alternative do not establish multiple variants.

Client-side deduplication limits repeat reports from cooperative installations
but cannot establish distinct contributors on the server. Clearing local state,
changing observation UUIDs, or calling the API directly bypasses it; different
observation IDs and source IP addresses are not proof of different clients.
Do not implement the two-client policy as `COUNT(*) >= 2` or assume that repeated
reports with different thumbnail pairings independently corroborate one title.

Use automatic installation enrollment with a revocable random token; there is
no user account, signup, login UI, email, or device fingerprint. Registration in
this document means the extension automatically obtaining that installation
token, not a person authenticating. The token authenticates API requests from
the registered installation, not the person's identity or the truth of a report.

Issue a bearer token with at least 256 bits of cryptographically random entropy,
store only its digest in a separate installation registry, and send it over HTTPS
in an authorization header. The registry uses a stable random installation ID;
automatic token rotation preserves that ID, and tokens initially expire after
90 days unless renewed or revoked. Authenticate both reads and writes; bounded
renewal authenticates an existing valid token and keeps the installation ID.
Avoid infinite enrollment after revocation or rate limiting; back off and keep
local detection available. Enrollment/renewal failures never open a login prompt.

For each authenticated report, derive a video-specific pseudonym on the server:
`HMAC-SHA-256(support_secret, installation_id || video_id)`, using an unambiguous
encoding. Store it only in a short-lived corroboration table linked to the
observation, never in the indefinitely retained observation itself. Count distinct
pseudonyms per title/thumbnail group, including across different observed pairs.
Delete support records no later than six hours plus 15 minutes after receipt;
the six-hour capture-time filter always applies independently. Exclude these
ephemeral links from long-lived backups and WAL archives, or ensure their expiry
preserves that retention limit.

Keep the support secret stable while evidence is eligible. A key rotation must
invalidate old support or migrate it without letting one installation count
twice. Reject contributor IDs and pseudonyms supplied by clients; derive them
from server-verified credentials. Authentication temporarily associates an
installation with a video at the API, so this is data minimization, not anonymity
from the operator; disclose the short-lived linkage and avoid logging it.

The threshold establishes two registered installations, not two unique people.
An attacker can register multiple installations, so limit issuance and support
revocation and quarantine. Reinstallation or clearing credentials can yield a new
identity; this policy raises the cost of falsification without preventing it.

The local `_custom_N` marker indicator remains separate from shared corroboration.
It may reflect the currently captured card without claiming independent reports.

## Client-side deduplication

Use extension-local storage to remember successfully submitted exact original
title/thumbnail-marker pairs for the same video and comparison context for six
hours. Ignore URL quality and query-string differences for numbered markers;
retain the original URL in the submitted evidence. Keep unnumbered thumbnails
as an explicit unnumbered case and unavailable thumbnails as a separate case.
Distinct original title spellings must remain eligible even if normalization
groups them together, preserving source evidence for future comparison methods.

Coordinate duplicate checks and pending requests in the service worker across
tabs. Reuse the observation UUID on network retries and record successful delivery
only after acknowledgment; expire failed pending work rather than pretending it
was delivered. New observations suppressed by local dedup do not refresh server
evidence, which can reduce coverage near the six-hour boundary. Cap this local
cache at 5,000 records and evict expired/oldest records; eviction can permit repeat
reports and is another reason this mechanism cannot prove independent clients.

## Initial resource limits

These are tunable server/operator defaults, not user preferences or measured
capacity claims. Enforce limits before expensive parsing, normalization, storage,
or rendering, and apply matching bounds when the extension consumes responses.

| Resource | Initial limit |
| --- | --- |
| JSON observation request | 16 KiB decoded body; no request compression or batching in the MVP |
| Title | 1–100 original Unicode code points; no `<`, `>`, NUL, or invalid Unicode |
| Video ID | Exactly 11 ASCII letters, digits, `_`, or `-` |
| Observation ID | One valid UUID; reused on retry |
| Thumbnail URL | 4,096 UTF-8 bytes |
| Surface / language context | Enumerated surface up to 32 ASCII characters; validated language tag up to 64 ASCII characters |
| Thumbnail marker | At most 32 ASCII characters; backend-derived `custom_N` |
| Normalization version / result | Server-controlled version up to 64 ASCII characters; result up to 16 KiB UTF-8, never truncated |
| Accepted capture time | No more than 15 minutes before receipt or 2 minutes after receipt |
| Client retry lifetime | 10 minutes from capture; then abandon the submission |
| Registration per network bucket | 5/hour and 20/day; global admission initially 100/minute |
| Writes per installation | 20/minute and 200/hour, in addition to network/global limits |
| Reads per installation | 60/minute and 1,000/hour, in addition to network/global limits |
| Observation writes per network bucket | 60/minute and 1,000/hour, including rejected attempts |
| Read requests per network bucket | 180/minute and 5,000/hour |
| New candidate values per video per network bucket | 10 distinct title keys and 10 distinct numbered thumbnail markers/hour |
| Global admission budget | Initially 50 writes/second and 200 reads/second, with bounded queues |
| Comparison DB statement | 500 ms timeout; initial performance review target remains p95 of 100 ms |
| API request deadline | 2 seconds, with cancellation propagated to backend work |
| Variant response | At most 20 observed pairs and 128 KiB serialized JSON |

Rate buckets use the edge-observed network address, not caller-controlled
forwarding headers. A network bucket can contain many clients behind shared NAT;
it is only an abuse-control mechanism, never a corroboration identity. Store only
short-lived bucket state, preferably keyed using a server-secret digest; expire
it within 24 hours, coordinate key rotation with bucket expiry, and do not attach
it to permanent observations. This use of a network address is not a claim that
requests are anonymous at the transport layer.

Use `413` for oversized requests and `429` with `Retry-After` for rate limits;
use an appropriate unavailable response for global overload or timeouts. Respect
`Retry-After`, apply exponential backoff with jitter, and never retry malformed
input indefinitely. Refuse work when queues or budgets are exhausted rather than
writing unlimited reports; per-video novel-value limits are abuse controls, not
an assumption that a video can only ever have three alternatives.

Truncated responses must include a truncation flag; bounded results and timeouts
must not be represented as an exhaustive list or as no alternatives existing.
Use deterministic recency ordering, bounded cached summaries, and statement
timeouts; a row `LIMIT` after aggregation alone does not bound scan cost. The
six-hour current-evidence filter still applies to all cached results.

Accept JSON only, reject unexpected fields, and recompute derived fields on the
backend. Keep original capture time but exclude observations dated in the future
from comparisons until they enter the server-selected time window. Validate
normalization output limits against the pinned Unicode implementation before
release and reject exceptional output rather than silently truncating it.

## Thumbnail URL handling

Parse URLs using a URL parser. Initially allow only `https://i.ytimg.com` with no
username/password, fragment, or non-default port, and a literal path of the form
`/vi/<videoId>/<filename>` or `/vi_webp/<videoId>/<filename>`. The path's video ID
must match the submitted ID; reject encoded separators and traversal segments.
Allow alphanumeric/underscore/hyphen image filenames ending in `.jpg`, `.jpeg`,
`.webp`, or `.png`, and initially allow only the query parameters `sqp` and `rs`
without duplicates. Add hosts or URL forms only after validating real samples;
never use a substring check such as "contains ytimg.com."

Preserve the full accepted URL, including its signature and rendering parameters.
Validate again before assigning an image URL in the extension, and use
`referrerpolicy="no-referrer"` for alternative-thumbnail images. Unsupported or
unloaded thumbnail sources may yield a title-only observation, not an arbitrary
image URL. Do not accept HTML snippets, `data:`, `javascript:`, or blob URLs as
thumbnail sources.

The MVP backend does not fetch submitted image URLs or act as an image proxy.
Any future image fetching requires an explicit SSRF design: constrained outbound
destinations, no private/loopback/link-local addresses, redirect validation or
disabled redirects, and bounded response sizes/timeouts. URL validation cannot
establish that the referenced thumbnail exists or was actually displayed.

## Extension boundaries and safe display

- Limit content-script matches to supported YouTube pages and worker host access
  to the configured HTTPS API. Do not request browser history, cookies, or
  all-sites access, and do not inject into the page's main JavaScript world.
- Validate Chrome-provided message sender ID, tab URL/origin, supported frame,
  message type, and exact payload shape. Use specific operations such as
  `submitObservation` and `getVariants`; construct endpoint URLs in the worker.
- Do not expose arbitrary fetch, arbitrary navigation, externally connectable
  messaging, or a `window.postMessage` bridge that grants extension privileges.
- Keep any future credentials in worker-controlled storage and restrict storage
  access to trusted extension contexts; never send credentials into the page.
- Render titles and errors through `textContent` or equivalent escaped text
  nodes. Validate response types, lengths, and URLs; do not use `innerHTML`, eval,
  remote executable code, or server-supplied UI scripts. Package executable code
  with the extension and retain a restrictive extension content security policy.
- Do not let API errors or security checks block YouTube navigation or playback.

## Privacy and video visibility

Treat public, unlisted, and private videos identically, as explicitly requested.
Do not add visibility verification, account checks, or a special sharing policy
for those categories. Consequently, accepted titles/thumbnail URLs observed on
restricted videos can enter the shared dataset and be returned to other clients;
knowing a video ID is not an authorization mechanism. Explain this collection
and sharing behavior in the extension's installation/onboarding and privacy text.

Collect only video observation fields, required technical context, and the
installation credential needed for authentication/corroboration. Do not collect
YouTube accounts, cookies, search terms, or referrer/page URLs. Keep the stable
installation ID out of observation rows and never expose it to other clients.
Public result payloads contain variant data and recency, not observation UUIDs, individual click events,
source IPs, credentials, or rate-limit keys. Even without client IDs, timestamps
and logs can reveal viewing activity, so avoid logging request bodies/tokens and
give operational logs a separate, short retention policy.

Retaining accepted evidence indefinitely does not authorize indefinite retention
of raw IP logs, rejected request bodies, or abuse identifiers. Keep short-lived
abuse state separate and do not promise anonymity merely because identity fields
are absent from the observation table. An operator can quarantine malicious
evidence and exclude it from results without treating it as a valid observation
that must be retained forever.

## Database and operations

Use a private database and HTTPS API, with TLS for remote database connections.
Separate the runtime role from migration and operator roles: normal requests can
read and insert observations but cannot run DDL or perform arbitrary updates and
deletions. Controlled maintenance roles handle normalization migrations and
quarantine actions; use narrowly scoped enrollment/renewal operations for token
registry changes and never ship database credentials in the extension.

Restrict administrative endpoints with authenticated, authorized operator access
and audit their actions. Protect publishing/cloud accounts with MFA, keep secrets
outside source and logs, pin/review dependencies, and review release artifacts.
Encrypt and restrict backups, test restores, and ensure restored quarantined
records do not silently become eligible again. Configure storage/compute budget
alerts and bounded connection pools; failures must shed work rather than trigger
unbounded retries.

## Security validation before public submission access

Exercise oversized bodies and fields, malformed Unicode/JSON, malicious text and
URLs, hostname lookalikes, mismatched video IDs, timestamp skew, replayed UUIDs,
conflicting retry contents, and fabricated fresh reports. Verify local dedup
across tabs and worker restarts while demonstrating that direct API calls bypass
it. Verify message-sender checks, image URL revalidation, response caps, query
timeouts, rate-limit backoff, queue saturation, and quarantined-record exclusion.
Verify that a single authenticated installation cannot corroborate itself by
changing UUIDs or title/thumbnail pairings, and that automatic token rotation
does not create a second contributor. Check registration throttling, revocation,
short-lived support expiry, and absence of contributor IDs from public results.
Include an adversarial case in which one actor enrolls two installations and
submits the same fabricated alternative: absent moderation, it can pass the
corroboration threshold. Record that outcome as the accepted limitation, not as
evidence that client independence or report authenticity was established.

## References

- [Chrome extension security](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure)
- [Chrome cross-origin request boundaries](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests)
- [OWASP REST API security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)
- [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
