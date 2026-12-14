# Book-media software landscape and Biblionox backlog

Surveyed December 12, 2026. The directory links to upstream projects and public documentation. Entries cover counterpart software, interchange formats, and related workflows. Compatibility candidates need fixtures and end-to-end checks before they can be listed as supported.

## Where Biblionox stands

- **Reading and listening.** The web and mobile readers cover text, comics, audiobooks, podcasts, reading progress, and local read-along alignment. Physical books already have shelf locations, barcode lookup, labels, and loans. [Reading](../docs/reading.md) · [Listening](../docs/listening.md) · [Podcasts](../docs/podcasts.md)
- **Interchange.** Biblionox already has Calibre and Listening Room import, Kobo and KOReader sync, an OPDS catalog, podcast OPML, and Goodreads and StoryGraph CSV import. It supports Hardcover, AniList, MyAnimeList, MangaUpdates, and Readwise integrations. [Device guides](../docs/devices.md) · [Trackers and imports](../docs/metadata-and-trackers.md)
- **Release qualification.** The local SQLite install and synthetic Listening Room migration passed. PostgreSQL passed a restart smoke check. GitHub publishing, the full non-SQLite CI matrix, ARM64, and physical devices still need evidence. [GitHub Actions](https://github.com/cephyrixzyth/Biblionox/actions)

## Prioritized backlog

| Order | Work | Acceptance check |
| --- | --- | --- |
| 1 | Make upgrades recoverable | Document tag and digest pinning, snapshot data before upgrading, restore into an empty instance, then verify accounts, permissions, media links, and progress. Qualify SQLite first and PostgreSQL separately. |
| 2 | Build a client compatibility matrix | Try Thorium, KOReader, and at least one mobile OPDS client with the same catalog. Record authentication, pagination, covers, downloads, and locale handling. Decide whether OPDS 2 is needed from the results. |
| 3 | Portable annotation export | Export selected highlights and notes as JSON and Markdown. Preserve work, edition, locator, quote, and note. Verify two editions and deny cross-account export. Evaluate W3C Web Annotation targeting separately. |
| 4 | Audiobookshelf migration preview | Start from a versioned export or documented API with read-only access. Show mappings for chapters, series, editions, accounts, and progress. Report duplicates and metadata conflicts. Repeating an import must not duplicate records. |
| 5 | Comic reading-list interchange | Preview a Comic Book List with exact matches, alternatives, and missing issues. Preserve list order and accept duplicate issue numbers across different series. Compare an exported list in a second reader. |
| 6 | Portable read-along export | Prototype an EPUB 3 Media Overlays export with owned inputs. Keep the source files intact. Run EPUBCheck and play a chapter in Thorium with synchronized highlights and seeking. |
| 7 | Scanned PDF workflow | Evaluate OCRmyPDF and Tesseract as optional worker tools. Keep originals, show page and job failures, require explicit replacement, and verify searchable text for a known scanned fixture. |
| 8 | Physical-library batch intake | Add ISBN and barcode CSV preview with edition deduplication and copy-level location. Round-trip two copies of one edition without collapsing loans or ownership fields. |
| 9 | Periodicals and serials | Test a magazine title with dated issues, volumes, covers, and recent-issue browsing. Prove that ebook and comic libraries retain their existing sort and grouping behavior. |
| 10 | Article and reference interchange | Try a saved article, an RSS issue, and a citation-bearing PDF via local imports. Preserve source URL, attribution, date, and attachments. Explore Wallabag and Zotero adapters after the model is verified. |

## Self-hosted libraries and collection servers

| Upstream | Workflow to examine |
| --- | --- |
| [Calibre](https://calibre-ebook.com/) | Desktop catalog, format conversion, editing, and device transfers |
| [Calibre-Web](https://github.com/janeczku/calibre-web) | Web and OPDS access to a Calibre collection |
| [Calibre-Web Automated](https://github.com/crocodilestick/Calibre-Web-Automated) | Drop-folder conversion and ingest |
| [Kavita](https://github.com/Kareadita/Kavita) | Library filtering, ordered comic lists, webtoon mode, and Kobo annotations |
| [Komga](https://github.com/gotson/komga) | Issues in a series, magazines, and comic reader API |
| [Grimmory](https://github.com/grimmory-tools/grimmory) | BookDrop ingest, metadata review, shelves, and device workflows |
| [BookLore](https://github.com/booklore-app/booklore) | BookDrop and multi-user digital library reference |
| [BookOrbit](https://bookorbit.app/) | Mixed ebook and audiobook library workflows |
| [Trove](https://github.com/X2-Consult/trove) | Cross-format library and Komga client compatibility |
| [Stump](https://github.com/stumpapp/stump) | Lightweight library server and OPDS |
| [Ubooquity](https://vaemendis.net/ubooquity/) | Older folder-based comic and ebook libraries |
| [LANraragi](https://github.com/Difegue/LANraragi) | Archive-first indexing, tagging, and plugins |
| [Atsumeru](https://github.com/Atsumeru-xyz/Atsumeru) | Multi-client manga and light-novel libraries |
| [Audiobookshelf](https://audiobookshelf.org/docs/documentation/introduction/) | Offline audio, chapter editing, backups, and podcast workflows |
| [Storyteller](https://storyteller-platform.dev/) | Book pairing and EPUB Media Overlays export |
| [Booksonic Air](https://github.com/popeen/Booksonic-Air) | Audiobook streaming with Subsonic clients |

## Readers and device clients

| Upstream | Workflow to examine |
| --- | --- |
| [KOReader](https://github.com/koreader/koreader) | E-ink, PDF reflow, OPDS, and sync |
| [Kobo](https://help.kobo.com/) | Device enrollment, sideloading, and annotation behavior |
| [Readest](https://github.com/readest/readest) | Cross-platform layout, reading settings, and sync |
| [Thorium Reader](https://thorium.edrlab.org/) | Accessible navigation, DAISY, fixed layout, and OPDS |
| [Foliate](https://johnfactotum.github.io/foliate/) | Desktop reading and annotation workflows |
| [Koodo Reader](https://www.koodoreader.com/) | Multi-format reading and library portability |
| [Librera Reader](https://github.com/foobnix/LibreraReader) | Android and offline format coverage |
| [Moon+ Reader](https://www.moondownload.com/) | Mobile OPDS and reader settings |
| [FBReader](https://fbreader.org/) | OPDS and multi-platform reading |
| [BookFusion](https://www.bookfusion.com/) | Cross-device progress and highlight workflows |
| [YACReader](https://www.yacreader.com/) | Desktop comic organization and remote readers |
| [Mihon](https://mihon.app/) | Android manga reader and local libraries |
| [Suwayomi](https://github.com/Suwayomi/Suwayomi-Server) | Manga library and chapter tracking |
| [Panels](https://panels.app/) | Comic navigation, reading order, and collection presentation |
| [KCC](https://github.com/ciromattia/kcc) | Comic conversion and e-ink page handling |
| [kepubify](https://pgaskin.net/kepubify/) | EPUB-to-KEPUB conversion |

## Acquisition, authoring, audio, and archival tools

| Upstream | Workflow to examine |
| --- | --- |
| [Bindery](https://github.com/vavallee/bindery) | Author following and cross-library ingest |
| [LazyLibrarian](https://lazylibrarian.gitlab.io/) | Wanted books, author monitoring, and handoff |
| [Mylar3](https://github.com/mylar3/mylar3) | Comic issue tracking and organization |
| [Kapowarr](https://github.com/Casvt/Kapowarr) | Volume-level comic monitoring |
| [ComicTagger](https://github.com/comictagger/comictagger) | Comic metadata inspection and archive tag round-trips |
| [Komf](https://github.com/Snd-R/komf) | Comic metadata mapping across library servers |
| [Sigil](https://sigil-ebook.com/) | EPUB authoring and editing |
| [EPUBCheck](https://www.w3.org/publishing/epubcheck/) | EPUB conformance checks |
| [Ace by DAISY](https://daisy.org/activities/software/ace/) | Automated EPUB accessibility checks |
| [m4b-tool](https://github.com/sandreas/m4b-tool) | Audiobook chapterization and track grouping |
| [Mp3tag](https://www.mp3tag.de/en/) | Audio tag and cover editing |
| [FFmpeg](https://ffmpeg.org/) | Conversion, chapter probing, and media metadata |
| [Audacity](https://www.audacityteam.org/) | Spoken-audio trimming and cleanup |
| [OCRmyPDF](https://ocrmypdf.readthedocs.io/) | Searchable PDFs from scanned pages |
| [Tesseract](https://tesseract-ocr.github.io/) | OCR engine and language packs |
| [ScanTailor Advanced](https://github.com/4lex4/scantailor-advanced) | Deskewing, splitting, and page cleanup for scanned books |
| [Paperless-ngx](https://docs.paperless-ngx.com/) | Document intake, OCR, tags, and indexing |
| [Zotero](https://www.zotero.org/) | Citation records, PDF annotations, and attachments |
| [Kiwix](https://kiwix.org/) | Offline ZIM archives and catalogs |
| [Standard Ebooks tools](https://github.com/standardebooks/tools) | EPUB production and validation workflows |

## Tracking, physical books, podcasts, and articles

| Upstream | Workflow to examine |
| --- | --- |
| [BookWyrm](https://joinbookwyrm.com/) | Federated reviews, bookshelves, and reading status |
| [Hardcover](https://hardcover.app/) | Edition-specific tracking and public API |
| [The StoryGraph](https://thestorygraph.com/) | Reading-history import, goals, charts, and content warnings |
| [Goodreads](https://www.goodreads.com/) | Legacy CSV imports and shelf vocabulary |
| [Readwise](https://readwise.io/) | Highlight review, export, and annotation sync |
| [AniList](https://anilist.co/) | Manga progress and external IDs |
| [MyAnimeList](https://myanimelist.net/) | Series progress and list formats |
| [MangaUpdates](https://www.mangaupdates.com/) | Series metadata and release history |
| [LibraryThing](https://www.librarything.com/) | Physical collections and work-versus-edition records |
| [Libib](https://www.libib.com/) | Barcode intake, labels, lending, and collection exports |
| [Tellico](https://tellico-project.org/) | Desktop cataloging and collection templates |
| [Koha](https://koha-community.org/) | Institutional circulation, patron roles, and imports |
| [Evergreen](https://evergreen-ils.org/) | Library cataloging and circulation |
| [AntennaPod](https://antennapod.org/) | Podcast queues, offline downloads, and OPML |
| [gPodder](https://gpodder.github.io/) | Subscription management and device workflows |
| [PinePods](https://www.pinepods.online/) | Self-hosted subscriptions and listening state |
| [Podcast Index](https://podcastindex.org/) | Podcast discovery data |
| [FreshRSS](https://freshrss.org/) | Collection of feeds, issues, and read state |
| [Wallabag](https://wallabag.org/) | Read-later articles and source attribution |
| [Readwise Reader](https://readwise.io/read) | Articles, newsletters, documents, highlights, and annotations |

## Public catalogs and standards

| Upstream | Why it matters |
| --- | --- |
| [Open Library API](https://openlibrary.org/developers/api) | Work and edition identity, ISBNs, and covers |
| [Google Books API](https://developers.google.com/books) | Metadata cross-checks and volume IDs |
| [Project Gutenberg](https://www.gutenberg.org/) | Public-domain ebook fixtures |
| [Standard Ebooks](https://standardebooks.org/) | Curated reflowable EPUB fixtures |
| [LibriVox](https://librivox.org/) | Public-domain audiobook fixtures |
| [Open Access Publishing in European Networks](https://www.oapen.org/) | Open-access monograph discovery |
| [OPDS](https://opds.io/) | Catalog and publication acquisition contracts |
| [EPUB 3.3](https://www.w3.org/TR/epub-33/) | Publication structure, accessibility metadata, and media overlays |
| [Readium](https://readium.org/) | Publication models and reader toolkits |
| [DAISY](https://daisy.org/) | Accessible publications and navigation |
| [W3C Web Annotation](https://www.w3.org/TR/annotation-model/) | Portable annotation bodies and targets |
| [IIIF](https://iiif.io/) | Page images, manifests, and annotations for digitized collections |
| [ComicInfo.xml](https://anansi-project.github.io/docs/comicinfo/intro) | Archive metadata for comic and manga issues |
| [Comic Book List](https://github.com/DieselTech/CBL-ReadingLists) | Ordered comic-list fixtures and examples |
| [MARC 21](https://www.loc.gov/marc/) | Library catalog exchange and authority data |
