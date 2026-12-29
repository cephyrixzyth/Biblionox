# Other apps and AI assistants

Apps and tools made for other self-hosted servers can use Biblionox as if it were that server,
and an AI assistant can use your library through the Model Context Protocol (MCP). There are
four ways in, each at its own address:

| For | Address |
| --- | --- |
| Comic reader apps | `https://your-server/komga` <!-- leak-scan:allow --> |
| Book manager tools | `https://your-server/arr` (also `/arr/audiobooks` and `/arr/comics`) |
| Podcast apps | `https://your-server` |
| AI assistants | `https://your-server/mcp` |

All four follow the same rules as the rest of Biblionox:

- They sign in with a Biblionox account, or with an API key made under **Account → API keys**.
  A key can be read-only and can be revoked at any time. AI assistants can also be let in from
  a sign-in page, with no key to copy.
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

- Collections: each of your own shelves that has comics on it shows as a
  collection of the series those comics belong to. Smart shelves count too.
- Read lists: each story arc and reading list shows as a read list, in its own order, and the
  app's next and previous buttons follow that order.

Apps that can edit collections and read lists change them here too. A new collection is a new
shelf of yours with every issue of the series you chose; adding or removing a series puts its
issues on the shelf or takes them off. Removing a collection removes the shelf, unless it also
has other books on it: then only the comics come off. Smart shelves are changed only by their
rules, in Biblionox. A read list is a story arc, which everyone on the server shares, so guests
can't change one, and neither can someone who can't see every issue in it. Some apps offer
these changes only to admins.

Collections and read lists hold only what you may see, and one that would be empty for you isn't
listed.

What these apps show nothing for: genres and tags. Books in formats other than CBZ, CBR, CB7
and CBT are left out.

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
| Changing a book's title, description, release date or genres | Admins |
| Listing, adding, changing and removing indexers | Admins |

Things to know:

- Removing a book through these tools only stops Biblionox looking for it. Books and files are
  never deleted this way.
- An edit made through these tools is kept like an edit on the book's own details page: it
  wins over what metadata sources say, and is written into the book's files when the library
  is set to do that. These tools send the whole book each time they save, so only what
  actually differs counts, and a blank description or an empty genre list changes nothing.
  Clear a detail in Biblionox itself. Authors, series and covers are also edited there.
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

## Podcast apps

A podcast app that can sync with gpodder.net can sync with Biblionox instead: AntennaPod, gPodder,
Kasts and others. It then follows the shows you follow here, and your place in each episode goes
both ways.

- In the app's sync settings choose gpodder.net with a server of your own, and give the address of
  your Biblionox, your name and your password (or an API key as the password). In AntennaPod that is
  **Settings → Synchronization → gpodder.net → Custom server**.
- Apps that know the GPodder Sync app of Nextcloud, and ask for a server, name and password, work
  with the same address. Apps that open the sign-in page of a Nextcloud don't.
- All apps you connect share the one list of shows. An app sending its list the first time adds to
  it and never takes shows away.
- A feed that is new to the server is added, as if you had added it on the Podcasts page. Guests and
  requesters can only follow shows that are here already.
- Private shows aren't passed on, since their address is often the key to them.
- Marking an episode as not played in an app starts it over here; the other way round isn't passed on.

If you'd rather keep the account you have at gpodder.net or in your Nextcloud, Biblionox can sync with
that instead: see [Podcasts](podcasts.md#keeping-other-podcast-apps-in-step).

## AI assistants

Biblionox is an MCP server. An assistant that supports MCP over HTTP can search your library,
answer questions about what you own and have read, and keep your reading journal.

There are two ways to connect one.

### Signing in from the assistant

Give the assistant only the address, `https://your-server/mcp`. It opens Biblionox in your
browser, where you sign in as usual (two-step sign-in and single sign-on included) and see a
page that says which assistant is asking and where your answer will be sent. Choose **Allow**,
and tick **Read only** if it should only look. The assistant is then connected, with no key
to copy.

- The page shows the assistant's own name for itself, which Biblionox can't check. Say yes
  only when you started the connection yourself, a moment ago, in the assistant.
- Connected assistants are listed under **Account → Connected AI assistants**. Removing one
  there cuts it off at once.
- What the assistant holds works only at the `/mcp` address, not on the rest of the server,
  and renews itself every hour. An assistant that isn't used for 90 days has to be connected
  again. Signing out everywhere, a new password set by an admin, or turning the account off
  ends every connection.
- Kids mode has to be off to connect an assistant.
- Assistants that run on a company's servers, rather than on your computer, can only reach
  Biblionox if your server has a public `https` address. Set `PUBLIC_URL` to that address so
  the sign-in page is found.

For people who set up clients by hand: this is OAuth 2.1 with PKCE as the MCP authorization
specification describes it. The server publishes
`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`,
takes clients that name themselves by a Client ID Metadata Document, and still offers dynamic
client registration at `/oauth/register` for older clients. Scopes are `read` and `write`.

### With an API key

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

Either way, the assistant acts as the person who connected it. It can do what that person's
account can do and no more. With a read-only key or a read-only connection it is only offered
the tools that read.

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
  highlights leave your server that way, so connect an account you are happy to share.
