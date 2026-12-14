# Biblionox book-media implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement each slice. Start from the verified scrub baseline and review each slice independently.

**Goal** is to deliver and qualify all ten workstreams in the [book-media backlog](book-media-landscape.md), then turn the wider survey into a maintained compatibility and integration program.

**Architecture.** Keep Biblionox's work, edition, holding, and file relationships as the catalog model. Use its existing API, access checks, job queue, readers, and device registry. Put format translation at import, export, or protocol boundaries. Large exports and media processing use background jobs where cancellation or restart matters.

**Stack.** TypeScript, Express, Sequelize, React, Expo, the plugin SDK, Docker Compose, Vitest, and Playwright. Use the existing database and migration infrastructure.

## Release sequence

| Milestone | Deliverables | Gate |
| --- | --- | --- |
| A. Establish a release baseline | A0 verification baseline, A1 backup and restore, A2 client matrix | Restore an earlier release to an empty installation and verify catalog and account behavior. Publish artifact evidence when registry access permits it. |
| B. Ship portable collections | B1 annotation export, B2 comic lists, B3 read-along export | Third-party fixtures prove data survives export. Existing readers and client routes pass regressions. |
| C. Bring in existing libraries | C1 Audiobookshelf, C2 physical batch intake | Preview and commit are separate. Repeat imports and restarts preserve a single copy of each imported record. |
| D. Support adjacent publication types | D1 scanned PDFs, D2 periodicals, D3 articles and reference records | A clean install and an upgraded library both pass browse, search, read, export, and access tests. |
| E. Expand verified interoperability | Compatibility matrix, scoped adapters, release packaging, physical-device testing | Promote a named integration only after its per-version acceptance tests pass. |

B and C can proceed independently after A0. A2 supplies device and reader fixtures to B3. C1 and C2 establish import and preview patterns that D2 and D3 should reuse where their data contracts match. D1 can run independently after A1 establishes restore verification.

## Rules across milestones

- Preserve the current checkout, fixture logs, and live SQLite installation when creating the baseline. Run migration, import, and destructive-path tests in disposable profiles and test databases.
- Keep source media byte-for-byte intact unless an explicitly selected write operation already supports that change. Imported source paths, links, and files may be missing or partial.
- Apply the same user and library access checks to preview, commit, export, download, and jobs. A job started before a grant is revoked needs a fresh access check before publishing its result.
- Prefer versioned, documented files and protocols. Check upstream terms and license compatibility before distributing third-party code, fixtures, or media. Use generated or public-domain fixtures for automated tests.
- Default new Biblionox interfaces to dark on initial load. Verify light and black themes where the app exposes them, plus keyboard and narrow layouts.
- For schema changes, exercise old data, empty data, a second run, and interruption. For file processing, cover quota, cancellation, cleanup, and restart. Give each issue a focused regression check when existing tests miss it.

## A. Release and device foundation

### A0. Preserve and qualify the scrub baseline

**Paths** include `.github/workflows/{ci,mobile,release}.yml`, the Dockerfiles, `deploy/`, and `scripts/install-check.mjs`.

- [ ] Record the branch, prior scrub checks, tool versions, installed image IDs, and release blockers. Isolate new feature work after preserving the current local fixes.
- [ ] Run clean dependency installs, builds, lint, types, docs, leak scan, server and mobile unit suites, Chromium and WebKit, both Docker builds, and fresh install and upgrade fixtures. Preserve passed, failed, and skipped counts.
- [ ] Qualify PostgreSQL, MySQL, MariaDB, and SQL Server with the existing CI database matrix. Build and exercise both image architectures. Record physical-device and hosted-run evidence as it becomes available.
- [ ] Verify published images by pulling the chosen tag and immutable digest into a new profile and exercising the docs. Record GitHub billing, credentials, and registry permission blockers if applicable. Never use the existence of a release tag as proof of image publication.

### A1. Backup, restore, and rollback

**Paths** include `docs/install.md`, `docs/upgrade-from-listening-room.md`, and `scripts/install-check.mjs`. Add a dedicated backup guide and restore fixture alongside them.

- [ ] Define the backup inventory for SQLite and PostgreSQL, including configuration, persistent data, plugin state, and secret references. Identify separately mounted media by path and keep secrets out of logs.
- [ ] Document an idle or stopped SQLite snapshot and a consistent PostgreSQL dump. Show how to restore onto an empty target using the prior tag or digest.
- [ ] Automate a disposable restore from a seeded install. Verify an existing admin and restricted member can sign in, denied libraries remain denied, progress survives, and media links resolve. Exercise missing or wrong secret configuration with a useful operator diagnostic.
- [ ] Verify upgrade after restore and rollback onto the previous supported image using its original snapshot. Do not assume a migrated database can be opened by older code.

### A2. Reader compatibility and OPDS

**Paths** include `server/src/sync/{opds,catalog,auth}.ts`, `server/test/device-roundtrip.test.ts`, and `docs/devices.md`.

- [ ] Create a catalog fixture that includes EPUB, PDF, comic archive, non-ASCII titles, more than one page, and a restricted library.
- [ ] Exercise Thorium, KOReader, Kobo, and one mobile OPDS client. Record client version, protocol version, authentication, pagination, covers, downloads, and any progress behavior the client supports.
- [ ] Fix findings in shared catalog or auth code and add representation-specific regression checks. Verify expired credentials, a revoked grant, UTF-8 URLs, and range requests.
- [ ] Build an OPDS 2 representation if a target client needs it. Reuse catalog and access logic, give versioned discovery links, and cover the existing feed and new representation with the same fixture.

## B. Portable collections

### B1. Versioned annotation export

**Paths** include `server/src/api/annotations.ts`, `server/src/library/annotation-export.ts`, `web/src/lib/annotations.ts`, the shared API client, and `server/test/annotations.test.ts`.

- [ ] Inventory existing Markdown and Readwise CSV behavior. Capture their current response formats in regression fixtures.
- [ ] Extend the existing export route with a versioned JSON format and a selection of annotation IDs. Include work and edition identity, locator kind and value, quote, note, modification time, and format version. Use the current visibility query and preserve the old exports.
- [ ] Add a selection and download interface using existing highlights UI. Cover empty, stale, mixed-account, and revoked-library selections.
- [ ] Evaluate W3C Web Annotation separately. Add a documented translation for stable locator types with cross-reader fixtures before claiming interoperability.

### B2. Comic reading lists

**Paths** include `server/src/comics/{arcs,numbers,comicinfo}.ts`, `server/src/api/comics.ts`, `web/src/comics/ArcsPage.tsx`, and `server/test/comics.test.ts`.

- [ ] Add a Comic Book List parser and serializer. Retain source IDs, series, issue label, original order, and unresolved entries. Bound file size and entry count.
- [ ] Add preview through the comics API with matched, ambiguous, and missing rows. Scope candidates to visible library entries and require an explicit selection for ambiguous rows.
- [ ] Apply accepted entries into the existing arc ordering model. Make replay safe and report conflicts when an arc changes between preview and apply.
- [ ] Verify fractional issue numbers, duplicate issue numbers in different series, annuals, and unavailable issues. Read the exported list in a second compatible reader.

### B3. Qualify and extend EPUB Media Overlays

**Paths** include `server/src/readalong/export.ts`, `server/src/api/readalong.ts`, `server/test/readalong.test.ts`, and `docs/read-along.md`.

- [ ] Inspect the existing SMIL exporter, archive writer, and download route. Start by running EPUBCheck on representative output.
- [ ] Verify real exported playback in Thorium, including synchronized text, seeking, chapter changes, multiple tracks, and filenames with spaces or Unicode. Record supported source combinations.
- [ ] Fix demonstrated validation or playback failures using the current exporter. Cover changed inputs, stale maps, absent files, aborted downloads, and large outputs without altering originals.
- [ ] Document the export and publish its compatibility results. Re-test current in-app read-along after any exporter changes.

## C. Import existing collections

### C1. Audiobookshelf migration

**Paths** include `server/src/importers/listening-room.ts` and `calibre.ts` as precedents, the catalog, podcast and progress models, and `server/test/import.test.ts`. Add a dedicated Audiobookshelf adapter and fixture suite.

- [ ] Validate a versioned source export or read-only API fixture. Define explicit mappings for library, series, title, edition, media paths, tracks, chapters, user and per-user progress. Keep existing passwords out of the migration contract.
- [ ] Add a preview with mapped and unresolved items, duplicates, unavailable files, target-account mapping, chapter differences, and a warning if files are outside mapped libraries.
- [ ] Commit approved entries through the existing catalog and progress services. Use the source-instance and source-record IDs for replay. Recheck access, changed target data and path maps at commit.
- [ ] Verify two users with dissimilar progress, a second import, a restarted import, multi-file audio, and one read-only source. Qualify podcast subscriptions and episode history from separate fixtures before including them in this adapter.

### C2. Physical-library batch intake

**Paths** include `server/src/physical/{isbn,catalogue}.ts`, `server/src/api/physical.ts`, `web/src/tools/PhysicalPage.tsx`, and `server/test/physical.test.ts`.

- [ ] Define a CSV header and example for ISBN or other barcode, edition title and contributors, copy identifier, and location. Report bad rows, duplicate copy IDs, and ambiguous editions.
- [ ] Use the existing edition matching and physical holding services. Preview copies independently of editions and apply selected rows with replay protection.
- [ ] Provide a round-trip export with stable copy IDs and locations. Verify two copies of one edition, separate loans, multiple scans of the same copy, quoted CSV fields, and unknown ISBNs.

## D. Extend supported media workflows

### D1. Scanned PDF OCR

**Paths** include the job queue, existing PDF and indexing paths, the SDK if the worker needs a documented extension point, and `deploy/`.

- [ ] Qualify OCRmyPDF and Tesseract on a public-domain or generated scanned PDF. Define limits for pages, size, duration, writing location, and supported language packs.
- [ ] Add a job for an authorized PDF holding. Produce a searchable derivative using an optional worker. Surface pending, running, cancelled, and failed states plus page diagnostics where the engine supplies them.
- [ ] Index successful derivatives using the existing PDF search path. Make the derivative available for download or explicit promotion. Preserve the source file and its identity.
- [ ] Verify expected OCR terms, mixed text and scanned pages, optional worker absence, timeouts, concurrent requests, and cleanup after cancellation.

### D2. Periodicals and serials

**Paths** include `server/src/library/catalog.ts`, database migrations, library and search routes, the shared API client, and the existing web library views.

- [ ] Define a magazine-title relationship with per-issue date, volume, issue label, cover, and file holding. Reuse existing series and work fields where they can preserve the semantics. Add only the fields required by the dated fixture.
- [ ] Ingest issues with stable ordering from metadata and supported folder naming. Add title and issue views, recent-issue browsing, and library filters.
- [ ] Verify special issues with no number, identical issue labels in separate titles, backdated issues, and reading progress independently per issue. Verify that books, comic series, and manga preserve their current ordering after upgrade.

### D3. Articles and reference records

**Paths** include the catalog and search modules, importer boundary, web library views, and shared API client. Add adapter modules only after file formats and mappings are verified.

- [ ] Define generated fixtures for a saved article, a feed issue, and a citation-bearing PDF. Preserve bibliographic identity, source URL, attribution, date, and an optional attachment.
- [ ] Add local preview and import for the fixtures. Reuse the catalog where the data fits and store references and attachments through established services. Verify duplicate prevention and a missing attachment.
- [ ] Qualify Wallabag exports and Zotero bibliographic records. Add read-only file adapters in that order once fixtures prove stable mapping. Verify identifier conflicts, differing versions of an article, missing dates, and source attribution.
- [ ] Add RSS ingestion only after the local feed fixture is accepted. Make scheduled ingestion opt-in and verify replays, altered feed entries, and source removal.

## E. Process the full ecosystem survey

The 87 entries in the landscape are the candidate register. During execution, assign **each entry** a disposition, version or format, evidence link, and owner by route. Keep duplicate forks grouped for comparison and retain individual version evidence for each client or importer claimed. This plan assumes “everything” means delivering the ten workstreams and evaluating every surveyed entry for a supported integration, a fixture, or a product reference.

| Survey group | Build and verification route |
| --- | --- |
| Library servers | Run shared folder, metadata, progress, and library-grant scenarios against the closest documented exports. Prioritize Audiobookshelf, Calibre lineage, Kavita, Komga, and Storyteller. Add a native adapter when the shared interchange loses a material field. |
| Readers and devices | Use the OPDS and export matrix from A2 and B3. Record support by operation and version. Separate read-only catalog access, progress sync, offline downloads, and reading settings. |
| Acquisition and audio tools | Reuse Biblionox's inbox, tagging, chapters, and job boundaries. Exercise local paths and published handoff formats with owned fixture media. Compare option defaults and failure messages with specialist tools. |
| Printed-book and institutional systems | Prefer CSV and identifiers. Add MARC handling as a separate adapter if library fixtures prove a use case. Preserve copy identity and lending boundaries. |
| Podcast, tracking, and article services | Prefer existing OPML, CSV and public client contracts. Maintain a field mapping for subscriptions, progress, status, scores, and highlights, including the direction of sync. |
| Public catalogs and standards | Use allowable public-domain or generated fixtures for integration tests. Record attribution and any service access conditions. Run structural conformance checks where tools exist. |

- [ ] Put every survey entry into one of four dispositions: verified via an existing interface, candidate for a new adapter, test or benchmark reference, or product reference.
- [ ] For each new adapter, name the supported operations and versions, prepare a versioned fixture, document the source contract, and attach an interoperability test. Make unsupported fields visible in the preview or docs.
- [ ] Maintain a public-facing compatibility matrix with verified results. Keep third-party status, capabilities, and any unsupported operations tied to dated evidence.

## Definition of complete

- [ ] All ten workstreams have a checked acceptance result. A0 and E provide evidence that release assets and advertised integrations actually work.
- [ ] Each feature has a build, test, documentation, and recovery record. Existing SQLite data and legitimate access survive upgrades.
- [ ] Fresh and upgraded Linux images pass smoke tests. The database and platform matrix records any outstanding external gate explicitly.
- [ ] The 87-entry survey has a complete disposition register and the docs distinguish verified operations by product and version.
