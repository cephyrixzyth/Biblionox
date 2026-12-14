# Searchable copies of scanned PDFs

An admin can run OCR on a PDF already in the library. Open its book page and
expand **Searchable PDF** beside the PDF holding. Enter the installed Tesseract
language code, such as `eng` or `eng+spa`, and select **Create searchable copy**.
Biblionox uses text already present in the source and recognizes image-only pages.

The job produces a separate searchable PDF. With full-text search enabled,
Biblionox indexes its text and opens a search match at the corresponding page.
An admin can download the derivative or select **Use searchable copy in the web
reader**. This preference is reversible and never replaces the source PDF.
The original file remains available for download and offline storage. A change
to the source makes the older derivative unavailable.

## Enable the optional worker

For Docker, build the optional image from an installed Biblionox image. The base
image must include PDF OCR support. Use a pinned tag or digest for the base.

```sh
docker build -f deploy/ocr/Dockerfile --build-arg BIBLIONOX_BASE=biblionox:local -t biblionox:ocr .
```

Set `BIBLIONOX_IMAGE=biblionox:ocr` for Compose. The optional image includes
English language data. For other languages, extend that image with the matching
Debian Tesseract packages, such as `tesseract-ocr-spa` for Spanish. Keep the
existing `/data` mount. It holds generated copies under `/data/ocr`.

On a native installation, make `ocrmypdf`, `pdfinfo` and `pdftotext` available on the
server's executable path, install the Tesseract language packages you need, and
set `PDF_OCR_ENABLED=1`. Set `PDF_OCR_DIR` to a writable directory outside the
media folders. Without an explicit path, native installs use `data/ocr` under
the server's working directory.

The worker accepts up to 300 pages and a 100 MB input. It runs one OCR lane per
job with a 30-minute OCR stage limit. A missing worker command, invalid input, or
unavailable language shows a failed job. A completed copy requires recognized
text. Administrators can cancel queued or running OCR.
