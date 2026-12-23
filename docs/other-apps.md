# Other apps and AI assistants

Apps and tools made for other self-hosted servers can use Biblionox as if it were that server,
and an AI assistant can use your library through the Model Context Protocol (MCP). There are
three ways in, each at its own address:

| For | Address |
| --- | --- |
| Comic reader apps | `https://your-server/komga` <!-- leak-scan:allow --> |
| Book manager tools | `https://your-server/arr` (also `/arr/audiobooks` and `/arr/comics`) |
| AI assistants | `https://your-server/mcp` |

All three follow the same rules as the rest of Biblionox:

- They sign in with a Biblionox account, or with an API key made under **Account → API keys**.
  A key can be read-only and can be revoked at any time.
- Each person sees only what their account may see: their libraries, their age limit, and
  nothing with a tag hidden from them. Kids mode applies too.
- People with two-step sign-in use an API key, since these apps can't ask for a code.
- An admin can turn each one off under **Admin → Other apps and AI assistants**. They are on
  by default, and an address that is turned off answers "not found".

Use `https` whenever the server is reached from outside your home network: these apps send the
key or password with every request.

## Comic reader apps

Apps that can connect to a Komga server can connect to Biblionox: enter the address above as the <!-- leak-scan:allow -->
server address. It was built for what the Komga source for Mihon and its relatives asks for; <!-- leak-scan:allow -->
other apps may ask for things that aren't there yet.

Sign in with your user name and password, with your user name and an API key as the password,
or with an API key alone where the app has a field for one.

What you get:

- Your comics and manga libraries, series and issues. A comic that is in no series shows as a
  series of one.
- Reading a page at a time, covers, and searching and sorting.
- Read progress both ways: a place saved in the app shows in Biblionox, and the other way
  round.
- Downloading whole files, unless downloads are turned off for the account. Reading pages
  still works then.

What these apps show nothing for: collections, read lists, genres and tags. Books in formats
other than CBZ, CBR, CB7 and CBT are left out.

## Book manager tools

Tools made for Readarr can point at Biblionox: dashboards that show counts, phone remotes, and <!-- leak-scan:allow -->
indexer managers such as Prowlarr. Use the address above as the server address and an API key
as the API key. The key goes in the `X-Api-Key` header, or in the address as `?apikey=`.

Each address acts as one manager for one format, the way people run one per format: `/arr` for
ebooks, `/arr/audiobooks` for audiobooks and `/arr/comics` for comics.

What works, and who may do it:

| | Who |
| --- | --- |
| Books, authors, the wanted list, the release calendar, downloads in progress and history | Anyone signed in, limited to what they may see |
| Adding a book. This files a [request](acquisition.md), with the usual quota and approval | Anyone but guests |
| Following an author, starting a search, taking a book off the wanted list, removing a download | Members and admins |
| Listing, adding, changing and removing indexers | Admins |

Things to know:

- Removing a book through these tools only stops Biblionox looking for it. Books and files are
  never deleted this way.
- Libraries stand in for "root folders" and show by name. Real folder paths are not given out.
- Indexer API keys are stored encrypted and are never sent back; tools see `********`.
- Refresh and rescan commands are accepted and do nothing, since Biblionox does those itself.

### Keeping indexers in step from Prowlarr

In Prowlarr, add an application of the Readarr kind. Set the server address to your Biblionox <!-- leak-scan:allow -->
`/arr` address and the API key to an API key of an admin account. Prowlarr then adds its
indexers to Biblionox and keeps them up to date. Book categories (7000 to 7999) are used for
ebooks, 7030 for comics and 3030 for audiobooks.

Biblionox can also copy indexers from Prowlarr itself, under **Getting books**; see
[Getting books](acquisition.md). Use one or the other.

## AI assistants

Biblionox is an MCP server. An assistant that supports MCP over HTTP can search your library,
answer questions about what you own and have read, and keep your reading journal.

Set it up in the assistant with:

- Address: `https://your-server/mcp`
- A header `Authorization: Bearer <your API key>`

For example, in a client that reads a JSON settings file:

```json
{
  "mcpServers": {
    "biblionox": {
      "type": "http",
      "url": "https://your-server/mcp",
      "headers": { "Authorization": "Bearer bnx_your_key" }
    }
  }
}
```

The assistant acts as the person whose key it uses. It can do what that key can do and no
more. With a read-only key it is only offered the tools that read.

| Tool | What it does |
| --- | --- |
| `search_library` | Finds books, authors, series, shelves, your highlights and passages inside books |
| `list_books` | Lists books by format, reading status, author, series, rating or date added |
| `get_book` | One book: description, editions, and your status, rating, review and dates read |
| `continue_reading` | What you have started and not finished |
| `list_authors`, `list_series`, `get_series` | Authors and series, and a series in reading order |
| `list_libraries` | The libraries you can use |
| `list_shelves`, `get_shelf` | Your shelves and their books |
| `reading_stats` | Reading and listening time, streaks, books finished and goals |
| `list_highlights` | Your highlights and notes |
| `search_inside_book` | Passages in one book, when [full-text search](search.md) is on |
| `upcoming_releases` | Wanted books with a release date coming up |
| `list_requests` | Books you asked for and where each request stands |
| `update_my_book` | Sets your status, rating, review or favourite mark |
| `add_to_shelf`, `remove_from_shelf` | Changes one of your own shelves |
| `request_book` | Asks for a book, within your request quota |

Things to know:

- The assistant never gets book files, and never sees where files are kept on the server.
- Whatever the assistant reads is sent to the company that runs it. Titles, notes and
  highlights leave your server that way, so use a key for an account you are happy to share.
- Sign-in is by API key only. Assistants that can only connect through an OAuth sign-in page
  can't connect yet.
