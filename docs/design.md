# YouTube title and thumbnail variant detection

## Purpose

Build a Chrome extension that shows alternative titles and thumbnails recently
observed by participating viewers for the same video. Collect the title and
thumbnail from a video card when the user activates it, then compare that pair
with observations in a central database. Independently, the presence of
`_custom_N` in the thumbnail filename flags a thumbnail variant from a single
observation, ignoring the quality or resolution prefix. Title comparison runs for
every valid captured title, including cards without a thumbnail variant marker.

The product reports observed alternatives. Different presentations can result
from A/B testing or ordinary edits, so an observation alone does not establish an
active experiment. Estimating impression shares is out of scope.

The MVP detects wording changes while ignoring selected formatting differences;
it does not determine semantic equivalence. Rewrites such as "I built this robot"
and "This robot was built by me" remain distinct without a language model.
See [design decisions](design_decisions.md) for rationale and the
[database proposal](schema.md) for storage and query details.
The [security requirements](security.md) define request budgets, trust boundaries,
and corroboration using automatic installation tokens without user login.

The MVP explicitly accepts susceptibility to targeted data poisoning by one
actor controlling multiple registered installations. Shared findings are
crowdsourced reports; the two-installation threshold does not verify that
YouTube served them. Keep open participation and the existing abuse controls,
without a central collector, automated YouTube verification, or a trusted
contributor group as a release requirement. See the [accepted risk](security.md#accepted-mvp-risk-targeted-data-poisoning).

## Workflow

```text
User activates a video card
  -> Content script snapshots the card's title and thumbnail URL
  -> Extension service worker submits the observation
  -> Backend compares and records it atomically
  -> Watch page displays recently observed alternatives
```

### 1. Capture the activated card

Install delegated listeners on the document in the capture phase. On a supported
activation, locate the enclosing video card and synchronously extract:

- Video ID from the activated destination.
- Full title text from the card's title element.
- Static thumbnail URL from the image's `currentSrc`.
- Presence of the `_custom_N` filename marker and its value, if present.
- Observation time, source surface, and available language context.

`currentSrc` is a browser-provided JavaScript property of the image element, not
an attribute expected in HTML markup. For a loaded image with only a `src`
attribute, reading `img.src` is sufficient; `currentSrc` accounts for browser
selection when responsive image sources are present. Neither property requires
an additional image request.

Capture the title and thumbnail together. Do not reconstruct a pair from separate
observations or replace either field with watch-page metadata. Whether watch-page
metadata preserves the viewer's card variant remains unverified.

Use the title element's text, avoiding accessibility labels that include channel
names, view counts, or other metadata. Select the static thumbnail rather than a
hover preview, avatar, or placeholder. Validate that the image has loaded and
belongs to the same video. If the thumbnail cannot be extracted, submit a valid
video ID and title with null thumbnail fields; this still contributes to title
detection. Do not invent a thumbnail pairing for that observation. If the video
ID or title cannot be extracted reliably, skip submission and perform a lookup
when the destination video ID is available.

The initial implementation handles:

- Primary clicks, including Ctrl/Cmd-click.
- Keyboard activation that produces a native link `click` event.
- Middle-click through `auxclick`.

Context-menu opening is an initial coverage gap. A future implementation may
capture a candidate on `contextmenu`, but opening a menu alone must not be treated
as a completed navigation.

Delegation supports dynamically inserted cards without registering a listener on
each card. There is no visibility observer, continuous card scan, per-card cache,
or image download during scrolling. Capture-phase ordering helps preserve the
card before navigation, but must be validated against YouTube's actual handlers.

### 2. Submit without delaying navigation

Immediately send the snapshot to the extension service worker. Do not prevent
navigation or wait for a network response in the page's event handler. The worker
owns the backend request so that removal of the source page does not own its
lifetime.

On supported activations with a valid video ID and title, consult a six-hour
client-local deduplication cache before submission. The presence of `_custom_N`
does not gate submission, but an already submitted original title/thumbnail-marker
pair in the same video/context can use a lookup instead of another write. Keep
distinct original titles eligible and coordinate pending submissions across tabs;
see [deduplication details](security.md#client-side-deduplication). One backend
request records an eligible observation and returns both kinds of findings.

Give each submission an observation ID for idempotent retries. Keep bounded pending
state in extension storage if it must survive worker suspension; do not depend on
worker globals alone. Expire pending state and retry transient failures with
bounded backoff.

Track observations by ID, video ID, and originating tab rather than using a single
global "last clicked video." New-tab destinations can query the backend by video
ID independently. If their lookup races the submission, refresh after the matching
submission completes or perform a bounded retry. Never carry an unrelated card
observation into a direct navigation.

### 3. Compare and record centrally

Submit a record with the following fields:

| Field | Meaning |
| --- | --- |
| `observationId` | Unique submission ID for deduplication |
| `videoId` | YouTube video identifier |
| `title` | Original title text captured from the card |
| `thumbnailUrl` | Complete observed URL, including query parameters; null if unavailable |
| `thumbnailVariantMarker` | `custom_N` from the filename, or null; recomputed by the backend |
| `observedAt` | Client observation time |
| `surface` | Home, search, recommendations, channel, or another known surface |
| `uiLanguage` | Available UI language; null if unknown |

UI language is context, not proof of the title's language. Preserve unknown values
and avoid treating differences across languages or surfaces as strong experiment
evidence.

The backend validates submissions, records its own receipt time, and inserts the
observation idempotently before comparing recent observations in the same
transaction. Retain original title–thumbnail pairs and derive `firstSeen` and
`lastSeen` from their observations; do not overwrite the previous variant.
Duplicate submission IDs must not create additional observations or refresh
their timestamps.

Compare titles independently of the thumbnail URL or marker. Maintain distinct
normalized titles and their first/last observation times, retaining links to the
original observations and any captured thumbnail pairings. Multiple titles may
share one thumbnail, and multiple thumbnails may share one title.

Normalization controls comparison and UI grouping, not which original titles
are retained. Never use a normalized title or a normalized title–thumbnail pair
as the sole uniqueness key for source observations: distinct originals that
normalize equally must remain recoverable.

Use a rolling six-hour recent-observation window, configurable on the backend,
and return its bounds with results. Do not expose a detection-window preference
in the extension, settings UI, or request parameters; all clients use the
server-selected window.
Old observations can support history, but must not be presented as evidence of a
current test. Both the viewer introducing a new pair and later viewers should
receive relevant alternatives. Validate input sizes and thumbnail hosts, and
rate-limit submissions because client reports are untrusted.

Use validated capture time (`observedAt`) for "seen recently" and server receipt
time for ingestion diagnostics and retention. Validate client timestamps against
an allowed delay and clock-skew budget; receipt time alone must not make a stale
queued observation current. Initially accept capture times at most 15 minutes
old or 2 minutes ahead of receipt, exclude future observations until their capture
time, and stop client retries after 10 minutes. These operator-controlled budgets
are specified with the other [resource limits](security.md#initial-resource-limits).

### Recent evidence and retention

At query time, include observations captured from six hours before the server's
current time through that current time. Both alternatives must have a qualifying
sighting: a title observed today and a different title last seen a week ago do
not trigger the recent-title indicator. New sightings keep a variant recent;
retries of the same observation do not extend its lifetime. This window is an
initial product choice, not a validated guarantee of an active A/B test.

For shared title results, require at least two distinct normalized keys within
the window and comparable context, each corroborated by at least two different
user clients. Likewise, each of at least two distinct `custom_N` markers needs
two-client corroboration for multiple recently observed thumbnails. A single
captured marker still
supports the separate filename-based thumbnail indicator, but does not establish
that multiple thumbnails are currently being served.

The intended threshold applies independently to titles and thumbnails, not to a
cross-product of invented pairs. Client-side deduplication reduces repeat reports
but does not establish distinct clients. Automatically enroll each installation
for a random revocable API token, with no account, signup, or login UI. The server
derives a video-specific pseudonym from the authenticated installation and counts
distinct pseudonyms per candidate title or thumbnail. Repeated reports from one
installation count once per candidate regardless of UUIDs or pairings.

Keep stable installation IDs outside retained observations and keep the
video-specific support linkage for at most six hours plus 15 minutes after
receipt. A rotating API token preserves its installation identity. This is
corroboration by registered installations, not proof of unique people or genuine
YouTube impressions; rate-limit enrollment and support revocation/quarantine
because an attacker can register multiple clients. See [the supporting
tables](schema.md#installation-authentication-and-ephemeral-corroboration).

Retain all accepted observations by default, with no automatic deletion or
24-hour TTL initially. Retention and current detection are independent: old rows
remain available for debugging, reassessment, and future model comparisons but
must not trigger recent indicators or appear as recent alternatives. Apply the
time filter even if historical observations remain physically stored, and expire
or recompute cached findings as their supporting sightings leave the window.

Monitor database/index size, submission volume, and comparison-query latency.
Review storage when projected growth exceeds the next 6–12 months of budget, and
investigate sustained comparison-query p95 latency above an initial 100 ms target
or repeated large scans for popular videos. These are review triggers, not
automatic deletion rules or measured capacity limits; see [capacity estimates
and tradeoffs](schema.md#performance-and-retention). Revisit archival, summaries,
or retention using measurements rather than committing to unlimited storage.

### 4. Display on the watch page

When the captured thumbnail filename contains `_custom_N`, show a thumbnail
variant indicator immediately, without requiring a second URL or a database
match. The backend supplies previously observed alternatives for inspection.

Independently, show "Multiple titles observed recently" when the backend has at
least two distinct recent titles in a comparable language and surface context.
Each title must meet the two-installation corroboration policy. Keep the
configured comparison-window duration out of this UI label. This works
with unnumbered thumbnails and with title-only observations. A thumbnail marker
alone does not trigger the title indicator.

The corroboration threshold does not establish independent people or truthful
reports. Preserve the agreed label and describe the crowdsourced provenance in
product documentation; do not label results as verified or confirmed A/B tests.

Show a compact indicator such as "Another title or thumbnail was recently
observed" when alternatives exist. Expanding it shows the observed pairs and
timestamps. Indicate whether the title, thumbnail candidate, or both differ.
Preserve each observed pairing; do not construct new combinations from
independently collected fields.

If there are no alternatives, use "No alternatives observed yet" while retaining
any filename-based variant indicator. A failed lookup is a separate unavailable
state, not a negative result. Direct links, autoplay, and other visits without a
captured card perform a lookup only.

This is an intentional MVP boundary: direct links and autoplay generally do not
involve choosing the video from a displayed card. They need not create a new
watch-page observation; if no historical alternatives exist, report that absence
of evidence without starting automated YouTube sampling.

Handle navigation between watch pages and discard stale responses when the
displayed video changes. Backend failures must not interfere with YouTube
navigation or playback.

## Security and collection boundaries

Apply the exact URL validation, message-sender validation, least-privilege
permissions, text-only rendering, rate limits, and operational controls in
[security.md](security.md). Keep source observations free of persistent client
identifiers and separate the installation registry and ephemeral corroboration
links from retained evidence. Quarantined observations do not participate in comparison
results, and malformed requests or rejected abuse are not evidence to retain
indefinitely.

Public, private, and unlisted videos follow the same collection and sharing
rules, as requested. No visibility verification is added; this means titles or
thumbnail URLs from restricted videos can be shared with other clients. Explain
that behavior in onboarding/privacy text, avoid collecting account information
and browsing context beyond the observation fields, and keep short-lived
operational abuse state separate from retained video evidence.

## Thumbnail variant marker

Detect thumbnail variants by the presence of `_custom_N` in the filename, where
`N` is a number. Ignore the quality/resolution portion, such as `hq720`, for this
decision. Do not require two distinct thumbnail URLs before flagging a variant.

```js
const filename = new URL(thumbnailUrl).pathname.split("/").pop();
const match = filename.match(/_(custom_\d+)\.[^.]+$/);
const thumbnailVariantMarker = match ? match[1] : null;
const hasVariantMarker = thumbnailVariantMarker !== null;
```

Examples supplied during design:

```text
i.ytimg.com/vi/a08FsiUbXqI/hq720_custom_2.jpg -> custom_2, marker present
i.ytimg.com/vi/a08FsiUbXqI/hq720_custom_3.jpg -> custom_3, marker present
i.ytimg.com/vi/7zgHQlHbArU/hq720.jpg         -> null, marker absent
```

Store the complete URL for retrieval. Within a video, group numbered thumbnail
observations by `custom_N`, ignoring quality/resolution prefixes, file extensions,
and query parameters. Titles remain part of the observed pair, so different
titles associated with the same thumbnail marker are retained separately.

Preserve `sqp` and `rs` in the original URL. Reverse-engineering reports describe
`sqp` as encoded image request parameters and `rs` as an apparent request
signature; neither is an officially documented variant identifier. A difference
in these parameters alone does not count as a new thumbnail candidate.

This filename convention is a heuristic, not an officially documented experiment
status. Marker absence means no variant was identified by this heuristic; it does
not prove the video has never been tested. The number does not establish how many
variants are currently served. Images can change at existing URLs, so retain
timestamps and original URLs alongside the marker.

## Independent title variant detection

The first title observed for a video establishes a baseline. A later title with a
different normalized key within the comparison window establishes an alternative,
even if both observations use the same unnumbered thumbnail URL. Return known
alternatives to subsequent viewers as well as the viewer supplying a new title.

Normalize titles using the comparison policy below while retaining the original
text for display. Compare within matching known language and surface contexts;
keep unknown-context observations separate from those matches. A title difference
is evidence of multiple observed titles, not proof of an active A/B test, since
ordinary edits can produce it too.

Title detection depends on collected observations, so one title means "No title
alternatives observed yet." It does not mean title testing is absent. Thumbnail
marker detection and title comparison produce independent findings.

### Title normalization

Compute `title_normalized` on the backend using one consistent policy:

1. Validate the original decoded title as valid Unicode with 1–100 code points
   and no `<` or `>` characters, before applying any normalization.
2. Apply Unicode `NFKC_Casefold`, combining compatibility normalization, full
   default case folding, and removal of default-ignorable code points.
3. Map curly quotation marks U+2018/U+2019 to ASCII apostrophe and U+201C/U+201D
   to ASCII double quote, ignoring those typographic differences.
4. Collapse runs of JavaScript-recognized whitespace, including tabs, newlines,
   and nonbreaking spaces, to one ordinary space, then trim both ends.
5. Reject an empty comparison result and retain the original title for display.

Count the original decoded string's Unicode code points, including spaces,
punctuation, combining marks, and individual components of compound emojis.
This is neither a UTF-8 byte count nor a count of visible symbols; JavaScript's
`title.length` counts UTF-16 code units and must not implement this rule.
After Unicode validation, `[...title].length` and PostgreSQL `char_length(title)`
in a UTF-8 database implement our chosen convention. YouTube documents a
100-character limit but does not specify that exact Unicode counting algorithm;
verify boundary compatibility against real titles.

Use a conforming library operation, such as ICU's
`Normalizer2.getNFKCCasefoldInstance()`, with a consistent Unicode data version
on the backend. Plain lowercasing is not equivalent, and applying NFKC followed
by case folding alone does not implement the full `NFKC_Casefold` operation.
If the normalization version changes, recompute stored comparison keys before
mixing them with keys produced under the new policy.

Reference pseudocode (`nfkcCasefold` is library-provided, not a JavaScript
built-in; input validation precedes this function):

```js
function normalizeTitle(title) {
  return nfkcCasefold(title)
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
    .replace(/\s+/gu, " ")
    .trim();
}
```

Examples of deliberately equivalent comparison values:

| Original titles | Comparison key |
| --- | --- |
| `"  MY   Video!  "`, `"My Video!"` | `"my video!"` |
| `"Straße"`, `"STRASSE"` | `"strasse"` |
| `"ＡＢＣ"`, `"ABC"` | `"abc"` |
| `"Part ①"`, `"Part 1"` | `"part 1"` |
| `It’s Working`, `It's Working` | `it's working` |

This policy intentionally merges case, compatibility, and spacing differences.
`NFKC_Casefold` also removes default-ignorable characters, including variation
selectors and zero-width joiners, so some visually different emoji presentations
or joined sequences can share a comparison key. These differences will not
trigger title alternatives, but original observations remain intact for display.

Do not add accent stripping, punctuation deletion, transliteration, word
reordering, or fuzzy matching beyond the transformations defined above. Read DOM
text directly without an additional HTML-entity decoding pass. Unicode conversion
can expand a string, so do not truncate the comparison key or apply the original
100-code-point limit to it. Normalization determines comparison identity; it is
not input sanitization or a substitute for safe text rendering.

Retain punctuation type and repetition beyond the mappings above: `Really?`,
`Really!`, and `Really?!` remain distinct, as do `Wow!` and `Wow!!!`. Preserve word
order, quantities, negation, and spelling changes instead of attempting synonym
replacement, stemming, or automatic typo correction. Compare the resulting keys
directly for the MVP.

## Future semantic comparison

Keep collection and original observations independent of the comparison method.
A future backend job can compare newly encountered original title pairs using a
language model while the existing deterministic comparison continues to work.
No change to card capture is required; API/UI additions can expose pending,
unavailable, or completed semantic assessments without blocking navigation.

Cache assessments in a separate future `title_comparisons` table keyed by the
original pair and comparison configuration, including model and prompt versions.
Store the classification, optional explanation, and assessment time separately
from source observations. Do not merge or delete originals based on a model's
judgment; changes in comparison policy should allow reassessment of retained
titles. The final table and model integration are future work, not MVP components.

Retention determines which historical titles can be reassessed. Validate model
quality on labeled title pairs, particularly negation, quantities, ambiguity,
and multilingual wording, before using assessments to suppress alternatives.

## Validation before implementation is considered reliable

- Compare captured pairs with visible cards on known active tests and ordinary
  videos, across supported surfaces and languages.
- Verify that `_custom_N` alone triggers the thumbnail indicator, that quality,
  format, and query-string differences do not change marker identity, and that
  unnumbered filenames produce no marker.
- Verify title detection with two different titles sharing an unnumbered
  thumbnail, with a shared numbered thumbnail, and with unavailable thumbnails.
  Verify that case, whitespace, canonical/compatibility equivalences, and
  default-ignorable differences merge according to the normalization policy.
  Verify that original display text is retained and unrelated title wording,
  punctuation beyond explicit normalization mappings, and emoji differences not
  erased by that policy still produce different keys. Verify that typographic quotes compare
  equally and differently worded paraphrases remain distinct.
  Verify that different thumbnails with one title do not trigger the title
  indicator, and language/surface differences are not merged into a comparable
  title group.
- Exercise primary, modified, middle, and keyboard activation; hover previews;
  dynamic cards; and missing or unloaded thumbnails.
- Verify snapshot delivery through same-tab navigation and new-tab opening,
  including lookup/submission races, multiple tabs, and worker suspension.
- Confirm atomic comparison, idempotent retries, recent-window filtering, and
  stale-response rejection when navigating between videos.
- Check both sides of the six-hour boundary, including one fresh alternative
  paired with an expired one. Verify that retained historical rows and stale
  cached results cannot keep a recent indicator active, while a new sighting can.
- Verify that originals sharing a normalized key are retained, that retries do
  not refresh observation times, and that delayed submissions are not treated as
  current merely because they arrived recently.
- Validate the 100-code-point boundary with supplementary-plane emojis and
  combining marks; reject invalid or empty input before it reaches storage.
  Confirm normalization expansion is not truncated and titles render as text.
- Check that scrolling performs no card extraction or backend submissions, and
  that capture adds no image or page requests to YouTube.
- Exercise the security cases in [security.md](security.md), including local
  deduplication bypass, forged reports, rate limits, URL attacks, response bounds,
  and quarantine exclusion. Verify that one installation cannot corroborate
  itself through multiple UUIDs, pairings, tabs, or token rotations, and that
  corroboration counts registered installations rather than claiming unique people.

## References

- [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)
- [DOM event listeners and capture](https://developer.mozilla.org/en-US/docs/Web/API/EventTarget/addEventListener)
- [Selected image URL: `currentSrc`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/currentSrc)
- [YouTube title and thumbnail testing](https://support.google.com/youtube/answer/16391400?hl=en)
- [Community reverse engineering of thumbnail parameters](https://stackoverflow.com/questions/47970110/get-link-to-video-preview-on-the-thumbnails-youtube)
- [ICU normalization and NFKC_Casefold](https://unicode-org.github.io/icu/userguide/transforms/normalization/)
- [Unicode case-folding stability and default-ignorable removal](https://unicode.org/policies/stability_policy.html)
- [JavaScript string length and Unicode code points](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/length)
