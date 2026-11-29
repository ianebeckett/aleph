# Database proposal

This is the proposed PostgreSQL MVP schema, not an executed migration or a
benchmarked implementation. It supports the [workflow](design.md) and
[design decisions](design_decisions.md) while preserving original observations
independently of comparison rules.

## Observations

Store one row per valid card activation submitted to the backend. Duplicate
delivery of the same observation ID is a retry; a new activation may repeat a
previous title and thumbnail while adding evidence of recency.
Cooperative clients suppress repeated original pairs for six hours, so not every
click produces a row. Server-side installation counting enforces the support
threshold even if a client bypasses local deduplication, but does not establish
independent people or truthful reports. The MVP explicitly accepts targeted
poisoning by one actor operating multiple registered installations.

```sql
CREATE TABLE observations (
    id                    uuid PRIMARY KEY,
    video_id              text NOT NULL,
    title                 text COLLATE "C" NOT NULL,
    title_normalized      text COLLATE "C" NOT NULL,
    normalization_version text NOT NULL,
    moderation_status     text NOT NULL DEFAULT 'clear',
    thumbnail_url         text,
    thumbnail_marker      text,
    surface               text NOT NULL,
    ui_language           text,
    observed_at           timestamptz NOT NULL,
    received_at           timestamptz NOT NULL DEFAULT now(),

    CHECK (video_id ~ '^[A-Za-z0-9_-]{11}$'),
    CHECK (char_length(title) BETWEEN 1 AND 100),
    CHECK (title !~ '[<>]'),
    CHECK (char_length(title_normalized) > 0),
    CHECK (octet_length(title_normalized) <= 16384),
    CHECK (octet_length(normalization_version) BETWEEN 1 AND 64),
    CHECK (octet_length(surface) BETWEEN 1 AND 32),
    CHECK (ui_language IS NULL OR octet_length(ui_language) BETWEEN 1 AND 64),
    CHECK (thumbnail_url IS NULL OR octet_length(thumbnail_url) BETWEEN 1 AND 4096),
    CHECK (moderation_status IN ('clear', 'quarantined')),
    CHECK (
        thumbnail_marker IS NULL
        OR (thumbnail_marker ~ '^custom_[0-9]+$'
            AND octet_length(thumbnail_marker) <= 32)
    ),
    CHECK (
        thumbnail_url IS NOT NULL
        OR thumbnail_marker IS NULL
    )
);

CREATE INDEX observations_comparison_idx
    ON observations (video_id, surface, ui_language, observed_at DESC);
```

Use a UTF-8 database. The explicit `C` collation makes title equality exact for
stored strings, leaving deliberate case/compatibility equivalences to our own
normalization policy rather than an additional database collation rule.

### Field semantics

| Field | Purpose |
| --- | --- |
| `id` | Client-generated UUID reused on retries of one captured observation |
| `video_id` | Video identifier extracted from the activated link |
| `title` | Original decoded card title, retained unchanged |
| `title_normalized` | Backend-derived comparison key; never accepted as authoritative client input |
| `normalization_version` | Backend-controlled policy/Unicode data version used to produce the key |
| `moderation_status` | Operator-controlled `clear` or `quarantined`; clear does not itself establish corroboration |
| `thumbnail_url` | Full captured image URL, including query parameters; null if unavailable |
| `thumbnail_marker` | Backend-extracted `custom_N`; null if absent or the image was unavailable |
| `surface` | Validated card source, such as home, search, recommendations, or channel |
| `ui_language` | Available, consistently formatted language context; null when unknown |
| `observed_at` | Client capture time, validated against delay and clock-skew limits |
| `received_at` | Server-controlled ingestion time |

`moderation_status = 'clear'` means not quarantined, not independently verified.
Likewise, `supporting_clients` in the comparison query counts registered
installation-derived tags, not verified people. No collector-verification or
trusted-contributor requirement gates accepted observations or eligible results.

A non-null URL with a null marker means an unnumbered thumbnail was captured.
Two different unnumbered URLs do not independently establish thumbnail variants
under the current heuristic. Preserve both URLs as original evidence.

The marker `CHECK` permits null or the literal `custom_` followed by digits;
`~` is PostgreSQL's regex-match operator, with `^`/`$` anchoring the whole value.
It rejects malformed values, not false reports: the backend must parse and
validate the URL and its video ID before deriving the marker. Do not assume the
number establishes an experiment's status or current variant count.

### Validation and normalization

Validate the raw request before storage, including body-size limits, field types
and lengths, allowed surfaces, URL scheme/host, and timestamps. Reject invalid
Unicode and NUL characters, which PostgreSQL text cannot store. The title limit
counts Unicode code points before normalization, not UTF-8 bytes, UTF-16 code
units, or grapheme clusters (visible symbols); PostgreSQL `char_length` with
UTF-8 implements our chosen convention.

Derive `title_normalized` using the complete policy in [the design](design.md),
including `NFKC_Casefold`, typographic quote mapping, and whitespace handling.
Its purpose is comparison; `title` exists for faithful display, debugging, and
future reassessment. Keep normalized output untruncated because Unicode mappings
can expand the original input, and reject an empty normalized result.

The database's length/format constraints are a backstop, not the complete input
validator. Use parameterized SQL and render titles as text, never executable HTML.
Length limits bound individual fields; request-size limits and rate limits are
still needed to control ingress and submission volume.

## Installation authentication and ephemeral corroboration

Enrollment is automatic, with no user account or login UI. Store random
installation identities separately from video evidence, and store only digests
of high-entropy bearer tokens. Token renewal preserves the installation ID, so
rotation does not manufacture another corroborating client.

```sql
CREATE TABLE installations (
    id         uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);

CREATE TABLE installation_tokens (
    token_digest    bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
    installation_id uuid NOT NULL REFERENCES installations(id),
    expires_at      timestamptz NOT NULL,
    revoked_at      timestamptz
);

CREATE INDEX installation_tokens_installation_idx
    ON installation_tokens (installation_id);

CREATE TABLE corroboration_reports (
    observation_id   uuid PRIMARY KEY REFERENCES observations(id),
    client_video_tag bytea NOT NULL CHECK (octet_length(client_video_tag) = 32),
    expires_at       timestamptz NOT NULL
);

CREATE INDEX corroboration_reports_expiry_idx
    ON corroboration_reports (expires_at);
```

Derive `client_video_tag` as server-keyed HMAC-SHA-256 of an unambiguously encoded
installation ID and video ID after authentication. The same installation gets
the same tag for a given video across tabs, observations, and token rotation;
different videos get different tags. Neither the stable installation ID nor the
token is stored in `observations`. This separation limits persistent linkage but
does not conceal request identity from the API during submission.

Set support expiry to original server receipt time plus six hours and 15 minutes,
then delete expired support and exclude it from long-lived backups. Raw video
observations retain the no-automatic-deletion policy; ephemeral support and
credentials do not inherit it. Normal queries also enforce the six-hour capture
window, so delayed cleanup cannot prolong corroboration. Rotate the HMAC secret
only with explicit support invalidation/migration that prevents double counting.

Revoked/expired tokens and revoked installations cannot submit new reports.
Remove expired token material after the bounded renewal overlap, and give token
administration a separate restricted operation. Suspected historical reports can
be quarantined by an operator, which removes them from corroboration immediately;
revoking a token alone does not retroactively prove earlier reports false.

## Write and retry behavior

Authenticate the automatic installation token and apply the limits in
[security.md](security.md) before starting database work. Derived normalization,
thumbnail, contributor, receipt-time, and moderation fields are server-controlled;
reject unexpected client fields. API body limits and exact URL parsing remain
necessary in addition to database constraints.

Insert the validated observation with `ON CONFLICT (id) DO NOTHING`, create its
support record only when the observation was newly inserted, then read recent
comparison data in the same transaction. Do not replace an existing row
or refresh either timestamp on a retry; reject reuse of an ID with conflicting
observation contents. The UUID deduplicates delivery, not repeated observations
of the same title–thumbnail pair.

Never recreate or refresh a support record on a retry of an existing observation.
While support exists, verify the authenticated tag matches it; another client
reusing that UUID must not acquire an extra vote. After support expires, an
identical replay remains a no-op on the retained observation, not new evidence.

Do not add a uniqueness constraint on normalized titles or normalized pairs.
Different originals that normalize equally must remain recoverable, and new
sightings of an unchanged pair must contribute their own capture times. An
unknown commit outcome can therefore be retried using the same observation ID.

## Recent comparisons

Use validated `observed_at` for a rolling six-hour recent-evidence window,
configurable on the backend. `received_at` supports ingestion diagnostics and
retention but must not make an old queued observation
look freshly captured. Reject or exclude observations outside the permitted
submission age/skew budget; timestamps from clients remain untrusted assertions.

The primary index matches equality filters for video, surface, and known language
followed by a capture-time range. For example, the following query returns recent
normalized title groups for one comparable context and one normalization version:

```sql
SELECT o.title_normalized,
       MIN(o.observed_at) AS first_seen_in_window,
       MAX(o.observed_at) AS last_seen_in_window,
       COUNT(DISTINCT c.client_video_tag) AS supporting_clients
FROM observations AS o
JOIN corroboration_reports AS c ON c.observation_id = o.id
WHERE o.video_id = $1
  AND o.moderation_status = 'clear'
  AND o.surface = $2
  AND o.ui_language = $3
  AND o.normalization_version = $4
  AND o.observed_at >= $5
  AND o.observed_at <= $6
  AND c.expires_at > $6
GROUP BY o.title_normalized
HAVING COUNT(DISTINCT c.client_video_tag) >= 2;
```

Parameter `$6` is the server-selected current time and `$5` is six hours earlier
under the default configuration; `$3` is a known language. Unknown language/surface
observations remain separate from known-context matches rather than being guessed
or treated as a wildcard.
Two or more returned groups support "Multiple titles observed recently"; each
group has sightings from at least two registered installations in the window.
A fresh title and another seen only
outside the window do not qualify together. Retain access to original rows to
show actual wording and pairings without synthesizing combinations.

For thumbnails, group numbered observations by `thumbnail_marker` within the
video and relevant recent context. A marker's presence already supports the
local filename-based indicator; at least two distinct markers, each supported
by two registered installations in the window, qualify as multiple recently
observed thumbnails. Use the same distinct-tag aggregation, independent of title
pairings, and never count null markers as an alternative. Derive
pair first/last sightings from observations instead of storing every possible
title–thumbnail combination.

When changing normalization versions, recompute keys from retained originals
before mixing results. Do not use a recent cutoff based on receipt time as a
substitute for the observation-time filter.

Historical rows remain stored but do not participate in these recent queries.
Cached findings must expire or be recomputed when their supporting sightings age
out, even if no new submission arrives. Duplicate delivery of an observation
does not refresh its age; a separate valid activation supplies a new sighting.

## Performance and retention

The append-only evidence design avoids every viewer updating the same variant
row, but each submission maintains observation and ephemeral-support indexes.
Recent queries
still process matching sightings, so a popular video can require substantial
work even if it has only two titles. The index is a reasonable starting point,
not evidence of an achieved latency or throughput target.

Retain all accepted observations by default, with no automatic deletion or
24-hour TTL initially. This preserves original evidence without changing the
six-hour eligibility rule for recent comparisons. It is an initial policy to
review with measurements, not a commitment to unlimited storage forever.

Benchmark realistic submission rates and popular-video queries before adding
indexes or summary tables. A summary of distinct pairs
with first/last sightings can reduce read work, but repeated updates to popular
pairs introduce contention and require careful handling of retries and original
spellings. Keep authoritative originals separately if summaries are introduced;
never collapse them solely by normalized key.

Deleting old history does not fix scans dominated by many sightings inside the
six-hour window. Consider caching or summaries for that read load, and archival
or retention changes for historical storage cost. Preserve original title
spellings and pairings in any archive intended for future reassessment.

### Initial capacity estimates and review triggers

For planning only, assume 20 captured clicks per daily active user and 1–2 KB of
database storage per observation including indexes. Neither value is measured
user behavior or a benchmark of this schema; measure representative data before
using them for provisioning. The estimates below assume a constant active user
population, 365 days of retention, and decimal GB, excluding backups, replicas,
and transaction-log retention. Local deduplication can reduce observation counts;
installation/token registries and short-lived corroboration add separate storage
and query overhead that must be measured before provisioning.

| Daily active users | Observations/day | Average submissions/second | Storage added/year |
| ---: | ---: | ---: | ---: |
| 100 | 2,000 | 0.02 | 0.7–1.5 GB |
| 1,000 | 20,000 | 0.23 | 7–15 GB |
| 10,000 | 200,000 | 2.3 | 73–146 GB |
| 100,000 | 2,000,000 | 23 | 730–1,460 GB |

Use daily active users rather than installations, and account for traffic peaks
above these daily averages. Around 10,000 daily active users is a useful
storage-planning checkpoint under these assumptions, not a limit on PostgreSQL
capacity or a prediction of query latency. Hardware, caching, and concentration
of clicks on particular videos also affect performance.

Monitor and investigate when:

- Projected growth exceeds the next 6–12 months of the database storage budget.
- Sustained comparison-query p95 exceeds an initial 100 ms target, meaning more
  than approximately 5% of queries take longer; this excludes network/UI latency
  and is a review threshold, not a measured service guarantee.
- Popular-video queries repeatedly process large numbers of duplicate sightings.

Measure table/index sizes and inspect representative queries with
`EXPLAIN ANALYZE` before choosing retention changes. No trigger automatically
deletes historical evidence. Accepted submission age and clock-skew allowance use
the initial defaults in [security.md](security.md); the storage budget remains an
operational decision. A future evidence-deletion policy must
also account for retry deduplication and the loss of historical reassessment data.

## Future semantic assessments

A future `title_comparisons` table can reference retained original title pairs
and store model/prompt versions, classification, optional explanation, and
assessment time. Keep assessments separate from observations and cache them by
pair and comparison configuration so repeated clicks do not require model calls.
Its final schema and any normalized title registry are deferred until that
feature is needed; neither a model nor its judgments are required for MVP reads
or writes.

## Security and privacy boundaries

Requests require automatically issued installation tokens, never user signup or
login. Verify token expiry and both token/installation revocation on every read
and write; registration and renewal have separate limits, with authenticated
renewal preserving the installation ID. Keep credentials in restricted extension
storage and never return support pseudonyms or installation IDs in public results.

Evidence retention applies to valid non-abusive observations, not raw rejected
payloads or indefinite authentication/network logs. Restrict backup/WAL retention
for ephemeral support so deleted client-video links are not silently retained in
historical archives. Use separate runtime and maintenance privileges, and apply
the full [security requirements](security.md), including URL validation and
quarantine exclusion. Public, private, and unlisted videos receive the same
collection policy; this choice is disclosed rather than inferred from client
claims about visibility.

## References

- [PostgreSQL constraints](https://www.postgresql.org/docs/current/ddl-constraints.html)
- [PostgreSQL multicolumn indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html)
- [PostgreSQL character types](https://www.postgresql.org/docs/current/datatype-character.html)
- [YouTube title constraints](https://developers.google.com/youtube/data/reference/rest/v3/videos)
