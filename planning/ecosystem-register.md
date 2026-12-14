# Book-media interoperability register

The [software landscape](book-media-landscape.md) supplies the upstream references. The disposition records where each entry fits the [build plan](biblionox-implementation-plan.md). This pass uses the current checkout and the upstream survey. Existing routes have source or documentation evidence. Candidates and references still need per-version runtime evidence before they can be advertised as compatible.

| Entry and upstream evidence | Disposition | Biblionox interface or next check |
| --- | --- | --- |
| [Calibre](https://calibre-ebook.com/) | Existing route; source-verified | Read-only catalog import |
| [Calibre-Web](https://github.com/janeczku/calibre-web) | Compatibility or fixture reference | Catalog differential test |
| [Calibre-Web Automated](https://github.com/crocodilestick/Calibre-Web-Automated) | Compatibility or fixture reference | Drop-folder and conversion fixtures |
| [Kavita](https://github.com/Kareadita/Kavita) | Adapter candidate | CBL list exchange and client parity |
| [Komga](https://github.com/gotson/komga) | Adapter candidate | CBL exchange and read-only comic client interoperability |
| [Grimmory](https://github.com/grimmory-tools/grimmory) | Adapter candidate | BookDrop path handoff and metadata mapping |
| [BookLore](https://github.com/booklore-app/booklore) | Product reference | BookDrop and review ergonomics |
| [BookOrbit](https://bookorbit.app/) | Adapter candidate | Read-only library inventory mapping |
| [Trove](https://github.com/X2-Consult/trove) | Compatibility or fixture reference | Komga client differential fixture |
| [Stump](https://github.com/stumpapp/stump) | Compatibility or fixture reference | Lightweight OPDS response comparison |
| [Ubooquity](https://vaemendis.net/ubooquity/) | Product reference | Folder-first catalog behavior |
| [LANraragi](https://github.com/Difegue/LANraragi) | Product reference | Archive-oriented tagging |
| [Atsumeru](https://github.com/Atsumeru-xyz/Atsumeru) | Product reference | Manga and light-novel client workflows |
| [Audiobookshelf](https://audiobookshelf.org/docs/documentation/introduction/) | Adapter candidate | Versioned migration and progress mapping |
| [Storyteller](https://storyteller-platform.dev/) | Adapter candidate | Overlay EPUB interoperability |
| [Booksonic Air](https://github.com/popeen/Booksonic-Air) | Product reference | Subsonic-oriented audiobook workflows |
| [KOReader](https://github.com/koreader/koreader) | Existing route; source-verified | Sync and annotation import |
| [Kobo](https://help.kobo.com/) | Existing route; source-verified | Device sync and annotation import |
| [Readest](https://github.com/readest/readest) | Compatibility or fixture reference | EPUB reader and layout comparison |
| [Thorium Reader](https://thorium.edrlab.org/) | Adapter candidate | OPDS and media overlays playback |
| [Foliate](https://johnfactotum.github.io/foliate/) | Compatibility or fixture reference | Desktop EPUB and annotation comparison |
| [Koodo Reader](https://www.koodoreader.com/) | Compatibility or fixture reference | Portable multi-format reading comparison |
| [Librera Reader](https://github.com/foobnix/LibreraReader) | Compatibility or fixture reference | Android local-file fixture |
| [Moon+ Reader](https://www.moondownload.com/) | Compatibility or fixture reference | Mobile OPDS compatibility |
| [FBReader](https://fbreader.org/) | Compatibility or fixture reference | Mobile OPDS compatibility |
| [BookFusion](https://www.bookfusion.com/) | Adapter candidate | Highlight interchange via documented exports |
| [YACReader](https://www.yacreader.com/) | Product reference | Collection navigation and remote browsing |
| [Mihon](https://mihon.app/) | Compatibility or fixture reference | Local comic archive reading |
| [Suwayomi](https://github.com/Suwayomi/Suwayomi-Server) | Compatibility or fixture reference | Manga chapter-state comparison |
| [Panels](https://panels.app/) | Product reference | Comic presentation and navigation |
| [KCC](https://github.com/ciromattia/kcc) | Compatibility or fixture reference | E-ink comic conversion fixtures |
| [kepubify](https://pgaskin.net/kepubify/) | Existing route; source-verified | KEPUB conversion hook |
| [Bindery](https://github.com/vavallee/bindery) | Adapter candidate | Authorized ingest handoff |
| [LazyLibrarian](https://lazylibrarian.gitlab.io/) | Product reference | Author monitoring and intentional acquisition |
| [Mylar3](https://github.com/mylar3/mylar3) | Product reference | Comic issue organization |
| [Kapowarr](https://github.com/Casvt/Kapowarr) | Product reference | Volume monitoring |
| [ComicTagger](https://github.com/comictagger/comictagger) | Compatibility or fixture reference | ComicInfo round-trip oracle |
| [Komf](https://github.com/Snd-R/komf) | Compatibility or fixture reference | Comic metadata field comparison |
| [Sigil](https://sigil-ebook.com/) | Compatibility or fixture reference | EPUB inspection and authoring |
| [EPUBCheck](https://www.w3.org/publishing/epubcheck/) | Compatibility or fixture reference | EPUB validation gate |
| [Ace by DAISY](https://daisy.org/activities/software/ace/) | Compatibility or fixture reference | EPUB accessibility baseline |
| [m4b-tool](https://github.com/sandreas/m4b-tool) | Compatibility or fixture reference | Audio chapter and merge comparison |
| [Mp3tag](https://www.mp3tag.de/en/) | Compatibility or fixture reference | Audio tag interoperability fixture |
| [FFmpeg](https://ffmpeg.org/) | Existing route; source-verified | Audio probing, conversion and tagging |
| [Audacity](https://www.audacityteam.org/) | Product reference | Spoken audio editing workflows |
| [OCRmyPDF](https://ocrmypdf.readthedocs.io/) | Adapter candidate | Optional PDF worker |
| [Tesseract](https://tesseract-ocr.github.io/) | Adapter candidate | Worker accuracy and language packs |
| [ScanTailor Advanced](https://github.com/4lex4/scantailor-advanced) | Product reference | Scan preprocessing workflow |
| [Paperless-ngx](https://docs.paperless-ngx.com/) | Adapter candidate | Exported searchable PDF intake |
| [Zotero](https://www.zotero.org/) | Adapter candidate | Bibliographic records and attachments |
| [Kiwix](https://kiwix.org/) | Product reference | Offline archive product reference |
| [Standard Ebooks tools](https://github.com/standardebooks/tools) | Compatibility or fixture reference | EPUB production checks |
| [BookWyrm](https://joinbookwyrm.com/) | Adapter candidate | Reading history export mapping |
| [Hardcover](https://hardcover.app/) | Existing route; source-verified | Tracker sync |
| [The StoryGraph](https://thestorygraph.com/) | Existing route; source-verified | Reading-history CSV |
| [Goodreads](https://www.goodreads.com/) | Existing route; source-verified | Reading-history CSV |
| [Readwise](https://readwise.io/) | Existing route; source-verified | Highlight export and sync |
| [AniList](https://anilist.co/) | Existing route; source-verified | Manga metadata and tracker sync |
| [MyAnimeList](https://myanimelist.net/) | Existing route; source-verified | Tracker sync |
| [MangaUpdates](https://www.mangaupdates.com/) | Existing route; source-verified | Manga metadata and tracker sync |
| [LibraryThing](https://www.librarything.com/) | Adapter candidate | Edition and physical-copy CSV mapping |
| [Libib](https://www.libib.com/) | Adapter candidate | Physical copy and barcode imports |
| [Tellico](https://tellico-project.org/) | Product reference | Physical collection entry workflows |
| [Koha](https://koha-community.org/) | Adapter candidate | MARC and circulation export evaluation |
| [Evergreen](https://evergreen-ils.org/) | Adapter candidate | MARC catalog interchange |
| [AntennaPod](https://antennapod.org/) | Compatibility or fixture reference | Podcast OPML fixture |
| [gPodder](https://gpodder.github.io/) | Compatibility or fixture reference | Podcast OPML fixture |
| [PinePods](https://www.pinepods.online/) | Product reference | Self-hosted podcast library and episode workflows |
| [Podcast Index](https://podcastindex.org/) | Existing route; source-verified | Podcast discovery provider |
| [FreshRSS](https://freshrss.org/) | Adapter candidate | Opt-in RSS issue intake |
| [Wallabag](https://wallabag.org/) | Adapter candidate | Saved article export mapping |
| [Readwise Reader](https://readwise.io/read) | Adapter candidate | Article and highlight export mapping |
| [Open Library API](https://openlibrary.org/developers/api) | Existing route; source-verified | Book metadata provider |
| [Google Books API](https://developers.google.com/books) | Existing route; source-verified | Book metadata provider |
| [Project Gutenberg](https://www.gutenberg.org/) | Compatibility or fixture reference | Public-domain ebook fixture source |
| [Standard Ebooks](https://standardebooks.org/) | Existing route; source-verified | Demo fixture catalog |
| [LibriVox](https://librivox.org/) | Existing route; source-verified | Demo audio fixture catalog |
| [Open Access Publishing in European Networks](https://www.oapen.org/) | Compatibility or fixture reference | Rights-checked scholarly PDF fixture source |
| [OPDS](https://opds.io/) | Existing route; source-verified | Existing catalog server and qualify more clients |
| [EPUB 3.3](https://www.w3.org/TR/epub-33/) | Existing route; source-verified | Existing EPUB and overlay support and validate in B3 |
| [Readium](https://readium.org/) | Compatibility or fixture reference | Publication model and reader-kit reference |
| [DAISY](https://daisy.org/) | Compatibility or fixture reference | Accessible-format fixtures |
| [W3C Web Annotation](https://www.w3.org/TR/annotation-model/) | Adapter candidate | JSON locator translation |
| [IIIF](https://iiif.io/) | Adapter candidate | Manifest and page-image import feasibility |
| [ComicInfo.xml](https://anansi-project.github.io/docs/comicinfo/intro) | Existing route; source-verified | Archive metadata import/write |
| [Comic Book List](https://github.com/DieselTech/CBL-ReadingLists) | Adapter candidate | Reading list import and export |
| [MARC 21](https://www.loc.gov/marc/) | Adapter candidate | Institutional record import candidate |
