# Podcasts

Biblionox follows podcast feeds, lists their episodes, downloads them into a podcasts library and
remembers each person's place in each episode.

## Turning podcasts on

Podcasts work without any setup: follow a show and its episodes can be played straight from the
show's own server. To download episodes, add a library of the type **Podcasts** with a folder
(Admin, Libraries). Each show gets its own folder inside it, and episodes are saved as
`2026-12-10 - Episode title.mp3`.

Anyone who doesn't listen to podcasts can untick **Show podcasts in my menu** on the Podcasts page.
That only hides the menu entry for them; it changes nothing for anyone else.

## Following shows

On the Podcasts page you can:

- **Search** the podcast directory (see below) and press **Follow**.
- **Paste a feed address.** `itpc://`, `pcast://` and `feed://` links from podcast websites work
  too.
- **Import OPML**, the subscription list every podcast app can export. The shows are added at once
  and their episodes fill in over the next few minutes.
- **Export OPML** to take your subscriptions to another app.

Shows are shared on the server: when two people follow the same feed it is fetched and stored
once, but each person has their own list of shows and their own place in every episode.
Requester and guest accounts can follow shows that are already on the server and listen to them;
only members and admins can add new feeds, download episodes or change a show's settings.

## Folders, order and priority

On a show's page, open **How you keep this show** to put it in a folder, list its oldest episode first
(for stories told in order), or put its new episodes ahead of the others. These are yours alone;
other people who follow the show have their own.

The list of episodes can show only the ones you haven't played, or one season. **Mark all as played**
clears the whole show, and **Mark this and older as played** clears everything up to one episode.

## Leaving episodes out

A show's settings can turn away new episodes by words in the title, or by length: only titles with
*interview*, none with *trailer*, nothing under ten minutes. Episodes turned away stay in the list as
ignored, and you can bring one back with a click. Episodes already in the list are not touched.

## Private and paid feeds

Some feeds ask for a name and password. Paste the address, open **The feed asks for a sign-in, or is
only for you**, and fill them in. An address that already holds them, such as
`https://name:password@example.org/feed`, works too.

A feed with a sign-in is seen only by the person who added it, admins included. The password is stored
encrypted and is sent only to the site the feed came from, even if the feed moves or keeps its audio
elsewhere. For a paid feed whose address is itself the secret, tick **Only show this feed to me**.

## Skipping the opening and ending

On the page of a show you follow, **Skip the opening and ending** takes a number of seconds for each, up to
ten minutes. It is for you only, and works on the web and in the phone app. The opening is skipped when an
episode starts from its beginning; rewind to hear it. The episode stops and counts as played where the
ending begins; press play to hear it out. An episode too short to skip in is left alone.

## New episodes and downloads

Each feed is checked every hour by default (15 minutes to a week, per show). Biblionox asks the
feed's server for changes only, follows feeds that have moved, and waits longer between checks of
a feed that keeps failing. **Check now** on a show's page checks straight away.

Under **Download and keep settings** on a show's page:

| Setting | What it does |
| --- | --- |
| Download new episodes as they come out | New episodes download by themselves. Turning it on also downloads the latest episode now. At most 5 are queued per check, so a feed that resets itself can't flood the folder |
| Keep at most this many downloads | The oldest downloads beyond this number are removed |
| Remove downloads older than this many days | Measured from the episode's publish date |
| Remove a download once everyone following has played it | Removed when every follower has finished it |

These settings are shared by everyone who follows the show. Removed downloads stay listed and
can still be played from the show's server, and are not downloaded again by themselves.
**Ignore** keeps an episode from downloading by itself.

Episodes in a show's folder are never added to the library as books, even when the library is
scanned.

## Chapters and transcripts

When a show publishes chapters, the player (on the web and on the phone) lists them and can jump
between them, and the sleep timer can stop at the end of one. A downloaded episode that has chapters
inside its file uses those when the show publishes none (needs `ffprobe`, which the Docker image
includes).

When a show publishes a transcript, the player has a **Transcript** button. The line being spoken
is marked, and choosing a line's time plays from there. Transcripts without times are shown as
plain text.

The server fetches both from the show's site when someone plays the episode or opens the
transcript, and keeps a copy in its cache folder for a day.

## People, support and video

When a feed says who is in a show or an episode, their names and roles are listed with it, with a
link when they have a page. Links a show gives for supporting it are next to its website link.

An episode that is a video has a **Watch** button as well as **Play**. Watching and listening share
one place, so you can watch half on a screen and hear the rest.

## Keeping other podcast apps in step

There are two ways to share the shows you follow, and your place in each episode, with a podcast app:

- **The app syncs with Biblionox.** See [Other apps](other-apps.md#podcast-apps).
- **Biblionox syncs with an account you have elsewhere.** At the bottom of the Podcasts page, connect
  gpodder.net, a server like it, or a Nextcloud that has the GPodder Sync app (with an app password,
  made in Nextcloud under **Settings → Security**). It syncs every half hour, and when you press
  **Sync now**.

The first sync joins both lists. After that, following or unfollowing a show on one side does the same
on the other, and the newest place in an episode wins. Private shows stay here. What went wrong at the
last sync is shown beside the account. Your password there is stored encrypted and only sent to that
server. Only admins can connect a server on your home network, unless `ALLOW_PRIVATE_FETCH` is on.

## Search directory

Admins choose where search looks with `PUT /api/v2/podcasts/settings`:

| `directory` | Where search goes |
| --- | --- |
| `apple` (default) | The free public podcast directory most apps use. No account needed |
| `podcastindex` | The open podcast directory. Needs a free API key and secret (`podcastIndexKey`, `podcastIndexSecret`; the secret is stored encrypted) |
| `off` | No searches leave the server; shows are added by feed address or OPML only |

Searches send only the words typed to the directory. Show artwork is loaded by the browser from
the show's own server.

## API

All under `/api/v2/podcasts`, for any signed-in account unless noted.

| Route | |
| --- | --- |
| `GET /podcasts` | Your shows with unplayed and downloaded counts; `?all=1` for every show on the server |
| `POST /podcasts` `{ feedUrl, libraryId?, autoDownload? }` | Follow a feed (members add new feeds) |
| `GET /podcasts/:id` | A show and its episodes, newest first (`limit`, `offset`, `q`, `filter=downloaded`) |
| `PATCH /podcasts/:id` | Members: `autoDownload`, `keepEpisodes`, `keepDays`, `removePlayed`, `checkEveryMinutes`, `libraryId` |
| `POST /podcasts/:id/refresh` | Check the feed now |
| `PUT`/`DELETE /podcasts/:id/subscription` | Follow or unfollow |
| `GET`/`PUT /podcasts/:id/skips` `{ start, end }` | Seconds you skip at each end of its episodes |
| `DELETE /podcasts/:id` | Admins: remove the show for everyone; `?files=1` deletes its downloads too |
| `GET /podcasts/search?q=` | Search the directory |
| `GET`/`POST /podcasts/opml` | Export your subscriptions; import a list (members; body is the OPML text or `{ opml }`) |
| `GET /podcasts/episodes/recent`, `/in-progress` | New episodes across your shows; episodes you are partway through |
| `GET /podcasts/episodes/:id/audio` | The download, or a redirect to the show's own file |
| `GET /podcasts/episodes/:id/chapters`, `/transcript` | `{ chapters: [{ title, start, end, url? }] }`; `{ cues: [{ start, end, speaker?, text }] }`, times in seconds |
| `POST`/`DELETE /podcasts/episodes/:id/download` | Members: download, or remove the download |
| `POST /podcasts/episodes/:id/ignore` `{ ignored }` | Members |
| `POST`/`DELETE /podcasts/episodes/:id/progress` | Save your place `{ positionSec, durationSec, finished }`, or start over |
| `GET`/`PUT /podcasts/preferences` `{ enabled }` | Show or hide podcasts in your menu |
