// ==UserScript==
// @name         Instagram Username URL Redirect
// @namespace    https://github.com/userscripts/instagram-username-redirect
// @version      1.0.0
// @description  Redirects Instagram /reels/<id>/ and /p/<id>/ direct page loads to /<username>/reel/<id>/ and /<username>/p/<id>/ while preserving query strings and hashes.
// @match        https://www.instagram.com/reels/*
// @match        https://www.instagram.com/p/*
// @match        https://instagram.com/reels/*
// @match        https://instagram.com/p/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(function () {
  "use strict";

  const LOG_PREFIX = "[IG Username Redirect]";
  const TARGET_PATH_REGEX = /^\/(reels|p)\/([A-Za-z0-9_-]+)\/?$/;
  const TARGET_SEGMENT_BY_TYPE = Object.freeze({
    reels: "reel",
    p: "p",
  });
  const CANONICAL_USER_MEDIA_REGEX =
    /^\/([A-Za-z0-9._]{1,30})\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)\/?$/;
  const SINGLE_USER_PATH_REGEX = /^\/([A-Za-z0-9._]{1,30})\/?$/;
  const USERNAME_REGEX = /^[A-Za-z0-9._]{1,30}$/;

  const IG_BASE64_ALPHABET =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const IG_WEB_APP_ID = "936619743392459";

  const LOOP_GUARD_STORAGE_KEY = "ig_username_redirect_guard";
  const LOOP_GUARD_TTL_MS = 10_000;
  const OBSERVER_TIMEOUT_MS = 12_000;
  const MAX_JSON_WALK_NODES = 100_000;

  // Top-level Instagram routes that can appear in links/URLs and must never be treated as usernames.
  const RESERVED_PATH_SEGMENTS = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "explore",
    "direct",
    "accounts",
    "api",
    "static",
    "about",
    "legal",
    "developer",
    "developers",
    "oauth",
    "challenge",
    "ar",
    "audio",
    "locations",
    "tags",
    "web",
    "lite",
    "nametag",
    "session",
    "graphql",
    "privacy",
    "terms",
    "help",
    "directory",
    "emails",
    "download",
    "blog",
    "press",
    "shopping",
    "shop",
    "ads",
    "business",
    "creators",
    "safety",
  ]);

  /**
   * Parses an Instagram `/reels/<shortcode>/` or `/p/<shortcode>/` pathname.
   *
   * @param {string} pathname
   * @returns {{ type: "reels" | "p", shortcode: string } | null}
   */
  function parseTargetRoute(pathname) {
    if (typeof pathname !== "string") return null;
    const match = TARGET_PATH_REGEX.exec(pathname);
    if (!match) return null;
    return {
      type: match[1],
      shortcode: match[2],
    };
  }

  /**
   * Validates that a string is a syntactically plausible, non-reserved Instagram username.
   *
   * @param {unknown} candidate
   * @returns {candidate is string}
   */
  function isValidUsername(candidate) {
    if (typeof candidate !== "string") return false;
    if (!USERNAME_REGEX.test(candidate)) return false;
    if (/^\.+$/.test(candidate)) return false;
    return !RESERVED_PATH_SEGMENTS.has(candidate.toLowerCase());
  }

  /**
   * Trims whitespace and optional leading `@` before validating as a username.
   *
   * @param {unknown} raw
   * @returns {string | null}
   */
  function normalizeUsername(raw) {
    if (typeof raw !== "string") return null;
    const cleaned = raw.trim().replace(/^@+/, "");
    return isValidUsername(cleaned) ? cleaned : null;
  }

  /**
   * Builds the canonical username-prefixed URL while preserving origin, search, and hash.
   *
   * @param {Pick<Location, "origin" | "search" | "hash">} locationObj
   * @param {{ type: "reels" | "p", shortcode: string }} route
   * @param {string} username
   * @returns {string}
   */
  function buildTargetUrl(locationObj, route, username) {
    const targetSegment = TARGET_SEGMENT_BY_TYPE[route.type];
    return `${locationObj.origin}/${username}/${targetSegment}/${route.shortcode}/${locationObj.search}${locationObj.hash}`;
  }

  /**
   * Decodes an Instagram Base64 media shortcode into its numeric 64-bit media ID string.
   * For share codes longer than 11 characters, only the leading 11-character media prefix is decoded.
   *
   * @param {string} shortcode
   * @returns {string | null}
   */
  function shortcodeToMediaId(shortcode) {
    if (typeof shortcode !== "string" || shortcode.length === 0) return null;
    if (typeof BigInt !== "function") return null;

    const mediaCode = shortcode.length > 11 ? shortcode.slice(0, 11) : shortcode;
    let id = 0n;
    for (let i = 0; i < mediaCode.length; i += 1) {
      const idx = IG_BASE64_ALPHABET.indexOf(mediaCode[i]);
      if (idx === -1) return null;
      id = id * 64n + BigInt(idx);
    }
    return id > 0n ? id.toString(10) : null;
  }

  /**
   * Extracts the numeric media PK prefix from an ID value (e.g. `"12345_67890"` -> `"12345"`).
   *
   * @param {unknown} rawId
   * @returns {string | null}
   */
  function normalizeMediaId(rawId) {
    if (typeof rawId === "bigint") return rawId.toString(10);
    if (typeof rawId === "number") {
      return Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : null;
    }
    if (typeof rawId !== "string") return null;
    const prefix = rawId.split("_")[0];
    return /^\d+$/.test(prefix) ? prefix : null;
  }

  /**
   * Safely parses a URL string against `baseOrigin` and ensures it belongs to Instagram web.
   *
   * @param {string} rawUrl
   * @param {string} baseOrigin
   * @returns {URL | null}
   */
  function parseInstagramUrl(rawUrl, baseOrigin) {
    if (typeof rawUrl !== "string" || rawUrl.trim() === "") return null;
    try {
      const parsed = new URL(rawUrl, baseOrigin);
      const host = parsed.hostname.toLowerCase();
      if (host !== "www.instagram.com" && host !== "instagram.com") {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Extracts a username from a single-segment profile URL such as `/karishmasharma22/`.
   *
   * @param {string} rawUrlOrPath
   * @param {string} baseOrigin
   * @returns {string | null}
   */
  function extractUsernameFromPath(rawUrlOrPath, baseOrigin) {
    const parsed = parseInstagramUrl(rawUrlOrPath, baseOrigin);
    if (!parsed) return null;
    const match = SINGLE_USER_PATH_REGEX.exec(parsed.pathname);
    if (!match) return null;
    return isValidUsername(match[1]) ? match[1] : null;
  }

  /**
   * Extracts a username from a username-prefixed media URL matching the expected shortcode.
   *
   * @param {string} rawUrl
   * @param {string} expectedShortcode
   * @param {string} baseOrigin
   * @returns {string | null}
   */
  function extractUsernameFromMediaUrl(rawUrl, expectedShortcode, baseOrigin) {
    const parsed = parseInstagramUrl(rawUrl, baseOrigin);
    if (!parsed) return null;
    const match = CANONICAL_USER_MEDIA_REGEX.exec(parsed.pathname);
    if (!match || match[2] !== expectedShortcode) return null;
    return isValidUsername(match[1]) ? match[1] : null;
  }

  /**
   * Checks whether `shortcode` was recently redirected to guard against redirect loops.
   *
   * @param {string} shortcode
   * @param {Storage | null | undefined} storage
   * @param {number} [now]
   * @returns {boolean}
   */
  function wasRecentlyRedirected(shortcode, storage, now = Date.now()) {
    if (!storage) return false;
    try {
      const raw = storage.getItem(LOOP_GUARD_STORAGE_KEY);
      if (!raw) return false;
      const record = JSON.parse(raw);
      return (
        record &&
        record.shortcode === shortcode &&
        typeof record.timestamp === "number" &&
        now - record.timestamp >= 0 &&
        now - record.timestamp < LOOP_GUARD_TTL_MS
      );
    } catch {
      return false;
    }
  }

  /**
   * Records a redirect in sessionStorage for loop protection.
   *
   * @param {string} shortcode
   * @param {Storage | null | undefined} storage
   * @param {number} [now]
   */
  function markRedirected(shortcode, storage, now = Date.now()) {
    if (!storage) return;
    try {
      storage.setItem(
        LOOP_GUARD_STORAGE_KEY,
        JSON.stringify({ shortcode, timestamp: now })
      );
    } catch {
      // Ignore storage quota or disabled storage errors.
    }
  }

  /**
   * Extracts an author username from canonical/Open Graph tags or JSON-LD script blocks.
   *
   * @param {Document} doc
   * @param {string} shortcode
   * @param {string} baseOrigin
   * @returns {string | null}
   */
  function extractFromHead(doc, shortcode, baseOrigin) {
    const urlTags = doc.querySelectorAll(
      'link[rel="canonical"], meta[property="og:url"], meta[name="twitter:url"]'
    );
    for (const tag of urlTags) {
      const raw =
        tag.tagName === "LINK"
          ? tag.getAttribute("href")
          : tag.getAttribute("content");
      const username = extractUsernameFromMediaUrl(raw || "", shortcode, baseOrigin);
      if (username) return username;
    }

    const ldScripts = doc.querySelectorAll('script[type="application/ld+json"]');
    for (const script of ldScripts) {
      const username = extractFromJsonLdText(
        script.textContent || "",
        shortcode,
        baseOrigin
      );
      if (username) return username;
    }

    return null;
  }

  /**
   * Parses a JSON-LD text block for an author matching `shortcode`.
   *
   * @param {string} rawJson
   * @param {string} shortcode
   * @param {string} baseOrigin
   * @returns {string | null}
   */
  function extractFromJsonLdText(rawJson, shortcode, baseOrigin) {
    if (!rawJson.trim()) return null;
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return null;
    }

    const entries = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;

      const entityRefs = [
        entry.url,
        entry["@id"],
        entry.mainEntityOfPage && entry.mainEntityOfPage["@id"],
        entry.mainEntityOfPage && entry.mainEntityOfPage.url,
      ].filter((v) => typeof v === "string");

      const referencesShortcode = entityRefs.some((ref) => {
        const parsedRef = parseInstagramUrl(ref, baseOrigin);
        if (!parsedRef) return false;
        const pathParts = parsedRef.pathname.split("/").filter(Boolean);
        return pathParts.includes(shortcode);
      });
      if (entityRefs.length > 0 && !referencesShortcode) continue;

      const author = entry.author;
      if (!author || typeof author !== "object") continue;

      const candidate =
        normalizeUsername(author.alternateName) ||
        normalizeUsername(author.identifier && author.identifier.value) ||
        extractUsernameFromPath(author.url || "", baseOrigin);
      if (candidate) return candidate;
    }

    return null;
  }

  /**
   * Iteratively searches a parsed JSON payload (e.g. ScheduledServerJS) for the media object
   * matching `targetShortcode` or `targetMediaId` and returns its owner's username.
   *
   * @param {unknown} root
   * @param {string} targetShortcode
   * @param {string | null} targetMediaId
   * @returns {string | null}
   */
  function extractUsernameFromJsonTree(root, targetShortcode, targetMediaId) {
    if (!root || typeof root !== "object") return null;

    const stack = [root];
    const seen = new Set();
    let visited = 0;

    while (stack.length > 0 && visited < MAX_JSON_WALK_NODES) {
      const current = stack.pop();
      if (!current || typeof current !== "object" || seen.has(current)) continue;
      seen.add(current);
      visited += 1;

      if (!Array.isArray(current)) {
        const objCode =
          typeof current.code === "string"
            ? current.code
            : typeof current.shortcode === "string"
              ? current.shortcode
              : null;
        const objMediaId = normalizeMediaId(current.pk ?? current.id);

        const matchesCode = objCode !== null && objCode === targetShortcode;
        const matchesId =
          targetMediaId !== null &&
          objMediaId !== null &&
          objMediaId === targetMediaId &&
          (Boolean(current.user) ||
            Boolean(current.owner) ||
            current.media_type !== undefined ||
            current.product_type !== undefined);

        if (matchesCode || matchesId) {
          const ownerUsername =
            normalizeUsername(current.user && current.user.username) ||
            normalizeUsername(current.owner && current.owner.username);
          if (ownerUsername) return ownerUsername;
        }
      }

      const values = Array.isArray(current) ? current : Object.values(current);
      for (let i = 0; i < values.length; i += 1) {
        const val = values[i];
        if (val && typeof val === "object" && !seen.has(val)) {
          stack.push(val);
        }
      }
    }

    return null;
  }

  /**
   * Scans `<script type="application/json">` nodes (such as `data-sjs` / ScheduledServerJS)
   * that mention `shortcode` and extracts the author username.
   *
   * @param {Iterable<Element>} scriptNodes
   * @param {string} shortcode
   * @param {string | null} mediaId
   * @returns {string | null}
   */
  function extractFromEmbeddedScripts(scriptNodes, shortcode, mediaId) {
    for (const script of scriptNodes) {
      const text = script.textContent;
      if (!text || !text.includes(shortcode)) continue;
      try {
        const parsed = JSON.parse(text);
        const username = extractUsernameFromJsonTree(parsed, shortcode, mediaId);
        if (username) return username;
      } catch {
        // Ignore non-JSON or partially streamed script tags.
      }
    }
    return null;
  }

  /**
   * Fetches media metadata from Instagram's same-origin `/api/v1/media/<id>/info/` endpoint
   * (primarily succeeds in authenticated sessions).
   *
   * @param {string} origin
   * @param {{ shortcode: string }} route
   * @param {string | null} mediaId
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<string | null>}
   */
  async function fetchFromMediaInfoApi(origin, route, mediaId, signal) {
    if (!mediaId || typeof fetch !== "function") return null;

    const endpoint = `${origin}/api/v1/media/${mediaId}/info/`;
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        credentials: "include",
        signal,
        headers: {
          "x-ig-app-id": IG_WEB_APP_ID,
          "x-requested-with": "XMLHttpRequest",
          accept: "application/json",
        },
      });

      if (!response.ok) return null;
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("json")) return null;

      const data = await response.json();
      const items = Array.isArray(data && data.items) ? data.items : [];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const itemMediaId = normalizeMediaId(item.pk ?? item.id);
        const matches =
          item.code === route.shortcode ||
          (itemMediaId !== null && itemMediaId === mediaId);
        if (!matches) continue;

        const username =
          normalizeUsername(item.user && item.user.username) ||
          normalizeUsername(item.owner && item.owner.username);
        if (username) return username;
      }
    } catch {
      // Ignore network/abort/auth failures and fall through to next resolver.
    }

    return null;
  }

  /**
   * Extracts the post/reel author username from an Instagram `/embed/captioned/` HTML document.
   *
   * @param {string} html
   * @param {string} shortcode
   * @param {string} baseOrigin
   * @returns {string | null}
   */
  function extractUsernameFromEmbedHtml(html, shortcode, baseOrigin) {
    if (typeof html !== "string" || !html) return null;

    if (typeof DOMParser === "function") {
      try {
        const doc = new DOMParser().parseFromString(html, "text/html");
        const headerLinks = doc.querySelectorAll(
          'a.Username, a.HeaderText, .Header a[href], header a[href], a[data-log-event="profileClick"]'
        );
        for (const link of headerLinks) {
          const username = extractUsernameFromPath(
            link.getAttribute("href") || "",
            baseOrigin
          );
          if (username) return username;
        }
      } catch {
        // Fall through to script regex extraction.
      }
    }

    if (!html.includes(shortcode)) return null;

    // Instagram embed scripts sometimes serialize `contextJSON` inside an escaped JSON string
    // and may include nested objects (e.g. profile_pic_url_info) before `username`.
    const ownerPatterns = [
      /"owner"\s*:\s*\{[\s\S]{0,1200}?"username"\s*:\s*"([A-Za-z0-9._]{1,30})"/,
      /\\"owner\\"\s*:\s*\{[\s\S]{0,1200}?\\"username\\"\s*:\s*\\"([A-Za-z0-9._]{1,30})\\"/,
      /"user"\s*:\s*\{[\s\S]{0,1200}?"username"\s*:\s*"([A-Za-z0-9._]{1,30})"/,
      /\\"user\\"\s*:\s*\{[\s\S]{0,1200}?\\"username\\"\s*:\s*\\"([A-Za-z0-9._]{1,30})\\"/,
    ];
    for (const pattern of ownerPatterns) {
      const match = pattern.exec(html);
      if (match && isValidUsername(match[1])) {
        return match[1];
      }
    }

    return null;
  }

  /**
   * Fetches Instagram's public `/embed/captioned/` HTML page as a logged-out-friendly fallback.
   *
   * @param {string} origin
   * @param {{ type: "reels" | "p", shortcode: string }} route
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<string | null>}
   */
  async function fetchFromEmbedPages(origin, route, signal) {
    if (typeof fetch !== "function") return null;
    const segments = route.type === "reels" ? ["reel", "p"] : ["p"];

    for (const segment of segments) {
      const embedUrl = `${origin}/${segment}/${route.shortcode}/embed/captioned/`;
      try {
        const response = await fetch(embedUrl, {
          method: "GET",
          credentials: "same-origin",
          signal,
        });
        if (!response.ok) continue;

        const html = await response.text();
        const username = extractUsernameFromEmbedHtml(
          html,
          route.shortcode,
          origin
        );
        if (username) return username;
      } catch (err) {
        if (err && err.name === "AbortError") return null;
      }
    }

    return null;
  }

  /**
   * Checks whether an element sits inside global navigation or footer chrome.
   *
   * @param {Element} el
   * @returns {boolean}
   */
  function isInsideChrome(el) {
    return typeof el.closest === "function" && Boolean(el.closest("nav, footer"));
  }

  /**
   * Extracts a validated username from a rendered anchor element, optionally enforcing
   * exact text matching and rejecting `@mention` text to avoid caption/comment mentions.
   *
   * @param {Element | null | undefined} anchor
   * @param {string} baseOrigin
   * @param {{ requireTextMatch?: boolean, forbidAtPrefix?: boolean }} [options]
   * @returns {string | null}
   */
  function extractUsernameFromAnchor(anchor, baseOrigin, options = {}) {
    const { requireTextMatch = true, forbidAtPrefix = true } = options;
    if (!anchor || isInsideChrome(anchor)) return null;

    const href = anchor.getAttribute("href");
    if (!href) return null;

    const username = extractUsernameFromPath(href, baseOrigin);
    if (!username) return null;

    const rawText = (anchor.textContent || "").trim();
    if (forbidAtPrefix && rawText.startsWith("@")) return null;

    if (requireTextMatch) {
      const normalizedText = rawText.replace(/^@+/, "");
      if (normalizedText.toLowerCase() !== username.toLowerCase()) return null;
    }

    return username;
  }

  /**
   * Extracts the post or reel author username from the hydrated page DOM.
   * Scoped strictly to `article`/`main` containers so sidebar profile links are ignored.
   *
   * @param {Document} doc
   * @param {{ type: "reels" | "p", shortcode: string }} route
   * @param {string} baseOrigin
   * @param {{ innerHeight?: number }} [win]
   * @returns {string | null}
   */
  function extractFromDom(doc, route, baseOrigin, win = window) {
    if (route.type === "p") {
      const headerLinks = doc.querySelectorAll(
        'article header a[href^="/"], main header a[href^="/"], [role="main"] header a[href^="/"]'
      );
      for (const link of headerLinks) {
        const username = extractUsernameFromAnchor(link, baseOrigin, {
          requireTextMatch: true,
          forbidAtPrefix: true,
        });
        if (username) return username;
      }
      for (const link of headerLinks) {
        const username = extractUsernameFromAnchor(link, baseOrigin, {
          requireTextMatch: false,
          forbidAtPrefix: true,
        });
        if (username) return username;
      }

      const articleLinks = doc.querySelectorAll('main article a[href^="/"], article a[href^="/"]');
      for (const link of articleLinks) {
        const username = extractUsernameFromAnchor(link, baseOrigin, {
          requireTextMatch: true,
          forbidAtPrefix: true,
        });
        if (username) return username;
      }
      return null;
    }

    // For /reels/<id>/, inspect only the active main reel viewport container.
    const mainRoot = doc.querySelector('main, [role="main"]');
    if (!mainRoot) return null;

    const links = mainRoot.querySelectorAll('a[href^="/"]');
    const viewportHeight =
      typeof win.innerHeight === "number" && win.innerHeight > 0
        ? win.innerHeight
        : 900;

    let fallbackCandidate = null;
    for (const link of links) {
      if (
        typeof link.closest === "function" &&
        link.closest('[aria-label*="Comment" i]')
      ) {
        continue;
      }
      const username = extractUsernameFromAnchor(link, baseOrigin, {
        requireTextMatch: true,
        forbidAtPrefix: true,
      });
      if (!username) continue;

      if (!fallbackCandidate) fallbackCandidate = username;
      if (typeof link.getBoundingClientRect === "function") {
        const rect = link.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > 0 && rect.top < viewportHeight) {
          return username;
        }
      }
    }

    return fallbackCandidate;
  }

  /**
   * Initializes redirect resolution for the initial page load only.
   */
  function main() {
    const initialRoute = parseTargetRoute(window.location.pathname);
    if (!initialRoute) return;

    const initialPathname = window.location.pathname;
    const origin = window.location.origin;
    const mediaId = shortcodeToMediaId(initialRoute.shortcode);

    let storage = null;
    try {
      storage = window.sessionStorage;
    } catch {
      storage = null;
    }

    if (wasRecentlyRedirected(initialRoute.shortcode, storage)) {
      console.warn(
        `${LOG_PREFIX} Skipping redirect to prevent loop for shortcode ${initialRoute.shortcode}.`
      );
      return;
    }

    let finished = false;
    let observer = null;
    let timeoutId = null;
    const abortController =
      typeof AbortController === "function" ? new AbortController() : null;

    function cleanup() {
      finished = true;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (abortController) {
        abortController.abort();
      }
    }

    function redirectWithUsername(rawUsername) {
      if (finished) return false;

      // Do not hijack navigation if the user already moved elsewhere via Instagram's SPA.
      if (window.location.pathname !== initialPathname) {
        cleanup();
        return false;
      }

      const username = normalizeUsername(rawUsername);
      if (!username) return false;

      const targetUrl = buildTargetUrl(window.location, initialRoute, username);
      if (targetUrl === window.location.href) {
        cleanup();
        return false;
      }

      cleanup();
      markRedirected(initialRoute.shortcode, storage);
      window.location.replace(targetUrl);
      return true;
    }

    function trySyncExtraction() {
      if (finished) return true;
      if (window.location.pathname !== initialPathname) {
        cleanup();
        return true;
      }

      const fromHead = extractFromHead(document, initialRoute.shortcode, origin);
      if (fromHead && redirectWithUsername(fromHead)) return true;

      const jsonScripts = document.querySelectorAll(
        'script[type="application/json"]'
      );
      const fromScripts = extractFromEmbeddedScripts(
        jsonScripts,
        initialRoute.shortcode,
        mediaId
      );
      if (fromScripts && redirectWithUsername(fromScripts)) return true;

      const fromDom = extractFromDom(document, initialRoute, origin, window);
      if (fromDom && redirectWithUsername(fromDom)) return true;

      return false;
    }

    async function runNetworkFallbacks() {
      if (finished) return;
      const signal = abortController ? abortController.signal : undefined;

      // Logged-out sessions lack ds_user_id and almost always get 401 from /api/v1/media/,
      // so try public embeds first when logged out and the API first when logged in.
      let hasLoggedInCookie = false;
      try {
        hasLoggedInCookie =
          typeof document.cookie === "string" &&
          /(?:^|;\s*)ds_user_id=\d+/.test(document.cookie);
      } catch {
        hasLoggedInCookie = false;
      }

      const resolvers = hasLoggedInCookie
        ? [
            () => fetchFromMediaInfoApi(origin, initialRoute, mediaId, signal),
            () => fetchFromEmbedPages(origin, initialRoute, signal),
          ]
        : [
            () => fetchFromEmbedPages(origin, initialRoute, signal),
            () => fetchFromMediaInfoApi(origin, initialRoute, mediaId, signal),
          ];

      for (const resolve of resolvers) {
        const found = await resolve();
        if (finished || (found && redirectWithUsername(found))) return;
      }
    }

    function inspectAddedNodes(mutations) {
      const addedJsonScripts = [];
      let sawHeadOrLdOrDom = false;

      for (const mutation of mutations) {
        if (
          mutation.target &&
          mutation.target.nodeType === 1 &&
          mutation.target.tagName === "SCRIPT"
        ) {
          const targetType = (
            mutation.target.getAttribute("type") || ""
          ).toLowerCase();
          if (targetType === "application/json") {
            addedJsonScripts.push(mutation.target);
          } else if (targetType === "application/ld+json") {
            sawHeadOrLdOrDom = true;
          }
        }

        for (const node of mutation.addedNodes) {
          if (!node || node.nodeType !== 1) continue;
          const tag = node.tagName;
          if (tag === "SCRIPT") {
            const typeAttr = (node.getAttribute("type") || "").toLowerCase();
            if (typeAttr === "application/json") {
              addedJsonScripts.push(node);
            } else if (typeAttr === "application/ld+json") {
              sawHeadOrLdOrDom = true;
            }
          } else if (tag === "META" || tag === "LINK") {
            sawHeadOrLdOrDom = true;
          } else {
            sawHeadOrLdOrDom = true;
            if (typeof node.querySelectorAll === "function") {
              for (const childScript of node.querySelectorAll(
                'script[type="application/json"]'
              )) {
                addedJsonScripts.push(childScript);
              }
            }
          }
        }
      }

      if (addedJsonScripts.length > 0) {
        const fromAddedScripts = extractFromEmbeddedScripts(
          addedJsonScripts,
          initialRoute.shortcode,
          mediaId
        );
        if (fromAddedScripts && redirectWithUsername(fromAddedScripts)) return;
      }

      if (sawHeadOrLdOrDom) {
        const fromHead = extractFromHead(document, initialRoute.shortcode, origin);
        if (fromHead && redirectWithUsername(fromHead)) return;

        if (document.readyState !== "loading") {
          const fromDom = extractFromDom(document, initialRoute, origin, window);
          if (fromDom) redirectWithUsername(fromDom);
        }
      }
    }

    if (trySyncExtraction()) return;

    if (typeof MutationObserver === "function") {
      observer = new MutationObserver((mutations) => {
        if (finished) return;
        if (window.location.pathname !== initialPathname) {
          cleanup();
          return;
        }
        inspectAddedNodes(mutations);
      });
      observer.observe(document, { childList: true, subtree: true });
    }

    timeoutId = setTimeout(cleanup, OBSERVER_TIMEOUT_MS);

    function onDomReady() {
      if (trySyncExtraction()) return;
      runNetworkFallbacks();
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
    } else {
      onDomReady();
    }
  }

  main();
})();
