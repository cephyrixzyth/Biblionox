# Listening

Everything here works in the web app and the phone apps. Your settings, Up next, playlists and
bookmarks are kept on the server, so they follow you between devices.

## Up next and playlists

- **Up next** is the list of audiobooks to play after the current one. Add a book from its page
  with **Add to Up next**, or **Play next** to put it first. When a book ends, the next one starts
  on its own (turn this off in the player settings). A finished book leaves the list.
- **Playlists** are named lists you keep. **Play** starts the first book and puts the rest in Up
  next. Add a book to a playlist from its page. Only audiobooks go on playlists.

## Player settings

| Setting | Kept for | What it does |
| --- | --- | --- |
| Speed | each book | Change the speed and that book remembers it. |
| Volume boost | each book | Up to 3× louder than the recording, for quiet narrators. |
| Skip silence | each book | Jumps over pauses longer than ¾ of a second. The first time, the server finds the book's pauses, which takes a few minutes for a long book. |
| Even out loud and quiet | each book | Brings whispers and shouting closer together, for a noisy place or a late evening. In the browser. |
| Smart rewind | every book | After a pause, goes back a little: 3 seconds after a short pause, up to 30 seconds after an hour or more. |
| Skip buttons | every book | How far back and forward jump. |
| Shake to restart (phones) | every book | While the sleep timer runs, shaking the phone starts it again (or moves "end of chapter" to the next chapter). |

**Use my usual settings** clears a book's own settings. **Use this book's … for every book**
makes them your defaults.

## Your other devices

The player's own page lists what your other open browsers are playing, with buttons to pause them or move
back and forward from here, so a phone can work the player on a computer. **Play here instead** stops the
other one and carries on where it was. The phone app isn't part of this yet.

## Listen together

On the player's page, **Start listening together** gives a link to send to people with an account on your
server. Everyone who opens it hears the same moment of the book. Whoever pauses, moves or changes the speed
does it for everyone. Skip silence is off meanwhile. Only people who can play the book can join, and it ends
a few minutes after the last one leaves.

Both keep what is playing in the server's memory only. For developers: `/api/v2/listening/players` and
`/api/v2/listening/rooms`.

## Playing on a speaker or a TV

When the browser finds a device it can send sound to (Chromecast in Chrome and Edge, AirPlay in Safari),
the player settings have **Play on a speaker or TV**. The device fetches the book from your server itself,
so it must be able to reach the address you use. Volume boost and evening out work only on the device you
are listening with, so they are off while something else plays.

## Sleep timer

Stop after 5 to 60 minutes, or at the end of the chapter. The countdown shows on the player.

Over the last 20 seconds the sound eases down. Touch the player or add time and it is back to normal at
once. Where a browser does not let a page change the volume, playback just stops.

In the browser, **Set it by itself at bedtime** starts the timer whenever something plays in the hours
you choose. If you switch the timer off by hand, it stays off until the next night.

## An alarm for your book

In the phone app, under **More**, **Alarm for your book**, pick a time and the days. The phone rings then,
and a tap on the notification goes on with your audiobook. A phone doesn't let an app start playing by
itself while it is closed, so the tap is needed. The phone may ring a few minutes late, and stays quiet in
silent mode or Do Not Disturb. Signing out turns the alarm off.

## Undo a jump

In the browser, after you move a minute or more, by the bar, a chapter or a bookmark, **Back to**
takes you to where you were. It remembers the last ten jumps in what is playing.

## Big buttons

**Big buttons**, on the player's own page in the browser, fills the screen with play, skip and chapter
buttons large enough to hit without looking. The screen stays on where the browser allows it.

## When a book ends

If Up Next has something, it comes first. Otherwise, when the book is part of a series, the next
one you have not finished is offered: **Play now** or **Not now**. Turn on **Go on to the next book
in a series after a short countdown** to have it start by itself after 10 seconds. Only books you may
see are offered.

## Bookmarks

Open **Bookmarks** in the player to mark the current place, with an optional note. Notes can be
edited later.

A clip keeps a stretch of the book instead of one place. **Clip the last 30 seconds** keeps what you
just heard. For anything else, press **Start a clip here**, play on, and press **End the clip**. A
clip can be five minutes at most. Press its times to play it; it stops at its end. **Download the
clip** gives you the stretch as an MP3, for accounts that may download. The server needs ffmpeg for
that, which the Docker image has.

## Hearing a sample

An audiobook you haven't started has **Hear a sample** on its page. It plays two minutes from near
the front, past the opening credits. Your place, your history and your stats stay as they were.

## Audio tools

Tracks play in the order they are numbered (`2.mp3` before `10.mp3`). A book kept in a folder per
disc (`CD 1`, `Disc 02`) is one audiobook, as long as those folders hold nothing but that book.

On an audiobook's page, people who can change the library (not guests or requesters) get
**Audio tools**:

- **Read the files again**: finds each file's length and the chapters inside. New audiobooks get
  this after a library scan; the players need it to move around a book.
- **Chapter editor**: rename chapters, change where they start (as `1:02:03`), add or remove
  them, then **Save chapters**. **Find chapters from pauses** suggests chapters from long pauses
  for you to check before saving.
- **Write chapters into the file**: for a book that is one M4B, M4A or MP3 file.
- **Merge into one M4B**: joins a book's files into one M4B with its chapters, details and cover.
  Files that already hold the same kind of AAC are joined without touching the sound. Others are
  re-encoded as AAC at about the quality they have, or at the size you choose.
- **Split into a file per chapter**: cuts a one-file book at its chapters, without re-encoding.

Merge, split and writing chapters keep the files they replace in a hidden `.biblionox-originals`
folder inside the book's folder, unless you untick that. **Kept originals** lists them, puts a set
back, or deletes it once you're happy. Library scans skip the folder. Merge and split check that
the new files are as long as the old ones before they touch anything. All the tools need ffmpeg on the server (the Docker image has it).

## Listening in a podcast app

On an audiobook's page, **Podcast app** makes a private feed address for that book. Add it to any
podcast app (Apple Podcasts, Pocket Casts, AntennaPod…) and each track shows up as an episode,
oldest first. The address works without signing in, so treat it like a password: it is shown
only once, it stops if your account loses the book or its downloads, and **Stop this feed**
turns it off straight away. Your podcast app keeps its own place; it isn't synced back.

