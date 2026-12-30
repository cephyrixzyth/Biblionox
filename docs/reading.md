# Reading extras

## Export highlights and notes

Open **Highlights** and select the entries to include. Download Markdown, Readwise CSV, or versioned JSON. With no selections, the download includes all annotations you can currently access, up to 5,000. A selection can contain up to 100 entries. JSON preserves the work, edition when available, locator, highlighted text, and note.

These work in the browser reader for EPUB books, and most of them for PDFs and comics too. Your choices are kept on the server under **Preferences**, so they follow you to every browser you sign in on.

## Text, web pages and office documents

Plain text, Markdown, web page (HTML), Word (`.docx`), OpenDocument (`.odt`) and Rich Text (`.rtf`)
files are books too. The browser and phone readers open them as an EPUB the server makes the first
time, so highlights, search, reading aloud and offline saving work as they do for any ebook. The file
itself isn't changed.

- Headings become chapters. In plain text, a line such as “Chapter 3” does.
- Emphasis, lists, quotes, tables and footnotes are kept, and so are the pictures in Word and
  OpenDocument files. Pictures in web pages and Markdown are left out, and nothing in a web page can
  run or load from elsewhere.
- Old `.doc` files aren't read. Save them as `.docx` first.
- A read-me, or a note or web page kept in the same folder as an audiobook, isn't taken for a book.
  Neither is a web page or Markdown file beside an ebook or comic.

## Evenings, pictures and small extras

- **Comfort → Warm tint** lays a warm colour over the page. Tick **Only in the evening** to have it
  come on by itself, growing over half an hour. It isn't shown in e-ink mode.
- **Appearance → Change theme by the clock** uses a second theme for the hours you set. Both follow
  the clock of the device you read on, and the theme is kept in that browser.
- Click or tap a picture in an ebook to enlarge it. Pictures that are links still work as links.
- **Define** has a link that looks the selected words up in Wikipedia, in the book's language. It opens
  a new tab, and nothing is sent until you press it. Kids mode leaves it out.
- A comic's settings can save the page you are on as a picture, if your account may download.
- **Preferences → When the app opens** can take you straight to the last book you read in that browser.
  Books read incognito aren't remembered.

## Topics on highlights

Add short topics to a highlight or note, on the **Highlights and notes** page or in the ebook reader’s highlights panel. Separate several with commas. Spelling that differs only in capitals or accents counts as the same topic.

**Browse by topic** lists your topics with the highlights from every book, with filtering and search. Exports include them: a `topics` list in JSON, a **Topics** line in Markdown, and `.topic` tags in the note column of the Readwise CSV.

## Share a highlight as a picture

**Share as picture**, beside a highlight, draws the quote with the title, author and cover. Choose one of four designs, then download it or hand it to another app where your device offers that. The picture is made in your browser. A very long quote is cut at a word and ends with “…”.
## Read comics

Comics and manga open in the comic reader. A large comic (over 25 MB) opens straight away and fetches pages as you read; a copy saved for offline reading is used as before. Its settings are kept for each person, so they follow you to other browsers.

- **Right to left**: manga libraries, and comics marked as right to left, open that way by themselves. You can switch it for any book.
- At the last page, turning again shows what comes next in the series, or in the reading list you opened the book from. Turn once more to open it. Turning back past the first page does the same for the issue before. The `[` and `]` keys go straight there.
- The bar under the page jumps anywhere; the page changes when you let go. `Home` and `End` go to the first and last page. After a jump, **Back to page** returns you.
- **Pages** shows every page small, side by side, with a star on the bookmarked ones. Press one to go to it.
- **Magnifier** puts a lens over the page under your pointer or finger. It isn't available in long strip or on a turned page.
- **Bookmarks**, or `b`, marks a page, with a note if you like. Bookmarks also show under **Highlights**.
- **Panel by panel**, or `p`, enlarges one panel at a time and dims the rest; each page turn goes to the next panel, in reading order. Panels are found from the gaps between them. A page where that isn’t clear (one big picture, or panels that run into each other) is shown whole. It works in the phone and tablet apps too, under the comic’s settings.
- **Translate the page** lists what the balloons and captions on the page say, in the language you choose, with the original under each. It needs an [AI service](./recaps) that can look at pictures, and each page is sent only when you press the button. A page is translated once per language and kept on the server.
- **Long strip** reads webtoons top to bottom. Tap either side, or use the page keys, to move most of a screen; the page width can be set in the settings.
- Closing a comic in its last tenth, with five pages or fewer left, counts it as finished. This can be switched off in the settings.
- A page can be fitted whole, to the width, to the height or shown at its original size. Zoom with two fingers, `Ctrl` and the wheel, or `+`, `-` and `0`. A page taller than the screen is read a screen at a time before turning. `r` rotates a sideways page, and it stays rotated.
- A setting you change is kept for that book. **Always for this series** uses the current settings for every book in the series. **Reset to defaults** forgets both.

## Mark up a PDF

Open a PDF in the browser reader and press **Mark up** for the tools:

- **Highlight**: select words on the page and they are highlighted (or select first, then press **Highlight** or `h`). Click a highlight to add a note, change its color or delete it. A scanned PDF has no words to select until you make a searchable copy of it.
- **Pin a note**: click a spot on the page and write. The note stays there as a small yellow tag.
 With a stylus that senses pressure, the pen line is finer where you press lightly and wider where you press hard.
- **Eraser**: drag across a line to remove it. **Undo** and **Redo** step through what you drew on the page.

The first time a stylus touches the page, fingers stop drawing and scroll instead, so the side of your hand leaves no marks. **Draw with a finger** turns finger drawing back on.

In the phone and tablet app, open a PDF, tap the middle of the page and then the pencil. The bar that appears has the pen, marker, eraser and note tools, undo and redo, the colors, the line size, and a hand button that turns finger drawing on or off. While a tool is in hand, taps and swipes draw instead of turning the page, so the bar has its own page arrows. To highlight, leave the tools, press and hold a word, adjust the selection and tap **Highlight**. Tap a highlight or a pinned note to write on it or delete it. Marks made in the app without a connection are kept on the device and sent when the connection is back, as are highlights and bookmarks in other books.

**Pages** shows every page small, to find one by what is on it. **Trim margins** hides the plain margins, so the words fill more of the screen; it stays on for your PDFs until you turn it off.

**As text** shows the words of each page as running text that fits the screen, which is easier on a phone. The zoom buttons change the size of the letters. Paragraphs and headings are worked out from where the words sit, so tables and formulas may come out jumbled, and pictures are left out; turn it off to see the page as printed. Marking up is for the printed page only. The choice is kept in this browser.

**Notes** lists everything marked in the book, with the page to jump to. Marks are saved to your account as you go, so they show on every browser you sign in on, at any zoom. They are kept beside the PDF, not written into the file, and each person sees only their own. Highlights and notes also appear under **Highlights** with the rest and in its exports; the JSON export carries the positions and pen lines too.

**Download a copy with notes**, at the top of the **Notes** list, saves a new PDF with your highlights, pinned notes and handwriting written into it, to print, send, or open in another PDF app or on an e-reader. They go in as standard PDF annotations, so other apps show them, open a note when you click it, and can edit or remove them. The book's own file in your library is not changed. The copy holds only your own marks, and needs an account that is allowed to download. A PDF over 300 MB, or one that needs a password to open, can't be copied this way.

Under **Highlights**, **Open in the book** beside an entry opens the book at that highlight, note or drawing. In a PDF, the highlight or pinned note opens too, ready to read or edit. It is offered for marks on a PDF or comic page and for highlights in an EPUB; a mark imported from a Kindle has only a Kindle location, which the readers can't open at.

## Look up a word

Select a word and press **Define** (or `d`). Biblionox looks in:

1. The dictionaries in `DICT_DIR`. Put StarDict dictionaries there, each as its `.ifo`, `.idx` and `.dict` (or compressed `.dict.dz`) files, plus `.syn` if it has one. Name the folder or files with the language at the end, such as `wordnet-en` or `diccionario-es-en`, and the book's own language is tried first.
2. Wiktionary, only if you set `DICTIONARY_ONLINE=on`. The word is then sent to Wiktionary.

Plural and past forms of English words are tried too, so "lanterns" finds "lantern".

## Translate

Select some text and press **Translate** (or `l`). This needs a LibreTranslate-compatible server in `TRANSLATE_URL`, which you can run yourself so nothing leaves your network. Pick the language to translate into under **Preferences**.

Tick **The whole page, as I read** in the same panel to have each paragraph of an ebook's open page with its translation under it. It follows as you turn pages, and only asks for the pages you stop at.

## Vocabulary and flashcards

From a word's look-up panel, **Save to vocabulary** keeps the word, its definition and the sentence you found it in. The **Vocabulary** page lists them; mark each one new, learning or known, and add a note. Export them as:

- **Anki deck (.apkg)**: open it in Anki to get a deck with the word on the front and the definition and sentence on the back.
- **Tab-separated text**: for Anki's text import or any flashcard app.
- **CSV**: for a spreadsheet.

## Footnotes

Footnote links open the note in a pop-up instead of jumping to the end of the book. Press **Go to the note** to jump there anyway.

## Page looks

In an ebook, open **Reading settings** to choose how its pages look: a page theme (follow the app, paper, sepia, grey, night or black), narrow, normal or wide margins, justified text, hyphenation, and one or two columns. **Stronger word starts** makes the first letters of each word stand out and the rest lighter, which some people find easier to follow. Copying, highlights and saved places are not changed. The setting shows only in browsers that can do it.

**Leave out paragraphs with these words** hides what comes back in every chapter, such as a site's name or a translator's note. Write one to a line; `*` stands for anything. Reading aloud and one word at a time skip them too. Paragraphs over 400 letters stay, since those are likely the story itself. The book isn't changed, so your place and highlights stay where they are, and emptying the box brings everything back.

**Point out hard words** puts a dotted line under words you may not know: only the rarest, some, or many. Press one for a hint of a few words, and **More about it** for the full entry. It needs a [dictionary](#dictionaries) on the server, and goes by how seldom a word turns up in your library's own books in that language, so it starts working once there are at least three with their text read. Names are left alone. Nothing leaves your server.

Choose **Your own** as the theme to pick the page and text colours yourself. A warning shows when the two are too close to read easily. You can also set the space between letters, words and paragraphs; left alone, each keeps what the book asks for.

These apply to every book. Tick **Only for this book** to give one book its own look, and untick it to go back. **Reset** puts the settings back as they were. They are saved with your account, so they follow you between devices. E-ink mode stays black on white.

**Page grain** puts a faint paper or linen grain behind the words. E-ink mode leaves it out.

**Page turns** can be at once, a slide or a fade. E-ink mode, and a device set to show less motion, always turn at once.

**Lines run** is for Japanese and Chinese books above all: as the book says, across the page, or down the page from the right. The book opens again at the same place when you change it. **Show the small readings** hides or shows the furigana or pinyin a book has above its words; it can't add them to a book without them.

## Moving about

After a jump, by the contents, a search result, a link or a small picture of a page, **Back to** returns you to where you were. It goes away once you have read on for a few pages.

The arrow at the end of the bar puts the whole bar away and leaves only the page. Press the faint arrow at the top, or Escape, to bring it back.

## Reading comfort

Ebooks, PDFs and comics on the web share a few settings for long sittings:

- **Turn pages by itself.** Choose how many seconds a page stays. It waits while a menu, a note or a panel is open.
- **Break reminders.** A short note after the number of minutes you choose. Nothing is stopped.
- **Picture settings** for PDFs and comics: brightness, contrast, and a sepia, black and white or night page.
- **Game controllers and page turners** that act as one turn pages with their direction buttons and shoulder buttons.

The same menu can show the time in the reader's bar, and keep the screen from switching off while a book
is open. The second needs a browser that supports it, on a secure (https) address.

## Mark passages in an ebook

Select some words and press **Highlight selection** or `h`. **Highlights** lists your marks and sets how
the next one looks: one of six colors, as a highlighter, an underline, a wavy line or crossed-out text.
You can change a mark's color and style there later.

## Printed page numbers

When an ebook carries the page numbers of the printed book, the reader's bar shows the printed page, and
**Contents** has **Go to printed page**.

## One word at a time

In an ebook, **One word at a time** shows the book word by word in one spot, starting from the page you are on. Press **Start** or the space bar, and set the speed from 100 to 900 words a minute. Long words and the ends of sentences stay a little longer. The left and right arrow keys go back or on ten words. It carries on into the next chapter, and **Back to the page** (or `Esc`) opens the page you got to.

## Pictures in a book

Open the contents of an EPUB and choose **Pictures in this book** to see its maps, plates and drawings together. Choose one to see it larger, and **Go to its page** to turn there. Small ornaments are left out.

## Background sounds

Every reader on the web has **Background sounds**: rain, waves, fire, wind or a deep hum, with its own volume. They are made in the browser, so nothing is downloaded and they play offline. They stop when you close the book.

## Fonts

Upload your own fonts (TTF, OTF, WOFF or WOFF2, up to 5 MB each and 20 each person) under **Preferences**, then pick them in the reader's settings. They are only shown to you.

**OpenDyslexic** is always there, on the web and in the phone app. Its letters are heavier at the foot, which some people with dyslexia find easier to tell apart. It covers Latin, Greek and Cyrillic letters.

## Simplified and traditional Chinese

**Chinese characters** in the reading settings shows an ebook in simplified characters, or in traditional ones as written in general, in Taiwan or in Hong Kong. It works for all books or for one. The phone app has it under **Text settings**.

Characters that depend on the word are chosen by the word, so 头发 becomes 頭髮 and 发现 becomes 發現. A few can still come out wrong. Only the characters change, not the vocabulary. Your place, highlights and read-along stay where they are, the book file isn't changed, and Japanese and Korean books are left alone. Searching inside the book looks for the characters shown.

The first time, the app fetches a word list of about 1 MB. On the web, do that once while online if you read offline.

## E-ink mode

For browsers on e-ink tablets: black on white, no animations, page by page instead of scrolling, and an optional full-screen flash every few page turns to clear ghosting.

## Taps on the page

Under **Preferences**, **Taps on the page** sets what a tap or click on an ebook or comic page does.
Pick a layout (back on the left and on at the right, on nearly everywhere for one hand, or back at
the top and on at the bottom), or press the parts of the small page to set each one to back, on, the
menu or nothing. Links, pictures and selected words keep their own use, and a page you have zoomed
into doesn't turn.

The phone has the same choices in the reader's settings, kept on the phone, and uses them for PDFs too.

An Android phone can also give a small vibration when a page turns or a player button is pressed. Switch it on under **Look**.

## Books saved on the phone

**Save on this device** on a book's page keeps a copy on the phone for when there is no connection. At the bottom
of **On this device** you can choose:

- **Only save on Wi-Fi**: nothing is saved over mobile data. Reading and listening to books that
  aren't saved still use whatever connection there is.
- **Remove a book once it's finished**: its copy goes when you close it. Your place, notes and
  highlights stay on the server, and a book you started again is kept.
- **Save the next book in the series when one is finished**: for books you had saved. It waits for
  Wi-Fi if you chose that.

## Two books side by side

**Beside another book**, on a book's page, opens that copy next to another book or another copy of the same
one, such as a translation or a newer edition. Each side keeps its own place, tools and marks. On a screen held
upright they are one above the other.

## Reading ruler

A bar that highlights the lines you're reading and dims the rest of the page. Turn it on with `u`, move it with the arrow keys or by tapping, and set its height and dimming under **Preferences**.

## Keys

Every reader action can be bound to other keys under **Preferences**. The defaults:

| Action | Keys |
| --- | --- |
| Next page | Right arrow, Page Down, Space |
| Previous page | Left arrow, Page Up, Shift+Space |
| Contents | `t` |
| Search | `/` |
| Highlight | `h` |
| Define | `d` |
| Translate | `l` |
| Read aloud | `r` |
| Reading ruler | `u` (then Up and Down arrows move it) |
| Full screen | `f` |
| Settings | `s` |
| Back | Escape |

In right-to-left comics, the arrow keys follow the reading direction.

## Read aloud

Press **Read aloud** (or `r`) to hear the book from where you are, sentence by sentence, with the sentence being read highlighted. It uses:

- **This device's voices** by default, which need no setup and work offline.
- **Server voices** when `TTS_URL` points at an OpenAI-compatible speech server. Pick the voice and speed under **Preferences**.

Note numbers, page numbers, reference marks like [3] and tables are left out, web addresses are cut
to the site's name and signs such as & are said as words. A narrated book is cleaned the same way; it
also says a table's caption and what a picture's description says. The book itself is not changed.

Read-aloud can be paused from the lock screen or headphones like other audio.

The phone apps read EPUB, FB2 and MOBI books aloud with the phone's own voices. Press the speaker button in the reader, then pick a voice and speed. The screen stays on while it reads, and it stops when you leave the book.

## Pronunciations

If a voice says a name wrongly, tell it how: **Say** "Siobhan" **as** "Shi-vawn", for this book, its
series or every book, and press **Hear it** to check. Find **Pronunciations** beside the narration
settings on a book's page and in the read-aloud bar. They are your own, apply to read aloud (on the
web and the phone) and to audiobooks you have narrated, and never change the book's text. The closest
rule wins: this book, then the series, then every book. An audiobook already made keeps the words as
they were spoken.

## Make an audiobook from an ebook

With `TTS_URL` set, an EPUB's book page has **Make an audiobook with read-aloud voices**. Pick a voice and speed and press **Make audiobook**. **Chapters to read** lists the book's chapters: front matter and reference lists start unticked. The page says about how long the audiobook will be, and **Hear a sample** plays a few lines in the chosen voice first. There is a short pause between paragraphs and a longer one after headings and between chapters, and you get a notification when it is ready. Biblionox reads the chosen chapters with the speech server in the background and saves an M4B with chapters, marked as a synthetic voice. It goes into your audiobook library if you have one, otherwise next to the EPUB. A long book takes a while and many requests; if the server restarts, it carries on from where it stopped.

### A voice for each character

If the speech server has more than one voice, tick **A different voice for each character**. Biblionox lists who speaks in the book, the most talkative first, and gives each a voice you can change. The narrator keeps the voice picked above, and **Everyone else who speaks** covers the rest.

It works out who speaks from quotation marks, or the dashes of Spanish and French dialogue, and from words such as "said Ann". When two people talk in turns without names, it follows the turns. It does this on your server without an AI service, and it gets a line wrong now and then. The words it looks for are English, Spanish, French, German, Italian and Portuguese. Making the audiobook takes more requests this way.

## Recaps and the book guide

With an AI service set up, the ebook and PDF readers and the audiobook player can show the story so far and a guide to the book's characters and terms, without giving away anything past your place. See [Recaps and the book guide](./recaps).

## Picture books and other fixed pages

A book whose pages are made to one size, as picture books and some cookbooks are, shows two facing pages side by side in a wide window and one at a time on a phone held upright. The text settings don't change such pages. Highlights in them are kept in the list but are not drawn on the page.

When a book brings its own narration, **Read to me** plays it: the words are marked as they are said and the pages turn by themselves. Turn a page yourself and it goes on from there. The two arrows go to the line before or after, and the speed is the one you use for **Read aloud**. This is for narration inside the ebook; for an audiobook that goes with an ebook, see read-along.
