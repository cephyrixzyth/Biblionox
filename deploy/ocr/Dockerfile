ARG BIBLIONOX_BASE=biblionox:local
FROM ${BIBLIONOX_BASE}
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends ocrmypdf poppler-utils tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*
ENV PDF_OCR_ENABLED=1 PDF_OCR_DIR=/data/ocr
USER node
