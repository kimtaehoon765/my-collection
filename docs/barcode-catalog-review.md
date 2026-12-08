# Barcode and cover lookup

Deploy only after PR #3 (compact WebP storage) and the additive SQL in
`docs/barcode-catalog-database.sql` have been reviewed/applied. No production
data or settings were changed by development.

- Administrator: 작품 등록 → barcode scan (native BarcodeDetector where
  supported), USB reader or typed EAN/UPC → search → select exact release.
- MusicBrainz exact GTIN match with shared request throttling; UPCitemdb trial
  fallback (10 second minimum interval per page). Generic brand is not assumed
  to be a record label. Aladin/Discogs direct search links if no result.
- Existing records: 표지 없는 작품 검색 → review title/artist/media candidates,
  choose cover, confirm permission, save, then move to the next missing item.
- Cover Art Archive thumbnail or generic UPC candidate image is downloaded
  only after explicit selection; the existing 300px/20KB WebP pipeline runs on
  save. No automatic bulk copying, no overwrite without confirmation.
- Artwork rights are not guaranteed by API availability; the storage bucket has
  public URLs. Upload only authorized artwork. External download/CORS and
  database coverage are not guaranteed; direct photo input remains available.
- Camera support varies by browser; the printed barcode/USB reader is fallback.
- Barcode column is non-unique to support multiple copies, with duplicate
  confirmation in the editor and CSV import/export support.
- Live tests needed: Android camera, USB scanner, MusicBrainz and UPC fallback
  network/CORS, selected cover download, authenticated WebP upload and DB save.
  Standalone Node regression checks pass; local Chromium executable unavailable.
