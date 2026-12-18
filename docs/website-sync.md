# Website sync: connect any website to Rent Hatch

A workspace can keep its own website's product pages in step with its Rent Hatch catalog. Rent Hatch **pushes**: the owner presses **Sync to website** (Products page, or Settings → Website) and Rent Hatch sends every rental product to an address on the website. The website decides how to store and show them. Rent Hatch only adds and updates; it never asks the website to delete anything.

## What the owner needs

1. **Sync address**: an https URL on the website that implements the contract below.
2. **Secret key**: a long random string the website's developer creates and keeps on the website's server. The owner pastes the same value into Settings → Website. Rent Hatch stores it encrypted and never shows it again.

## The contract (for the website's developer)

Every request carries `Authorization: Bearer <key>`. Compare it in constant time and refuse everything when no key is configured. Answer `401` for a wrong key.

### `GET <sync address>` — connection test
Return `200` with `{ "ok": true }`. Change nothing. Rent Hatch calls this when the owner saves the connection.

### `POST <sync address>` — one product per request
```json
{
  "id": "6f1c…",                    // Rent Hatch product id: your key for matching, never changes
  "name": "4-Station Bungee Trampoline",
  "description": "Plain text. Blank lines separate paragraphs.",
  "status": "active",               // "active" | "draft" | "archived"
  "images": [
    { "id": "a91e…", "filename": "bungee.jpg", "mime": "image/jpeg", "data": "<base64 bytes>" }
  ]
}
```
- Match on `id`. Create the product the first time, update it afterwards. A rename must not create a copy.
- Show a product only while `status` is `"active"`.
- `images[].id` is stable per photo. Skip bytes you already have for that id; remove photos you stored from Rent Hatch that are no longer listed.
- Rent Hatch owns the name, description, photos and visibility. Keep your own marketing fields (SEO text, taglines, layout) on your side and do not overwrite them.
- Answer `200` with `{ "ok": true }` (add `"created": true` for a new product). For a problem answer `4xx`/`5xx` with `{ "error": "short plain sentence" }`; Rent Hatch shows that sentence to the owner.

### Rules Rent Hatch follows
- https only; the address must resolve to a public host (private, loopback and link-local addresses are refused). Redirects are not followed, so give the final address.
- One request at a time, 20 seconds each. A `401/403/404` stops the run (the same answer would repeat for every product). Each press stops after about 25 seconds and says how many are left; pressing Sync again continues.
- Only rental products are sent (not add-ons, fees or services). Draft and archived products are sent with that `status` so you can hide them.
- Keep your reply small (JSON under 64 KB): Rent Hatch ignores anything larger. Photos over 8 MB, or that are not images, are not sent (the owner is told).
- The sync address must use the standard https port (443).
- Only products **added after the website was first connected** are sent. Products that already existed are left alone, so a website that was filled in by hand is never overwritten.

## Reference implementation
`mgmfunusa.com` (Astro): `src/pages/api/sync/products.ts` and `src/lib/rent-hatch-sync.ts` in the `mgm_website` repository.
