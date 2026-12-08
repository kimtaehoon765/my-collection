-- Apply before deploying the barcode editor. Existing records remain unchanged.
alter table public.album_records add column if not exists barcode text;
create index if not exists album_records_barcode_idx on public.album_records (barcode) where barcode is not null;
