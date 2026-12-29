# Periodicals and magazines

Create a **Periodicals** library in **Admin → Libraries** and point it at your magazine folder. Each publication has its own subfolder. Scan the library and then choose it in the **Library** menu to browse recent issues, narrow the list to one publication, or search across publication names and issue titles.

Place EPUB or PDF issues under the publication folder and start each filename with the publication date in `YYYY-MM-DD` form. For example:

```text
Magazines/
  Moon Review/
    2026-01-15 Vol. 2 Issue 7.pdf
    2026-11-23 - Winter Special.epub
  River Review/
    2026-01-10 Vol. 2 Issue 7.pdf
```

The leading date controls the display order. Volume and number are optional. A named special issue can have a date and title alone. Issues use Biblionox's normal readers and save progress independently.

To have new issues fetched for you, [follow the magazine](./acquisition#magazines).

To supply a cover, place a JPG, PNG, or WebP image beside the issue with the same basename. A PDF issue without one shows its first page, and an EPUB issue the cover inside it. Anything else uses Biblionox's generated artwork.

For an issue that needs different metadata, add a JSON file with the same basename followed by `.issue.json`. You can supply any of these fields:

```json
{
  "publication": "Moon Review",
  "title": "Winter Special",
  "issueDate": "2026-11-23",
  "volume": "2",
  "issueLabel": "Special"
}
```

Set `issueDate` in the sidecar when the media filename has no date. The scanner reports a problem for missing or invalid publication dates. It leaves originals in place and skips files it has already cataloged on a later scan.
