# Third-party notices

Biblionox is licensed under AGPL-3.0-only. It bundles the open-source
packages below, under their own licences.

| Package | Licence |
| --- | --- |
| express | MIT |
| sequelize | MIT |
| sqlite3 | BSD-3-Clause |
| pg | MIT |
| mysql2 | MIT |
| mariadb | LGPL-2.1-or-later |
| tedious | MIT |
| react, react-dom | MIT |
| workbox (service worker) | MIT |
| lucide-react (icons) | ISC |
| foliate-js (ebook rendering) | MIT |
| pdfjs-dist (PDF rendering) | Apache-2.0 |
| @napi-rs/canvas (drawing a PDF's first page as its cover, optional; includes Skia) | MIT; Skia BSD-3-Clause |
| @cantoo/pdf-lib (writing notes into a PDF copy) | MIT |
| fflate (zip reading and writing) | MIT |
| libarchive-wasm (reading CBR, CB7 and CBT comics; a WebAssembly build of libarchive with zlib, bzip2 and xz) | MIT; libarchive BSD-2-Clause, zlib Zlib, bzip2 bzip2-1.0.6, xz 0BSD |
| @mozilla/readability (finding the article in a web page) | Apache-2.0 |
| linkedom (reading web pages) | ISC |
| ldapts (directory sign-in) | MIT |
| ssh2 (books on another computer, over SFTP) | MIT |
| nodemailer | MIT-0 |
| qrcode | MIT |
| @simplewebauthn/server, @simplewebauthn/browser (passkeys) | MIT |
| fast-xml-parser | MIT |
| @zxing/browser, @zxing/library | Apache-2.0 |
| IBM Plex Sans, IBM Plex Mono and Literata (fonts in `web/src/fonts`) | OFL-1.1 |
| OpenDyslexic, through @fontsource/opendyslexic (font for the books) | OFL-1.1 |
| opencc-js (simplified and traditional Chinese) | MIT, with word lists from OpenCC under Apache-2.0 |

The iOS and Android apps (`mobile/`) also bundle:

| Package | Licence |
| --- | --- |
| react-native, expo and its modules, expo-router | MIT |
| react-native-nitro-player, react-native-nitro-modules (audio, CarPlay, Android Auto) | MIT |
| react-native-webview, react-native-screens, react-native-safe-area-context | MIT |
| @expo/vector-icons (Ionicons) | MIT |
| expo-notifications, expo-device, expo-widgets, @expo/ui, expo-app-intents (push, home screen widget, Live Activity, Siri and Shortcuts) | MIT |
| expo-quick-actions (app icon shortcuts) | MIT |
| AndroidX Media3 and car libraries (Android) | Apache-2.0 |
| Google Cast SDK (iOS and Android) | Google APIs Terms of Service (not open source) |
| Google ML Kit barcode scanning (Android, through expo-camera) | ML Kit Terms of Service (not open source) |

The two Google libraries are linked under the additional permission in
[LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md).

The server image also installs, for checking and converting downloaded audiobooks:

| Package | Licence |
| --- | --- |
| ffmpeg (Debian package) | LGPL-2.1-or-later and GPL-2.0-or-later |

The read-along alignment service image (`services/aligner`) also installs:

| Package | Licence |
| --- | --- |
| @storyteller/align (alignment program) <!-- leak-scan:allow --> | MIT |
| @storyteller/ghost-story (speech model runtime) <!-- leak-scan:allow --> | GPL-3.0 |
| onnxruntime-node | MIT |
| ffmpeg (Debian package) | LGPL-2.1-or-later and GPL-2.0-or-later |

Speech models are downloaded on first use, not shipped. QuartzNet models are
CC-BY-4.0; the multilingual MMS models are CC-BY-NC-4.0 (non-commercial).

The optional extension host for comic sources is a separate third-party
service that people run themselves; it is not part of any Biblionox image.
The image the docs and CI use is ghcr.io/suwayomi/suwayomi-server (MPL-2.0). <!-- leak-scan:allow -->

This list grows with each dependency added to a shipped package.
