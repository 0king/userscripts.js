// ==UserScript==
// @name         Instagram Go to Post Button
// @namespace    https://github.com/userscripts/instagram-go-to-post
// @version      1.0.0
// @description  Places a visible "Go to post" button directly below each Instagram feed post's action bar, opening /<username>/p/<id>/ or /<username>/reel/<id>/ in a new tab.
// @match        https://www.instagram.com/*
// @match        https://instagram.com/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(function () {
  "use strict";

  const LOG_PREFIX = "[IG Go to Post]";
  const ROW_CLASS = "ig-go-to-post-row";
  const BUTTON_CLASS = "ig-go-to-post-btn";
  const LABEL_CLASS = "ig-go-to-post-label";
  const STYLE_ID = "ig-go-to-post-styles";

  const IG_BASE64_ALPHABET =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

  const MEDIA_PERMALINK_REGEX =
    /^\/(?:([A-Za-z0-9._]{1,30})\/)?(p|reel|reels)\/([A-Za-z0-9_-]+)(?:\/comments)?\/?$/;
  const STANDALONE_POST_ROUTE_REGEX =
    /^\/(?:([A-Za-z0-9._]{1,30})\/)?(p|reel|reels)\/([A-Za-z0-9_-]+)(?:\/(?:comments|liked_by))?\/?$/;
  const SINGLE_USER_PATH_REGEX = /^\/([A-Za-z0-9._]{1,30})\/?$/;
  const USERNAME_REGEX = /^[A-Za-z0-9._]{1,30}$/;
  const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{6,}$/;

  const MAX_FIBER_PARENTS = 12;
  const MAX_FIBER_PROP_NODES = 1200;
  const MAX_FIBER_PROP_DEPTH = 9;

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

  // Sub-routes under /reels/ or /p/ that look like path segments rather than post shortcodes.
  const RESERVED_SHORTCODES = new Set([
    "audio",
    "videos",
    "effects",
    "camera",
    "create",
  ]);

  const TARGET_SEGMENT_WITH_USERNAME = Object.freeze({
    p: "p",
    reel: "reel",
    reels: "reel",
  });

  /**
   * Safely parses a URL string against `baseOrigin` and verifies it belongs to Instagram web.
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
   * Trims whitespace and leading `@` before validating as a username.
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
   * Extracts a validated username from a single-segment profile URL such as `/aniika.abh/`.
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
   * Parses an Instagram post/reel permalink into its optional username, segment, and shortcode.
   *
   * @param {string} rawUrl
   * @param {string} baseOrigin
   * @returns {{ username: string | null, segment: "p" | "reel" | "reels", shortcode: string } | null}
   */
  function parseMediaPermalink(rawUrl, baseOrigin) {
    const parsed = parseInstagramUrl(rawUrl, baseOrigin);
    if (!parsed) return null;
    const match = MEDIA_PERMALINK_REGEX.exec(parsed.pathname);
    if (!match) return null;

    const rawUsername = match[1] || null;
    const segment = /** @type {"p" | "reel" | "reels"} */ (match[2]);
    const shortcode = match[3];

    if (rawUsername && !isValidUsername(rawUsername)) return null;
    if (RESERVED_SHORTCODES.has(shortcode.toLowerCase())) return null;

    return {
      username: rawUsername,
      segment,
      shortcode,
    };
  }

  /**
   * Returns true when `pathname` is already a standalone single-post or single-reel route.
   *
   * @param {string} pathname
   * @returns {boolean}
   */
  function isStandalonePostRoute(pathname) {
    if (typeof pathname !== "string") return false;
    const match = STANDALONE_POST_ROUTE_REGEX.exec(pathname);
    if (!match) return false;
    if (match[1] && !isValidUsername(match[1])) return false;
    return !RESERVED_SHORTCODES.has(match[3].toLowerCase());
  }

  /**
   * Encodes a numeric Instagram media ID (`pk` or `<pk>_<userId>`) into its Base64 shortcode.
   *
   * @param {unknown} rawId
   * @returns {string | null}
   */
  function mediaIdToShortcode(rawId) {
    if (typeof BigInt !== "function") return null;

    let numericStr = null;
    if (typeof rawId === "bigint") {
      numericStr = rawId > 0n ? rawId.toString(10) : null;
    } else if (typeof rawId === "number") {
      numericStr =
        Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : null;
    } else if (typeof rawId === "string") {
      const prefix = rawId.split("_")[0].trim();
      if (/^\d+$/.test(prefix)) numericStr = prefix;
    }

    if (!numericStr) return null;

    let value;
    try {
      value = BigInt(numericStr);
    } catch {
      return null;
    }
    if (value <= 0n) return null;

    const chars = [];
    while (value > 0n) {
      const remainder = Number(value % 64n);
      chars.push(IG_BASE64_ALPHABET[remainder]);
      value /= 64n;
    }
    chars.reverse();
    return chars.length > 0 ? chars.join("") : null;
  }

  /**
   * Builds the canonical relative URL for the "Go to post" button, preferring `/<username>/<segment>/<shortcode>/`.
   *
   * @param {{ username?: string | null, segment: "p" | "reel" | "reels", shortcode: string }} postInfo
   * @returns {string}
   */
  function buildCanonicalPostPath(postInfo) {
    const validUser = isValidUsername(postInfo.username)
      ? postInfo.username
      : null;
    if (validUser) {
      const targetSegment =
        TARGET_SEGMENT_WITH_USERNAME[postInfo.segment] || "p";
      return `/${validUser}/${targetSegment}/${postInfo.shortcode}/`;
    }
    return `/${postInfo.segment}/${postInfo.shortcode}/`;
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

  const DOCUMENT_POSITION_FOLLOWING =
    typeof Node !== "undefined" && Node.DOCUMENT_POSITION_FOLLOWING
      ? Node.DOCUMENT_POSITION_FOLLOWING
      : 4;

  /**
   * Returns true if `a` precedes `b` in DOM document order.
   *
   * @param {Node} a
   * @param {Node} b
   * @returns {boolean}
   */
  function isNodeBefore(a, b) {
    if (!a || !b || typeof a.compareDocumentPosition !== "function") return false;
    return Boolean(a.compareDocumentPosition(b) & DOCUMENT_POSITION_FOLLOWING);
  }

  /**
   * Extracts a validated username from a rendered anchor element.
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
   * Locates the action-icon `<section>` (Like, Comment, Share, Save) inside a feed `<article>`.
   * Uses structural SVG/button checks first so it remains independent of UI language.
   *
   * @param {Element} article
   * @returns {Element | null}
   */
  function findActionSection(article) {
    if (!article || typeof article.querySelectorAll !== "function") return null;
    const sections = article.querySelectorAll("section");
    if (sections.length === 0) return null;

    for (const section of sections) {
      if (
        section.querySelector(
          'svg[aria-label="Like"], svg[aria-label="Unlike"], svg[aria-label="Comment"], svg[aria-label="Share"], svg[aria-label="Save"], svg[aria-label="Remove"]'
        )
      ) {
        return section;
      }
    }

    for (const section of sections) {
      if (section.querySelector('[role="button"] svg, button svg')) {
        return section;
      }
    }

    return sections[0];
  }

  /**
   * Extracts the post author's username from `<article>` DOM header links (before `actionSection`),
   * falling back to caption author links if needed.
   *
   * @param {Element} article
   * @param {Element | null} actionSection
   * @param {string} baseOrigin
   * @returns {string | null}
   */
  function extractUsernameFromArticleDom(article, actionSection, baseOrigin) {
    const anchors = article.querySelectorAll('a[href^="/"], a[href^="http"]');
    const headerAnchors = [];
    const postActionAnchors = [];

    for (const anchor of anchors) {
      if (isInsideChrome(anchor)) continue;
      if (anchor.classList && anchor.classList.contains(BUTTON_CLASS)) continue;
      if (!actionSection || isNodeBefore(anchor, actionSection)) {
        headerAnchors.push(anchor);
      } else {
        postActionAnchors.push(anchor);
      }
    }

    for (const anchor of headerAnchors) {
      const username = extractUsernameFromAnchor(anchor, baseOrigin, {
        requireTextMatch: true,
        forbidAtPrefix: true,
      });
      if (username) return username;
    }

    for (const anchor of headerAnchors) {
      const username = extractUsernameFromAnchor(anchor, baseOrigin, {
        requireTextMatch: false,
        forbidAtPrefix: true,
      });
      if (username) return username;
    }

    // Fallback to the leading author link immediately below the action bar (before caption text).
    for (const anchor of postActionAnchors) {
      const username = extractUsernameFromAnchor(anchor, baseOrigin, {
        requireTextMatch: true,
        forbidAtPrefix: true,
      });
      if (username) return username;
    }

    return null;
  }

  /**
   * Extracts the post/reel permalink info from rendered anchors inside `<article>`.
   * Prioritizes `<time>` links, then links preceding the action bar, then other post anchors.
   *
   * @param {Element} article
   * @param {Element | null} actionSection
   * @param {string} baseOrigin
   * @returns {{ username: string | null, segment: "p" | "reel" | "reels", shortcode: string } | null}
   */
  function extractPermalinkFromArticleDom(article, actionSection, baseOrigin) {
    const timeNodes = article.querySelectorAll("time");
    for (const timeNode of timeNodes) {
      const link =
        typeof timeNode.closest === "function"
          ? timeNode.closest("a[href]")
          : null;
      if (!link || isInsideChrome(link)) continue;
      const parsed = parseMediaPermalink(
        link.getAttribute("href") || "",
        baseOrigin
      );
      if (parsed) return parsed;
    }

    const anchors = article.querySelectorAll("a[href]");
    const headerCandidates = [];
    const fallbackCandidates = [];

    for (const anchor of anchors) {
      if (isInsideChrome(anchor)) continue;
      if (anchor.classList && anchor.classList.contains(BUTTON_CLASS)) continue;
      const parsed = parseMediaPermalink(
        anchor.getAttribute("href") || "",
        baseOrigin
      );
      if (!parsed) continue;

      if (!actionSection || isNodeBefore(anchor, actionSection)) {
        headerCandidates.push(parsed);
      } else {
        fallbackCandidates.push(parsed);
      }
    }

    if (headerCandidates.length > 0) return headerCandidates[0];
    if (fallbackCandidates.length > 0) return fallbackCandidates[0];
    return null;
  }

  /**
   * Reads a Unix timestamp (seconds) from `<time datetime="...">` inside `<article>` when present.
   *
   * @param {Element} article
   * @returns {number | null}
   */
  function extractArticleTimestampSeconds(article) {
    const timeEl = article.querySelector("time[datetime]");
    if (!timeEl) return null;
    const raw = timeEl.getAttribute("datetime");
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  /**
   * Determines whether an object looks like an Instagram media model and extracts its permalink fields.
   *
   * @param {Record<string, any>} obj
   * @param {string} baseOrigin
   * @returns {{ username: string | null, segment: "p" | "reel" | "reels", shortcode: string, takenAt: number | null, isExplicitCode: boolean } | null}
   */
  function extractPostInfoFromMediaObject(obj, baseOrigin) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;

    const ownerUsername =
      normalizeUsername(obj.user && obj.user.username) ||
      normalizeUsername(obj.owner && obj.owner.username) ||
      normalizeUsername(obj.author && obj.author.username) ||
      normalizeUsername(obj.caption && obj.caption.user && obj.caption.user.username) ||
      (Array.isArray(obj.coauthor_producers) && obj.coauthor_producers[0]
        ? normalizeUsername(obj.coauthor_producers[0].username)
        : null);

    const takenAt =
      typeof obj.taken_at === "number" && Number.isFinite(obj.taken_at)
        ? obj.taken_at
        : typeof obj.taken_at_timestamp === "number" &&
            Number.isFinite(obj.taken_at_timestamp)
          ? obj.taken_at_timestamp
          : null;

    const typename = typeof obj.__typename === "string" ? obj.__typename : "";
    const productType =
      typeof obj.product_type === "string" ? obj.product_type.toLowerCase() : "";
    const isReel =
      productType === "clips" ||
      Boolean(obj.clips_metadata) ||
      /clips|reel/i.test(typename);

    const urlFields = [obj.permalink, obj.canonical_url, obj.url, obj.link];
    for (const candidateUrl of urlFields) {
      if (typeof candidateUrl !== "string") continue;
      const parsed = parseMediaPermalink(candidateUrl, baseOrigin);
      if (parsed) {
        return {
          username: parsed.username || ownerUsername,
          segment: parsed.segment,
          shortcode: parsed.shortcode,
          takenAt,
          isExplicitCode: true,
        };
      }
    }

    const looksLikeMedia =
      obj.media_type !== undefined ||
      obj.product_type !== undefined ||
      Boolean(obj.clips_metadata) ||
      Boolean(obj.image_versions2) ||
      Boolean(obj.carousel_media) ||
      Boolean(obj.user) ||
      Boolean(obj.owner) ||
      typeof obj.taken_at === "number" ||
      typeof obj.taken_at_timestamp === "number";

    const rawCode =
      typeof obj.code === "string"
        ? obj.code.trim()
        : typeof obj.shortcode === "string"
          ? obj.shortcode.trim()
          : "";

    if (
      rawCode &&
      SHORTCODE_REGEX.test(rawCode) &&
      !RESERVED_SHORTCODES.has(rawCode.toLowerCase()) &&
      looksLikeMedia
    ) {
      return {
        username: ownerUsername,
        segment: isReel ? "reel" : "p",
        shortcode: rawCode,
        takenAt,
        isExplicitCode: true,
      };
    }

    if (
      obj.media_type !== undefined ||
      obj.product_type !== undefined ||
      Boolean(obj.clips_metadata) ||
      Boolean(obj.image_versions2) ||
      Boolean(obj.carousel_media)
    ) {
      const derivedShortcode = mediaIdToShortcode(obj.pk ?? obj.id);
      if (derivedShortcode) {
        return {
          username: ownerUsername,
          segment: isReel ? "reel" : "p",
          shortcode: derivedShortcode,
          takenAt,
          isExplicitCode: false,
        };
      }
    }

    return null;
  }

  /**
   * Returns true if a React prop object represents a DOM node or internal React fiber pointer
   * that should not be traversed by the plain-object prop walker.
   *
   * @param {unknown} val
   * @returns {boolean}
   */
  function isNonTraversablePropValue(val) {
    if (!val || typeof val !== "object") return true;
    if (typeof val.nodeType === "number") return true;
    if (typeof Element === "function" && val instanceof Element) return true;
    if (typeof window !== "undefined" && val === window) return true;
    if (typeof document !== "undefined" && val === document) return true;
    return false;
  }

  /**
   * Searches a React props/state object tree up to bounded depth and node limits for media data.
   * Prefers explicit `code`/`permalink` fields over `pk`-derived shortcodes, and when multiple
   * media items appear in a container array, only accepts an item matching `hints`.
   *
   * @param {unknown} root
   * @param {string} baseOrigin
   * @param {{ username: string | null, timestampSec: number | null }} hints
   * @returns {{ username: string | null, segment: "p" | "reel" | "reels", shortcode: string } | null}
   */
  function searchPropsForPostInfo(root, baseOrigin, hints) {
    if (isNonTraversablePropValue(root)) return null;

    const stack = [{ value: root, depth: 0, insideMultiItemList: false }];
    const seen = new Set();
    let visited = 0;
    let pkFallback = null;

    while (stack.length > 0 && visited < MAX_FIBER_PROP_NODES) {
      const { value, depth, insideMultiItemList } = stack.pop();
      if (isNonTraversablePropValue(value) || seen.has(value)) continue;
      seen.add(value);
      visited += 1;

      if (!Array.isArray(value)) {
        const info = extractPostInfoFromMediaObject(value, baseOrigin);
        if (info) {
          let accepted = !insideMultiItemList;
          if (!accepted) {
            const matchesUsername =
              Boolean(hints.username) &&
              Boolean(info.username) &&
              info.username.toLowerCase() === hints.username.toLowerCase();
            const matchesTimestamp =
              hints.timestampSec !== null &&
              info.takenAt !== null &&
              Math.abs(info.takenAt - hints.timestampSec) <= 120;
            accepted =
              matchesUsername &&
              (hints.timestampSec === null || matchesTimestamp);
          }

          if (accepted) {
            const candidate = {
              username: info.username,
              segment: info.segment,
              shortcode: info.shortcode,
            };
            if (info.isExplicitCode) return candidate;
            if (!pkFallback) pkFallback = candidate;
          }
        }
      }

      if (depth >= MAX_FIBER_PROP_DEPTH) continue;

      if (Array.isArray(value)) {
        const nextMulti = insideMultiItemList || value.length > 1;
        for (let i = value.length - 1; i >= 0; i -= 1) {
          const item = value[i];
          if (!isNonTraversablePropValue(item) && !seen.has(item)) {
            stack.push({
              value: item,
              depth: depth + 1,
              insideMultiItemList: nextMulti,
            });
          }
        }
        continue;
      }

      const keys = Object.keys(value);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i];
        if (
          key === "_owner" ||
          key === "_store" ||
          key === "ref" ||
          key === "stateNode" ||
          key === "return" ||
          key === "sibling" ||
          key === "alternate"
        ) {
          continue;
        }
        let child;
        try {
          child = value[key];
        } catch {
          continue;
        }
        if (!isNonTraversablePropValue(child) && !seen.has(child)) {
          stack.push({
            value: child,
            depth: depth + 1,
            insideMultiItemList,
          });
        }
      }
    }

    return pkFallback;
  }

  /**
   * Collects React fiber or props objects attached to a DOM element.
   *
   * @param {Element | null | undefined} el
   * @returns {{ fibers: object[], propsObjects: object[] }}
   */
  function getReactHandlesForElement(el) {
    const fibers = [];
    const propsObjects = [];
    if (!el || typeof el !== "object") return { fibers, propsObjects };

    let keys;
    try {
      keys = Object.keys(el);
    } catch {
      return { fibers, propsObjects };
    }

    for (const key of keys) {
      if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
        const fiber = el[key];
        if (fiber && typeof fiber === "object") fibers.push(fiber);
      } else if (key.startsWith("__reactProps$")) {
        const props = el[key];
        if (props && typeof props === "object") propsObjects.push(props);
      }
    }

    return { fibers, propsObjects };
  }

  /**
   * Fallback extractor that reads post shortcode/type/username from React fiber state
   * attached to `<article>` or its immediate child wrappers when DOM permalink anchors are absent.
   *
   * @param {Element} article
   * @param {Element | null} actionSection
   * @param {string} baseOrigin
   * @param {{ username: string | null, timestampSec: number | null }} hints
   * @returns {{ username: string | null, segment: "p" | "reel" | "reels", shortcode: string } | null}
   */
  function extractFromReactFiber(article, actionSection, baseOrigin, hints) {
    const seedElements = [article];
    if (article.firstElementChild) seedElements.push(article.firstElementChild);
    if (actionSection) seedElements.push(actionSection);
    const timeEl = article.querySelector("time");
    if (timeEl) seedElements.push(timeEl);

    const visitedFibers = new Set();

    for (const el of seedElements) {
      const { fibers, propsObjects } = getReactHandlesForElement(el);

      for (const propsObj of propsObjects) {
        const found = searchPropsForPostInfo(propsObj, baseOrigin, hints);
        if (found) return found;
      }

      for (const startFiber of fibers) {
        let current = startFiber;
        let steps = 0;
        while (current && steps < MAX_FIBER_PARENTS) {
          if (visitedFibers.has(current)) break;
          visitedFibers.add(current);

          if (current.memoizedProps) {
            const fromProps = searchPropsForPostInfo(
              current.memoizedProps,
              baseOrigin,
              hints
            );
            if (fromProps) return fromProps;
          }

          if (current.memoizedState) {
            const fromState = searchPropsForPostInfo(
              current.memoizedState,
              baseOrigin,
              hints
            );
            if (fromState) return fromState;
          }

          current = current.return;
          steps += 1;
        }
      }
    }

    return null;
  }

  /**
   * Resolves the target post URL path for an `<article>` using DOM anchors first,
   * then React fiber fallback when DOM permalink links are missing or incomplete.
   *
   * @param {Element} article
   * @param {Element | null} actionSection
   * @param {string} baseOrigin
   * @returns {string | null}
   */
  function resolveArticlePostUrl(article, actionSection, baseOrigin) {
    const domUsername = extractUsernameFromArticleDom(
      article,
      actionSection,
      baseOrigin
    );
    const domPermalink = extractPermalinkFromArticleDom(
      article,
      actionSection,
      baseOrigin
    );

    if (domPermalink) {
      let resolvedUsername = domPermalink.username || domUsername;
      if (!resolvedUsername) {
        const timestampSec = extractArticleTimestampSeconds(article);
        const fiberInfo = extractFromReactFiber(article, actionSection, baseOrigin, {
          username: null,
          timestampSec,
        });
        if (fiberInfo && fiberInfo.shortcode === domPermalink.shortcode) {
          resolvedUsername = fiberInfo.username;
        }
      }
      return buildCanonicalPostPath({
        username: resolvedUsername,
        segment: domPermalink.segment,
        shortcode: domPermalink.shortcode,
      });
    }

    const timestampSec = extractArticleTimestampSeconds(article);
    const fiberInfo = extractFromReactFiber(article, actionSection, baseOrigin, {
      username: domUsername,
      timestampSec,
    });
    if (!fiberInfo) return null;

    return buildCanonicalPostPath({
      username: domUsername || fiberInfo.username,
      segment: fiberInfo.segment,
      shortcode: fiberInfo.shortcode,
    });
  }

  /**
   * Parses an `rgb(...)` or `rgba(...)` CSS color string into RGB channel numbers.
   *
   * @param {string} colorStr
   * @returns {{ r: number, g: number, b: number } | null}
   */
  function parseRgbColor(colorStr) {
    if (typeof colorStr !== "string") return null;
    const match =
      /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/i.exec(
        colorStr.trim()
      );
    if (!match) return null;
    return {
      r: Number(match[1]),
      g: Number(match[2]),
      b: Number(match[3]),
    };
  }

  /**
   * Parses a comma- or space-separated RGB triplet CSS custom property value (e.g. `"245, 245, 245"`).
   *
   * @param {string} raw
   * @returns {{ r: number, g: number, b: number } | null}
   */
  function parseRgbTriplet(raw) {
    if (typeof raw !== "string") return null;
    const match = /^\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*$/.exec(
      raw
    );
    if (!match) return null;
    return {
      r: Number(match[1]),
      g: Number(match[2]),
      b: Number(match[3]),
    };
  }

  /**
   * Detects Instagram's active foreground color and theme polarity (dark vs light)
   * using `--ig-primary-text`, body computed styles, or system preference.
   * Avoids sampling action-bar SVGs so a liked red heart never tints the button.
   *
   * @param {Element} article
   * @param {Element | null} _actionSection
   * @param {Document} doc
   * @param {Window} win
   * @returns {{ color: string, isDark: boolean }}
   */
  function detectThemeStyle(article, _actionSection, doc, win) {
    const getComputed =
      win && typeof win.getComputedStyle === "function"
        ? win.getComputedStyle.bind(win)
        : null;

    if (getComputed) {
      const rootEl = doc.documentElement;
      if (rootEl) {
        const rootStyle = getComputed(rootEl);
        if (typeof rootStyle.getPropertyValue === "function") {
          const triplet = parseRgbTriplet(
            rootStyle.getPropertyValue("--ig-primary-text")
          );
          if (triplet) {
            const luminance =
              0.2126 * triplet.r + 0.7152 * triplet.g + 0.0722 * triplet.b;
            return {
              color: `rgb(${triplet.r}, ${triplet.g}, ${triplet.b})`,
              isDark: luminance > 128,
            };
          }
        }
      }

      const sampleTargets = [
        doc.body,
        article && article.querySelector("span._ap3a, time"),
      ];
      for (const target of sampleTargets) {
        if (!target) continue;
        const computedColor = getComputed(target).color;
        const rgb = parseRgbColor(computedColor);
        if (rgb) {
          const luminance = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
          return {
            color: computedColor,
            isDark: luminance > 128,
          };
        }
      }

      if (doc.body) {
        const bgRgb = parseRgbColor(getComputed(doc.body).backgroundColor);
        if (bgRgb) {
          const bgLuminance =
            0.2126 * bgRgb.r + 0.7152 * bgRgb.g + 0.0722 * bgRgb.b;
          const isDark = bgLuminance < 128;
          return {
            color: isDark ? "rgb(245, 245, 245)" : "rgb(0, 0, 0)",
            isDark,
          };
        }
      }
    }

    const prefersDark =
      win &&
      typeof win.matchMedia === "function" &&
      win.matchMedia("(prefers-color-scheme: dark)").matches;
    return {
      color: prefersDark ? "rgb(245, 245, 245)" : "rgb(0, 0, 0)",
      isDark: Boolean(prefersDark),
    };
  }

  /**
   * Injects stylesheet rules for the Go to Post row and button once per document.
   *
   * @param {Document} doc
   */
  function ensureStyles(doc) {
    if (!doc || !doc.head) return;
    if (doc.getElementById(STYLE_ID)) return;

    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .${ROW_CLASS} {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        margin: 2px 0 6px 0;
        padding: 0;
      }

      .${BUTTON_CLASS} {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 8px;
        font-family: inherit;
        font-size: 13px;
        font-weight: 600;
        line-height: 18px;
        text-decoration: none;
        cursor: pointer;
        user-select: none;
        color: var(--ig-gtp-fg, rgb(var(--ig-primary-text)));
        background-color: var(--ig-gtp-bg, rgba(128, 128, 128, 0.12));
        transition: background-color 0.15s ease, opacity 0.15s ease;
      }

      .${BUTTON_CLASS}:hover {
        background-color: var(--ig-gtp-bg-hover, rgba(128, 128, 128, 0.2));
        text-decoration: none;
      }

      .${BUTTON_CLASS}:active {
        opacity: 0.7;
      }

      .${BUTTON_CLASS}:focus-visible {
        outline: 2px solid currentColor;
        outline-offset: 2px;
      }

      .${BUTTON_CLASS} svg {
        width: 15px;
        height: 15px;
        flex-shrink: 0;
        display: block;
      }
    `;
    doc.head.appendChild(style);
  }

  /**
   * Applies active Instagram dark/light CSS custom properties to a row element when changed.
   *
   * @param {HTMLElement} row
   * @param {{ color: string, isDark: boolean }} theme
   */
  function applyThemeToRow(row, theme) {
    const darkFlag = theme.isDark ? "1" : "0";
    if (
      row.dataset.igGtpFg === theme.color &&
      row.dataset.igGtpDark === darkFlag
    ) {
      return;
    }
    row.dataset.igGtpFg = theme.color;
    row.dataset.igGtpDark = darkFlag;
    row.style.setProperty("--ig-gtp-fg", theme.color);
    row.style.setProperty(
      "--ig-gtp-bg",
      theme.isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.05)"
    );
    row.style.setProperty(
      "--ig-gtp-bg-hover",
      theme.isDark ? "rgba(255, 255, 255, 0.16)" : "rgba(0, 0, 0, 0.1)"
    );
  }

  /**
   * Creates the dedicated left-aligned row containing the Icon + "Go to post" anchor.
   *
   * @param {Document} doc
   * @param {string} href
   * @param {{ color: string, isDark: boolean }} theme
   * @returns {HTMLDivElement}
   */
  function createGoToPostRow(doc, href, theme) {
    const row = doc.createElement("div");
    row.className = ROW_CLASS;
    applyThemeToRow(row, theme);

    const anchor = doc.createElement("a");
    anchor.className = BUTTON_CLASS;
    anchor.href = href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.setAttribute("role", "link");
    anchor.tabIndex = 0;
    anchor.title = `Go to post (${href})`;
    anchor.setAttribute("aria-label", "Go to post");

    // Stop ancestor <article data-interactable="|click|"> handlers without blocking native new-tab navigation.
    anchor.addEventListener("click", (event) => {
      event.stopPropagation();
    });

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const boxPath = doc.createElementNS(svgNS, "path");
    boxPath.setAttribute(
      "d",
      "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"
    );
    const arrowLine = doc.createElementNS(svgNS, "polyline");
    arrowLine.setAttribute("points", "15 3 21 3 21 9");
    const diagonalLine = doc.createElementNS(svgNS, "line");
    diagonalLine.setAttribute("x1", "10");
    diagonalLine.setAttribute("y1", "14");
    diagonalLine.setAttribute("x2", "21");
    diagonalLine.setAttribute("y2", "3");

    svg.appendChild(boxPath);
    svg.appendChild(arrowLine);
    svg.appendChild(diagonalLine);

    const label = doc.createElement("span");
    label.className = LABEL_CLASS;
    label.textContent = "Go to post";

    anchor.appendChild(svg);
    anchor.appendChild(label);
    row.appendChild(anchor);
    return row;
  }

  /**
   * Injects or updates the "Go to post" button directly below `article`'s action `<section>`.
   *
   * @param {Element} article
   * @param {Document} doc
   * @param {Window} win
   * @returns {boolean}
   */
  function processArticle(article, doc, win) {
    if (!article || article.tagName !== "ARTICLE") return false;
    if (isStandalonePostRoute(win.location.pathname)) return false;
    if (
      typeof article.closest === "function" &&
      article.closest('[role="dialog"]')
    ) {
      return false;
    }

    const actionSection = findActionSection(article);
    if (!actionSection || !actionSection.parentElement) return false;

    const postHref = resolveArticlePostUrl(
      article,
      actionSection,
      win.location.origin
    );
    if (!postHref) return false;

    ensureStyles(doc);
    const theme = detectThemeStyle(article, actionSection, doc, win);

    const nextSibling = actionSection.nextElementSibling;
    if (
      nextSibling &&
      nextSibling.classList &&
      nextSibling.classList.contains(ROW_CLASS)
    ) {
      const existingAnchor = nextSibling.querySelector(`a.${BUTTON_CLASS}`);
      if (existingAnchor) {
        if (existingAnchor.getAttribute("href") !== postHref) {
          existingAnchor.setAttribute("href", postHref);
          existingAnchor.setAttribute("title", `Go to post (${postHref})`);
        }
        applyThemeToRow(nextSibling, theme);
        return true;
      }
    }

    // Clean up any displaced row inside this article (e.g. after React reconciliation).
    const staleRows = article.querySelectorAll(`.${ROW_CLASS}`);
    for (const stale of staleRows) {
      stale.remove();
    }

    const row = createGoToPostRow(doc, postHref, theme);
    actionSection.insertAdjacentElement("afterend", row);
    return true;
  }

  /**
   * Initializes DOM observation and SPA route hooks for Instagram feeds.
   */
  function main() {
    const doc = document;
    const win = window;
    const pendingArticles = new Set();
    let scanScheduled = false;
    let fullRescanQueued = false;

    function flushScan() {
      scanScheduled = false;
      const runFull = fullRescanQueued;
      fullRescanQueued = false;

      if (isStandalonePostRoute(win.location.pathname)) {
        pendingArticles.clear();
        return;
      }

      if (runFull) {
        pendingArticles.clear();
        for (const article of doc.querySelectorAll("article")) {
          processArticle(article, doc, win);
        }
        return;
      }

      const batch = Array.from(pendingArticles);
      pendingArticles.clear();
      for (const article of batch) {
        if (article.isConnected) {
          processArticle(article, doc, win);
        }
      }
    }

    function scheduleFlush() {
      if (scanScheduled) return;
      scanScheduled = true;
      if (typeof win.requestAnimationFrame === "function") {
        win.requestAnimationFrame(flushScan);
      } else {
        setTimeout(flushScan, 16);
      }
    }

    function scheduleFullRescan() {
      fullRescanQueued = true;
      scheduleFlush();
    }

    function refreshAllRowThemes() {
      if (isStandalonePostRoute(win.location.pathname)) return;
      for (const row of doc.querySelectorAll(`.${ROW_CLASS}`)) {
        const article = row.closest("article");
        if (!article) continue;
        const actionSection = findActionSection(article);
        applyThemeToRow(row, detectThemeStyle(article, actionSection, doc, win));
      }
    }

    function wrapHistoryMethod(methodName) {
      try {
        const original = win.history && win.history[methodName];
        if (typeof original !== "function") return;
        win.history[methodName] = function (...args) {
          const result = original.apply(this, args);
          scheduleFullRescan();
          return result;
        };
      } catch (err) {
        console.debug(`${LOG_PREFIX} Unable to hook history.${methodName}:`, err);
      }
    }

    function isOwnUiNode(node) {
      return (
        node &&
        node.nodeType === 1 &&
        ((node.classList && node.classList.contains(ROW_CLASS)) ||
          node.id === STYLE_ID)
      );
    }

    if (typeof MutationObserver === "function") {
      const observer = new MutationObserver((mutations) => {
        if (isStandalonePostRoute(win.location.pathname)) return;

        let addedRelevantNodes = false;
        for (const mutation of mutations) {
          if (mutation.type === "attributes") {
            refreshAllRowThemes();
            continue;
          }

          if (
            mutation.target &&
            mutation.target.nodeType === 1 &&
            typeof mutation.target.closest === "function" &&
            mutation.target.closest(`.${ROW_CLASS}`)
          ) {
            continue;
          }

          const mutatedNodes = [
            ...mutation.addedNodes,
            ...mutation.removedNodes,
          ];
          if (mutatedNodes.length > 0 && mutatedNodes.every(isOwnUiNode)) {
            continue;
          }

          if (mutation.target && mutation.target.nodeType === 1) {
            const parentArticle =
              mutation.target.tagName === "ARTICLE"
                ? mutation.target
                : typeof mutation.target.closest === "function"
                  ? mutation.target.closest("article")
                  : null;
            if (parentArticle) {
              pendingArticles.add(parentArticle);
              addedRelevantNodes = true;
            }
          }

          for (const node of mutation.addedNodes) {
            if (!node || node.nodeType !== 1 || isOwnUiNode(node)) continue;
            if (node.tagName === "ARTICLE") {
              pendingArticles.add(node);
              addedRelevantNodes = true;
            } else if (typeof node.querySelectorAll === "function") {
              const nestedArticles = node.querySelectorAll("article");
              for (const article of nestedArticles) {
                pendingArticles.add(article);
                addedRelevantNodes = true;
              }
            }
          }
        }

        if (addedRelevantNodes) {
          scheduleFlush();
        }
      });

      const rootTarget = doc.body || doc.documentElement;
      if (rootTarget) {
        observer.observe(rootTarget, { childList: true, subtree: true });
      }

      if (doc.documentElement) {
        const themeObserver = new MutationObserver(() => {
          refreshAllRowThemes();
        });
        themeObserver.observe(doc.documentElement, {
          attributes: true,
          attributeFilter: ["class", "style"],
        });
      }
    }

    wrapHistoryMethod("pushState");
    wrapHistoryMethod("replaceState");
    win.addEventListener("popstate", scheduleFullRescan);

    if (doc.readyState === "loading") {
      doc.addEventListener("DOMContentLoaded", scheduleFullRescan, { once: true });
    } else {
      scheduleFullRescan();
    }
  }

  main();
})();
