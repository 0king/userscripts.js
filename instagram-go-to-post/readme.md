# Instagram Go to Post Button

Tampermonkey / Violentmonkey userscript that surfaces Instagram's hidden **"Go to post"** action as a dedicated left-aligned button directly below each feed post's action bar (`<section>` with Like, Comment, Repost, Share, and Save).

## Behavior

- **Placement**: Inserts a dedicated row (`.ig-go-to-post-row`) immediately after the `<section>` action bar and directly above the caption inside each feed `<article>`.
- **Appearance**: Displays an external-link icon alongside a **"Go to post"** label that automatically adapts its foreground and subtle surface tint to Instagram's active dark or light theme.
- **New-tab navigation**: Opens the post in a new tab (`target="_blank" rel="noopener noreferrer"`) while stopping ancestor `<article data-interactable="|click|">` propagation so Instagram's feed click handlers do not intercept the click.
- **Username-prefixed URLs**: Prefers canonical `/<username>/p/<shortcode>/` or `/<username>/reel/<shortcode>/` permalinks by reading the author handle from the `<article>` header (falling back to `/p/<shortcode>/` or `/reel/<shortcode>/` if unavailable).
- **DOM + React fiber fallback**: Extracts the post permalink from `<time>` or header anchors first, and falls back to bounded, cycle-safe React fiber / props inspection (`__reactFiber$` / `__reactProps$`) when an `<article>` lacks a visible `/p/` or `/reel/` anchor.
- **Scope**:
  - Runs across feed views on `instagram.com` (Home, Following, Profile feed, Explore) and updates seamlessly across SPA route changes (`pushState`, `replaceState`, `popstate`) and infinite scroll (`MutationObserver`).
  - Skips standalone single-post/reel pages (`/p/<id>/`, `/reel/<id>/`, `/<username>/p/<id>/`, `/<username>/reel/<id>/`) and post modal dialogs (`[role="dialog"]`).
- **Least privilege**: Runs with `@grant none` and `@noframes`, with no external requests or scripts.

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Create a new userscript and paste the contents of `instagram-go-to-post.user.js` (or install from its raw `.user.js` file).
3. Browse `https://www.instagram.com/` — each feed post will display a **Go to post** button directly below its Like/Comment/Share/Save bar.

## Notes & Limitations

- **Recycled / re-rendered articles**: If Instagram updates or recycles an `<article>` during virtualized scrolling or React reconciliation, the script updates the button's `href` or re-inserts the row cleanly without creating duplicates.
- **Sponsored posts without permalinks**: Ads or promotional cards that lack both a `/p/` or `/reel/` link and underlying post shortcode metadata are skipped.
