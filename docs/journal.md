# Your reading journal and stats

Biblionox keeps a private journal of what you read and listen to. It fills itself in from your
progress on every device (the web app, the phone apps, KOReader, Kobo and the Listening Room
apps), and you can add to it by hand.

## On a book's page

Under **Your reading** you can:

- **Set a status.** Want to read, Reading, Paused, Finished or Didn't finish. Leave it on
  *From my progress* and Biblionox works it out: a book you've opened is Reading, one you
  finished is Finished. Starting a book clears *Want to read*, and finishing one clears
  *Reading* and *Paused*.
- **Rate it** from half a star to five stars. Ratings brought in from other services can be in
  quarter stars.
- **Mark it as a favourite**, and write a review or notes. Tick *Has spoilers* to fold the
  review away for other people.
- **Say what it was like.** Give stars to the plot, characters, writing, setting and ending (and
  the narration of an audiobook), pick moods, say whether it was slow or fast, and add content notes
  such as *war* or *loss*. Below yours is what others on your server said. Their content notes stay
  folded away until you open them, since they can give the story away. Books kept private are left out.
- **Keep it private.** Other people on your server see your rating and review on the book's
  page unless you tick *Keep this book private*.
- **Set a day to finish by.** The page then says how many pages, or how much of the book, to read each
  day to make it.
- **Log reading done elsewhere.** Start the timer when you open a paper book, pause it when you stop for
  a while, then choose *Stop and log*. Or write down the minutes and pages afterwards. The timer is kept
  in this browser, so closing the page doesn't lose it. Logged time counts in your stats and goals.
- **Log past reads.** Each read-through has a start date, an end date, how it went and a note, such as
  why you stopped. Opening a
  book starts one for you; finishing it closes it. Reading a book again after finishing it
  starts a new one, so the page shows how many times you've read it.
- **See your reading history**: each sitting with its date, time spent, how far you got and the
  device. Remove a sitting if it shouldn't count.
- **Read incognito.** While it's on, nothing about that book is saved: not your place, not your
  history, not your stats. It lasts until you turn it off or close the browser tab.

## Time left

The readers and the book page show how long is left, such as “About 3 h 10 min left”. It comes from your own reading sessions in that book. With too few yet, your average pace across other books is used, which needs the book to have been read for [search](./search) or to have a page count. An audiobook goes by its remaining length at your playback speed.

**Stats** also shows your reading speed, in words a minute and pages an hour, once you have read for half an hour in ebooks whose length is known.

When you close a book after two minutes or more, a small card sums up the sitting: how long it was, the pages, and how far you got. You can mark how it felt; the face then shows beside that sitting on the book's page. Turn the card off under **Preferences → After reading**.

The book page also gives a likely finish date, from how much you have read in the last two weeks. When there is too little to go on, nothing is shown.

## Words and reading ease

Once a book's text has been read for [search](./search), its page says about how many words it has and,
for English and Spanish, how easy it is to read. Ease is worked out from the length of its sentences and
words, so it says nothing about how hard the ideas are.

## More like this

Lower on a book's page are up to twelve others from your library that are most like it, each with
what they share: an author, or tags. A tag that few books have counts for more than one that many
do, no author gets more than four places, and other books of the same series are left out, since the
series lists them. It is worked out from your library alone; nothing is sent anywhere. The phone app
shows the first six.

## Stats

The **Stats** page shows reading and listening time per day over the last week, month, quarter
or year, your current and longest streaks, a calendar of your year, and the books you spent the
longest with. Days follow your own time zone.

Time counts while you read or listen: each saved position adds the time since the one before,
and a break longer than ten minutes starts a new sitting rather than counting the gap.

**Where the time went** splits the same days by genre, author, language, decade or kind of book, or
by the time of day and the day of the week. A book with two genres counts for both, and a book's decade
is when it first came out. **Personal records** are your best day, your longest sitting and the month
you finished the most books.

### A month at a time

Open the current month at the bottom of the Stats page, then step back through earlier ones. Each shows
how it compares with the month before, the covers of finished books on a calendar, and where the time
went. **Save as a picture** makes an image of the month and its covers to share.

### Goals

Set a number of books to finish this year and a number of minutes a day. Home shows how far you
are with both, along with your streak, and can show the year's goal as a [wall of covers](./home).

Under **More goals** you can count books, minutes, pages or days with reading, over a day, a week, a
month or a year, and keep several at once. Weeks start on Monday.

### Year in review

Each year has its own page: books finished month by month, total time, your busiest month,
longest streak, most-read authors and your average rating.

## Challenges

The **Challenges** page has cards of prompts to tick off, such as *Set at sea* or *An author new to you*.
Start from a ready-made card, from the alphabet (one title for each letter), or write your own prompts, one
on each line. Choose a prompt to mark it as done, with one of the books you have finished or without. For a
one-letter prompt only titles that start with that letter are offered, with or without *The* or *A* in
front. Removing one leaves your books and journal as they are.

A challenge is private until you tick **Let others on this server join**. People who share their reading under
Community can then take it on with a card of their own, and everyone in it sees each other's names and how many
prompts they have done, not which books.

## Filters and shelves

The library and smart shelves can filter by any status (including Want to read, Paused and
Didn't finish), by minimum rating and by favourites, and can sort by your rating.

## For developers

The journal is under `/api/v2/journal`: `works/:workId` (GET and PATCH),
`works/:workId/reads` (POST), `reads/:id` (PATCH and DELETE), `works/:workId/impressions` (GET and PUT), `sessions`, `stats`,
`year/:year`, `insights?from=&to=` and `goals`. `stats`, `year`, `insights` and `goals` take a `tz` time zone name. Sending
`X-Incognito: 1` (or `"incognito": true`) with a progress save stores nothing.

Challenges are under `/api/v2/challenges`: GET and POST `{ name, prompts }`, `books` (GET),
`:id/prompts/:promptId` (PUT `{ done, workId? }`), `open` (GET), `open/:id` (POST, to join) and `:id`
(PATCH `{ open }` and DELETE).
`GET /api/v2/works/:id/text-facts` gives `{ words, ease, partial }`.

## Your own details

**Your own details**, in the journal on a book's page, holds notes that only you see: a status in your own
words, who gave or recommended the book, tropes, how much heat there is, and fields you name yourself.
**Your lists** gathers every value you have used, with the books under it. **Questions to think about**
has room for a few thoughts once you've finished.

## Cite or share a book

**Cite or share this book** writes the book in APA, MLA, Chicago, BibTeX or RIS, from the details saved
here. It also makes a QR code that opens the book for anyone with an account on your server. The code
uses the server's `PUBLIC_URL` when that is set.

## Reminders and rest days

Under **Reading habits** on the **Stats** page, choose a time and days for a reminder. It is left out on a
day you've already read. Where it arrives, in the app or on your phone, is set under **Notifications**.
A rest day without reading doesn't break your streak, and doesn't add to it.

## Ratings in points

**Preferences** can show and take ratings as stars, or as points out of 10 or 100. Ratings are kept in
quarter stars, so changing this never changes a rating.

## Recordings and pictures

A book's page has **Recordings and pictures**, for a voice note, a photo of a page, or the whole book read aloud by you for someone who can't be there at bedtime.

- **Record** uses this device's microphone. Pause as often as you like, then **Finish**, listen back, and save. Give a long reading in parts, one for each chapter; they are listed in the order they were made. Keep the page open while recording: the screen is kept on where the browser allows it.
- **Add a sound file** and **Add a picture** take ones you have already.
- Only you see them, until you tick **Share with everyone here who can see this book**. An admin can delete shared ones but doesn't see the ones you keep to yourself in the app.

A microphone only works in a browser when the site is opened over https (or on the server itself at `localhost`). Recordings are turned into MP3s, which every device plays, and need ffmpeg on the server; the Docker image has it. The place and phone a photo was taken with are left out. Everything is kept in the `media` folder beside the database and goes into [backups](./backup).
