-- Session face images are private and are served through short-lived signed URLs.
insert into storage.buckets (id, name, public)
values ('parking-images', 'parking-images', false)
on conflict (id) do update set public = excluded.public;

drop policy if exists "Admins access parking images" on storage.objects;
create policy "Admins access parking images"
on storage.objects
for all
to authenticated
using (
  bucket_id = 'parking-images'
  and (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
)
with check (
  bucket_id = 'parking-images'
  and (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
);

drop policy if exists "Admins manage face ID images" on storage.objects;