# Recaps and the book guide

Coming back to a book after a few weeks, or keeping a large cast straight, is easier with a reminder. With an AI service set up, the ebook reader, the PDF reader and the audiobook player each have a **Story so far** button with five tabs:

- **Recap**: the story from the beginning up to your place, and what happened most recently.
- **Who and what**: the characters, places, groups and special terms met so far, with what the book has shown about each. A place has a **Find it on a map** link, which opens OpenStreetMap in a new tab and looks up the name. The name goes to that site only when you choose the link, and made-up places won't be found.
- **Map**: lines between the characters and groups that are named together, up to fourteen of them. Choose a name to see only its lines and what was said. It is drawn from the notes in **Who and what**, so nothing more is sent to the AI service.
- **Ask**: a question of your own, such as "who is she again?". The answer comes from what lies before your place, and says so when the book hasn't told it yet. You can ask on from the last answer.
- **Quiz**: five questions on what you have read, each with one right answer.

None of them tells you anything from beyond your place in the book.

This is off until the server's owner sets up an AI service, because the text of books is sent to it.

## How it avoids spoilers

It does not rely on asking the AI to keep secrets.

- The book is cut into parts in reading order, each a few pages long.
- Each part is written up from that part's text and the write-up of the parts before it. Text from later in the book is never sent with it.
- The book's title and author are never sent, and the AI is told to use only the text in front of it.
- You are shown only the parts that end before your place. In the reader that place is exact: the chapter that is open and how far into it you are, or in a PDF the pages before the one that is open. The recap can stop up to a few pages short of where you are, and never runs ahead.
- Parts are only written up to the furthest place a reader has asked for. Opening the panel on page one writes nothing.

One limit to know about: a well-known book may be recognised by the AI from its text alone. It is told not to use anything it knows from elsewhere, and models generally follow that, but a model running on your own hardware with the text of a famous novel could still let something slip. Everything else here holds whatever the model does.

The write-ups are kept on your server and shared by everyone who reads that copy, so the second reader of a book costs nothing.

A question or a quiz follows the same rule. Along with it go the story so far, the notes, and for a question the passages before your place that share its words. Each person can have one waiting at a time, questions and answers are not kept, and each one is a request to the AI service. Guest accounts can't use them.

## Audiobooks

An audiobook has no text of its own, so its recap is written from an ebook of the same book. Add the ebook to the same book in your library and let its text be read for search; the audiobook player then offers **Story so far**. Listeners and readers of the book share one write-up.

How exact your place is depends on whether the two have been matched:

- **With a [read-along](./read-along)**, the place is exact. The recap stops at the last sentence that was found in the audio and has finished playing. Sentences whose time was only worked out from their neighbours are not counted, and chapters the narrator leaves out are handled.
- **Without one**, all that is known is how far through the recording you are, which is not the same as how far through the ebook: one may have a foreword, an appendix or credits the other lacks. The player says so and asks before it uses an estimate, once for each audiobook. The estimate holds back a tenth of the book. If the two editions differ a lot, such as an abridged recording or an ebook with long extras at the back, an estimated recap could still run slightly ahead of you. Make a read-along if that matters to you.

## PDFs and comics

A PDF that carries its own text is read for search page by page, like any other ebook, and needs nothing more. A scanned PDF has only pictures of its pages; run [text recognition](./pdf-ocr) on it first. Pages before the one you have open count as read.

Comic archives (CBZ, CBR, CB7) are pictures with no text, so they have no recap. A comic or manga in EPUB or PDF form that carries text gets one through those readers.

## Setting it up

Pick one of the two.

### A model on your own machine, or any OpenAI-compatible service

Set `AI_URL` to the service's address up to and including `/v1`, and `AI_MODEL` to the model's name. This works with Ollama, LM Studio, llama.cpp, vLLM and most hosted services. Set `AI_API_KEY` if the service needs a key.

```yaml
environment:
  AI_URL: http://ollama:11434/v1
  AI_MODEL: your-model-name
```

With a model on your own machine, nothing leaves your network.

Each request carries about 2,000 tokens of book text plus the summary so far, and the answer adds a few hundred more. Ollama's default context length is smaller than that total, and text that does not fit is dropped without an error. Raise it (for example `OLLAMA_CONTEXT_LENGTH=8192` on the Ollama container), or lower `AI_PART_CHARS`.

### Claude, through Anthropic's API

```yaml
environment:
  AI_API: anthropic
  AI_API_KEY: your-key
  AI_MODEL: claude-opus-5-6
```

`AI_MODEL` can be left out; it then uses the model shown above. A smaller model costs less and is enough for this job.

### Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `AI_URL` | none | An OpenAI-compatible service, up to and including `/v1`. Recaps are off without this or `AI_API=anthropic` |
| `AI_MODEL` | none | The model to use. Required with `AI_URL` |
| `AI_API_KEY` | none | The key for the service, if it needs one |
| `AI_API` | `openai` | `anthropic` to use Claude through Anthropic's own API |
| `AI_PART_CHARS` | `8000` | How much book text goes in one request, in characters. Smaller parts keep the recap closer to your place and suit small models; larger parts mean fewer requests |
| `AI_TIMEOUT_SECONDS` | `300` | How long one answer may take |

Restart Biblionox after changing these.

## What it costs

One request per part, and only for parts a reader has reached. A typical novel is 60 to 100 parts at the default size, so reading a whole novel with the recap on sends roughly the book's length to the service once, plus a short running summary with each request.

## Good to know

- It works for EPUB, FB2, plain text and HTML books, PDFs with text (a scanned PDF needs [text recognition](./pdf-ocr) first), and audiobooks that have an ebook alongside. The book's text has to have been read for [search](./search) first, which happens by itself a little while after a book is added. Search inside books must be left on.
- The button is in the web app's ebook reader, PDF reader and audiobook player, and in the phone apps' reader for EPUB, FB2, Kindle and PDF books (the sparkle button in the bottom bar) and their audiobook player.
- The recap is written in the language of the book.
- An admin can throw a book's write-up away so it is written afresh, for example after changing the model: `DELETE /api/v2/files/<file id>/guide`.
- If a book's file changes, its write-up starts again.
- The write-ups come from an AI and can get details wrong.

## For other apps

- `GET /api/v2/files/<file id>/guide?href=<section>&within=<0 to 1>` or `?fraction=<0 to 1>` returns the recap and guide for that place. It never starts any writing.
- `POST /api/v2/files/<file id>/guide` with the same fields as JSON asks for it to be written up to that place.

`href` is the path of the open section inside the EPUB and `within` how far into that section the reader is. For a PDF, send `page`, the number of the open page counted from 1. When only `fraction` (how far into the whole book) is known, 3% is held back, because a fraction counts pictures and markup that the text does not.

For an audiobook, use its copy's id in place of a file:

- `GET /api/v2/holdings/<audiobook copy id>/guide?position=<seconds from the start of the book>` and `POST` to the same address with `position` as JSON.
- The answer has `exact: true` when the place came from a read-along. Without one it answers `available: false` with `reason: "estimate"` until `estimate=1` is sent too, and then `exact: false`. `reason: "noText"` means no ebook of the book has had its text read.
