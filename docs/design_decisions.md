# Design decisions

These decisions explain the workflow specified in [the design](design.md) and
the [database proposal](schema.md), with detailed [security controls](security.md).
They describe the intended implementation.

## 1. Capture on card activation, before navigation

Capture the video ID, title, and static thumbnail URL when the user activates a
video card, including supported mouse and keyboard actions. Read the fields
synchronously in a delegated capture-phase listener to get the data before
leaving the page.

## 2. Process only activated cards

Do not scan or cache cards as the user scrolls. Processing only activated cards
reduces local work, memory use, and backend traffic, especially during long
scrolling sessions.

## 3. Source titles and thumbnails from the card

Read the card's full title text and static thumbnail URL, avoiding accessibility
metadata, placeholders, and hover-preview frames. `currentSrc` is a JavaScript
property identifying the browser-selected image; `img.src` is sufficient for the
supplied markup with a single image source. Direct links and autoplay can retrieve
existing observations without adding one, because those interactions generally
do not involve choosing the video from a displayed card.

## 4. Use a shared database of viewer observations

Submit observations to our backend and compare them with recent observations
from other participating viewers for the same video. This enables discovery
across viewers without repeatedly loading YouTube through a bot, which could
risk our users being rate-limited. Coverage depends on participation, so sparse
observations cannot establish that alternatives do not exist.

## 5. Detect thumbnail markers independently of quality

The presence of `_custom_N` in a thumbnail filename is our heuristic for flagging
a thumbnail variant from a single observation; two different URLs are not
required first. Within a video, use `custom_N` to distinguish numbered thumbnail
candidates, so `hq720_custom_2.jpg` and `hq720_custom_3.jpg` have different markers
while quality prefixes and file extensions do not define marker identity. A
filename such as `hq720.jpg` has no marker, which does not prove the video has
never been tested. The number identifies a candidate, not the number of variants
currently being served or an officially confirmed experiment status.

## 6. Preserve full URLs without comparing every character

Store the complete thumbnail URL for retrieval, but ignore quality/resolution
prefixes, file extensions, and query parameters when identifying `custom_N`.
These portions can describe different representations or requests for the same
thumbnail, so differences alone are not evidence of multiple variants.
Reverse-engineering reports describe `sqp` as encoded image request parameters
and `rs` as an apparent signature; neither is a documented variant identifier.
Keep both parameters in the retrieval URL rather than stripping them from the
address used to display the image.

## 7. Compare titles even without a thumbnail marker

Submit valid activated-card observations unless the original pair was recently
submitted by that installation, regardless of whether the thumbnail contains
`_custom_N`. Compare against distinct recent
titles to detect title-only variation that thumbnail-gated submission would
miss. Compare using Unicode `NFKC_Casefold`, typographic quote mapping, and
trimmed/collapsed whitespace while preserving the original text for display. A
valid title can still contribute when the thumbnail cannot be captured, with
unavailable thumbnail fields recorded as null.

## 8. Preserve observed pairings and multiple alternatives

Retain distinct title–thumbnail pairs and their first/last observation times
instead of replacing the previous observation. Multiple titles can share one
thumbnail marker, and multiple thumbnail markers can share one title, so neither
field determines the other. Display only pairings actually observed, while
allowing title-only observations to contribute without an invented thumbnail.

## 9. Compare recent observations in matching contexts

Record timestamps, source surface, and available language context, then compare
titles within matching known contexts and a rolling six-hour window, configurable
on the backend. This reduces confusion from translations, differences between
page surfaces, and old
metadata changes; unknown contexts remain separate from known-context matches.

## 10. Keep title and thumbnail findings independent

A thumbnail filename marker can trigger an immediate indicator, while a title
indicator requires multiple distinct recent titles from comparable observations,
each supported by two registered installations.
Label the title indicator "Multiple titles observed recently" without including
the configured comparison-window duration, and expose no detection-window setting
to users.
Show the collected alternatives and timestamps on the watch page, without
implying that a thumbnail marker proves the title is also being tested. Use
"No alternatives observed yet" when evidence is absent, and distinguish that
state from a failed lookup.

## 11. Keep capture lightweight and networking asynchronous

Use a Manifest V3 content script for DOM access and the watch-page UI, with an
extension service worker handling backend requests and pending submissions.
Do not block navigation while submitting or comparing observations, and store
pending state outside worker globals when it must survive suspension. Track
observations and destinations explicitly so simultaneous tabs, new-tab opening,
and stale responses cannot attach findings to the wrong video. The extension
contacts an API; database credentials remain on the server.

## 12. Make shared observations safe to retry

Assign observation IDs and atomically compare and record submissions so retries
do not duplicate records and concurrent viewers do not overwrite alternatives.
Validate incoming fields, recompute thumbnail markers on the backend, and
rate-limit submissions because client reports are untrusted. Use bounded retries
for transient failures and let YouTube navigation and playback continue even
when our backend is unavailable.

## 13. Start with URL metadata rather than image processing

Capture URL strings rather than downloading, storing, or hashing every thumbnail
image during collection. This keeps collection inexpensive and avoids extra
YouTube requests for discovery. The tradeoff is that an image may change at an
existing URL; image-content verification remains a possible later addition if
that limitation becomes material.

## 14. Normalize presentation differences in title comparison

Apply Unicode `NFKC_Casefold`, map curly quotes/apostrophes to straight ones,
collapse whitespace runs to one space, and trim both ends so those presentation
differences alone do not create title alternatives. Use a conforming backend
implementation with consistent Unicode data, while preserving original titles
for display. This policy also removes
default-ignorable characters such as variation selectors and zero-width joiners,
so some differences in emoji presentation or joined sequences intentionally
compare equally. Validate the original input against the 100-code-point limit
before normalization and keep comparison keys untruncated, since the conversion
can expand their length.

## 15. Detect wording changes without semantic equivalence testing

Compare normalized title strings directly; differently worded paraphrases remain
distinct in the MVP. Preserve punctuation type and repetition beyond explicit
normalization mappings, as well as word order, negation, and quantities, because
they can change a title's framing or claim. Avoid stemming, synonym replacement,
spelling correction, embeddings, or model calls in the current comparison path.

## 16. Validate original titles using Unicode code points

Require valid Unicode titles with 1–100 code points, no `<` or `>`, and a nonempty
normalized result, validating the original before normalization can shrink it.
Count spaces, combining marks, and compound-emoji components individually rather
than counting bytes, visible symbols, or JavaScript UTF-16 code units. This is our
explicit convention; YouTube's documented character limit does not specify its
exact Unicode algorithm, so boundary compatibility needs validation. Enforce
request-size limits and use parameterized SQL and text rendering because length
validation alone does not prevent injection or request spam.

## 17. Start with indexed observations and separate capture/receipt times

The MVP database proposal stores one row per submitted observation with an index
for recent per-video/context queries, supporting straightforward insertion and
retry deduplication, plus separate ephemeral support for corroboration. Keep capture and server receipt timestamps separate so a
delayed retry is not automatically treated as a fresh sighting. Queries still
process repeated sightings, so monitor growth and benchmark popular-video traffic
before deciding whether to add per-variant summaries. Summaries reduce read work
but introduce updates to shared rows and possible contention, so their performance
benefit is not assumed without measurement.

## 18. Preserve source titles for future comparison methods

Retain distinct original titles and their actual thumbnail pairings even when
they share a normalized key; normalization is a comparison aid, not a destructive
uniqueness rule. A future backend job can compare original title pairs with a
language model and cache classifications separately by pair and model/prompt
version, without changing card capture. Keep current results available while
model assessments are pending or unavailable, and evaluate model quality before
using it to hide alternatives. Retention limits historical reassessment, and model
judgments must not overwrite or delete the underlying evidence.

## 19. Expire detection evidence after six hours

Use a rolling six-hour capture-time window as the initial definition of recent,
balancing freshness with time to accumulate viewer observations. Require both
title alternatives or both numbered thumbnail alternatives to have support from
two registered installations within that window; a recent sighting plus one from
a week ago is insufficient.
Keep the single-marker thumbnail heuristic separate from evidence of multiple
recently served thumbnails, and expire cached findings with their evidence.
The UI says "Multiple titles observed recently" rather than exposing the duration
or claiming a confirmed active test.

## 20. Retain observations by default and review using measurements

Initially retain all accepted observations without automatic deletion, preserving
originals for debugging, comparison-rule changes, and future model assessment.
Keep this policy independent of the six-hour detection window so historical
records cannot sustain current indicators. Monitor storage growth, submission
volume, and query latency, reviewing capacity when the next 6–12 months exceed
budget, sustained query p95 exceeds an initial 100 ms target, or popular-video
queries repeatedly scan many sightings. Roughly 10,000 daily active users is a
storage-planning checkpoint under the assumptions in [the schema](schema.md), not
a measured performance limit; summaries or archival may address growth without
discarding history.

## 21. Distinguish installations without user signup or login

The extension automatically obtains a random, revocable installation token, with
no user account, name, email, signup, or login UI. Authenticate requests
and derive server-keyed video-specific pseudonyms to require two registered
installations per eligible title or thumbnail, while keeping stable installation
IDs out of retained observations. Expire corroboration links after at most six
hours plus 15 minutes and preserve installation identity during token rotation.
Multiple registrations remain possible, so enrollment limits and revocation
reduce abuse without claiming proof of unique people or truthful reports.

## 22. Deduplicate locally without treating it as proof of corroboration

Keep a bounded, six-hour local cache of successfully submitted original pairs
and coordinate submissions across tabs to reduce repeat traffic. Reuse observation
IDs for retries and preserve distinct originals even when normalized keys match.
Clearing local state or bypassing the extension defeats client deduplication,
so the backend counts distinct authenticated installation-derived pseudonyms
instead of assuming different rows mean different clients.

## 23. Bound public API resources and abuse costs

Apply the concrete body, field, rate, response, queue, and timeout budgets in
[security.md](security.md) before expensive work, covering enrollment, reads,
and writes. Use both installation and temporary network rate buckets, keep
network identifiers out of retained evidence, and never count a network bucket
as an independent contributor. Return explicit errors or truncation information
and bounded retry guidance rather than disguising incomplete results as absence
of variants. These operator controls can be tuned from measurements and do not
become extension configuration options.

## 24. Validate thumbnail destinations and extension privileges

Accept only approved HTTPS image hosts and paths whose video ID matches the
observation, and validate stored URLs again before displaying them. Preserve
accepted query parameters but reject arbitrary destinations, credentials in URLs,
and unsupported schemes; the MVP backend never fetches submitted image URLs.
Restrict permissions and message senders, use specific worker operations with
fixed API destinations, and render returned content as text. These boundaries
prevent the extension or backend from becoming an arbitrary request proxy or a
vehicle for injected HTML.

## 25. Minimize identity linkage without special video-visibility rules

Treat public, private, and unlisted videos identically, with no visibility lookup
or extra eligibility rule, as explicitly requested. This can share titles and
thumbnail URLs from restricted videos, so describe that behavior in onboarding
and privacy information. Keep credentials and short-lived corroboration/abuse
state separate from indefinitely retained video observations, omit account,
cookie, search, and referrer data, and expose no contributor identifiers in
public results. Automatic installation authentication still creates transient
linkage at the API; it is not a promise of anonymity from the operator.

## 26. Restrict operations and quarantine malicious evidence

Use private database access, HTTPS, least-privilege runtime credentials, and
separate authenticated maintenance operations for migrations and quarantine.
Exclude quarantined reports from comparisons and keep rejected payloads outside
the retain-evidence-by-default policy. Protect publishing and infrastructure
accounts with MFA, review dependencies/releases, and restrict and test backups.
Backup and log policies must not silently preserve ephemeral contributor links
beyond their intended lifetime.

## 27. Accept targeted poisoning as an MVP limitation

Keep open crowdsourced participation and explicitly accept that one actor with
multiple registered installations can fabricate corroboration against a creator.
Retain installation tokens, two-installation support, local deduplication, rate
limits, revocation, and quarantine as abuse controls without claiming they prove
independent people or truthful observations. Do not require a central collector,
automated YouTube verification, trusted contributors, or creator confirmation
before publishing otherwise eligible reports. Preserve "Multiple titles observed
recently" as the UI label, explain the crowdsourced provenance, and revisit the
trust policy if actual abuse or product requirements justify it.
