# Instagram Username URL Redirect

Tampermonkey / userscript that automatically redirects un-prefixed Instagram Reel and Post URLs on initial/direct page load to include the author's username:

- `https://www.instagram.com/reels/<shortcode>/` → `https://www.instagram.com/<username>/reel/<shortcode>/`
- `https://www.instagram.com/p/<shortcode>/` → `https://www.instagram.com/<username>/p/<shortcode>/`

## Behavior

- **Direct / initial load only**: Matches only `/reels/*` and `/p/*` at `@run-at document-start` and does **not** hook `history.pushState` / `popstate`. In-app SPA navigation (such as scrolling through `/reels/` or clicking posts from the feed) is untouched.
- **Full redirect (`location.replace`)**: Replaces the current history entry so Instagram loads the `/<username>/...` layout without leaving a broken Back-button loop.
- **Preserves query strings and hashes**: Parameters (such as `?igsh=...` or `?img_index=...`) and URL `#fragments` are kept intact.
- **SPA abort safety**: If you click to another route inside Instagram before async resolution finishes, the pending redirect cancels cleanly.
- **Loop protection**: Uses a short-lived `sessionStorage` guard (`ig_username_redirect_guard`, 10s TTL) so if Instagram itself ever bounces the canonical URL back, the script will not reload infinitely.
- **Least privilege**: Runs with `@grant none` and `@noframes`, using only same-origin page data and `fetch` calls.

## Username Resolution Pipeline

Because Instagram shortcodes encode only the numeric media ID (not the author's handle), the script resolves the username through layered fallbacks covering both logged-in and logged-out browsing:

1. **Head Metadata & JSON-LD**: Inspects `link[rel="canonical"]`, `meta[property="og:url"]`, `meta[name="twitter:url"]`, and `script[type="application/ld+json"]` when they reference the current shortcode.
2. **Embedded SSR JSON (`ScheduledServerJS` / `data-sjs`)**: Scans `<script type="application/json">` payloads containing the target shortcode and matches the exact media object (`code`/`shortcode` or Base64-decoded 64-bit `pk`/`id`) to read `user.username` or `owner.username`.
3. **Same-Origin Media Info API** *(on `DOMContentLoaded` if SSR data did not already resolve)*: Decodes the shortcode to its 64-bit numeric media ID via `BigInt` and queries `/api/v1/media/<mediaId>/info/`. When a `ds_user_id` session cookie is present (logged in), this runs before the embed fallback; when logged out, the script checks public embeds first to avoid an unnecessary `401` round-trip.
4. **Public Embed Fallback**: Queries `/reel/<shortcode>/embed/captioned/` or `/p/<shortcode>/embed/captioned/` for public posts/reels when logged out or when the private media API returns unauthorized.
5. **Hydrated DOM Fallback**: Watches `<article header>` (for `/p/`) or `<main>` viewport links (for `/reels/`), strictly ignoring `<nav>`, `<footer>`, and `@mention` caption/comment links.

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) (also compatible with Violentmonkey).
2. Create a new script and paste the contents of `instagram-username-redirect.user.js` (or open the raw `.user.js` file URL).
3. Save and open a direct link such as `https://www.instagram.com/reels/DgQB-SIIRfY/` or `https://www.instagram.com/p/DgFtJ0GCARm/`.

## Limitations

- **Private posts while logged out**: Private accounts/posts behind an Instagram login wall cannot be resolved by anonymous embed or API requests; log in to resolve them via authenticated DOM/API state.
- **Collab posts**: When a post has multiple collaborators, the primary owner (`user.username` / `owner.username`, or first author link in header) is used.
