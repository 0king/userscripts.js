// ==UserScript==
// @name         AI Webpage Summarize (CAp)
// @namespace    vm-ai-summarizer
// @version      1.0
// @description  Summarize webpage using AI (gemini, chatgpt, etc)
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @require      https://unpkg.com/@mozilla/readability/Readability.js
// @require      https://unpkg.com/dompurify@3.0.8/dist/purify.min.js
// ==/UserScript==

/*
Violentmonkey/tampermonkey userscript implementing:
Default provider: Gemini
Default model: gemini-3.0-flash
Readability article extraction

Two UI buttons
Summarize (default prompt)
Prompts (3+ custom prompts)

Streaming response
Lightweight overlay with close and copy

Keyboard shortcuts
Model configurable from menu
Dependencies loaded from CDN.

Keyboard shortcuts (editable in code):
Ctrl+Alt+S → summarize immediately
Ctrl+Alt+P → show menu
Ctrl+Alt+X → close summary overlay
*/

/*
Model names:
gemini-3.8-flash-lite 🚫 does not exist
gemini-3.5-flash-lite
gemini-flash-lite-latest (v1beta)
gemini-3.8-flash
gemini-4-hydrogen
* **`gemini-3.1-pro-preview`**: The current flagship for complex problem-solving and coding.
* **`gemini-3-flash-preview`**: A high-speed version of the Gemini 3 architecture.
* **`gemini-3.1-flash-lite`**: Optimized for massive scale and extremely low cost.
* **`gemini-3-deep-think`**: A specialized reasoning model for scientific and mathematical research.

Gemini 2.5 Series (Stable)
* **`gemini-2.5-pro`**: High intelligence, best for multi-step reasoning and 1M+ context.
* **`gemini-2.5-flash`**: (Your current selection) Balanced speed and intelligence.
* **`gemini-2.5-flash-lite`**: The most efficient 2.5-tier model for high-frequency tasks.
*/

/*
Prompts:
1. 100 word summary: Summarize the content in 100 words specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler.

2. 6 line summary: Summarize the content in less than 6 lines specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler.

3. 20% summary: Summarize the content specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler. Don't exceed one-fifth of the original length.

4. Summarize the following text into three concise bullet points

*/

(function () {
  "use strict";

  /* ---------------- SETTINGS ---------------- */

  // Use Gemini 3 Flash for fast, efficient summarization
  // gemini-3-flash-preview
  const DEFAULT_MODEL = "gemini-3.5-flash-lite";
  // for preview models (gemini-3-flash-preview) use - `https://generativelanguage.googleapis.com/v1beta`
  // for stable models - https://generativelanguage.googleapis.com/v1/
  const API_BASE = "https://generativelanguage.googleapis.com/v1";
  const DEBUG = false;
  let isGenerating = false; // flag to prevent multiple simultaneous generations

  function debugLog(...args) {
    if (DEBUG) console.debug("[AI Summary]", ...args);
  }

  function debugWarn(...args) {
    if (DEBUG) console.warn("[AI Summary]", ...args);
  }

  function debugError(...args) {
    if (DEBUG) console.error("[AI Summary]", ...args);
  }

  function formatErrorForOverlay(err, fallbackContext = {}) {
    const name = err?.name || "Error";
    const message = err?.message || String(err);
    const req = err?.requestInfo || fallbackContext;
    const lines = [`\n⛔[ERROR]: ${name}: ${message}`];

    if (req?.model) lines.push(`Model: ${req.model}`);
    if (req?.url) lines.push(`URL: ${req.url}`);
    if (err?.httpStatus) lines.push(`HTTP Status: ${err.httpStatus}`);
    if (err?.responseBody) lines.push(`Response Body:\n${err.responseBody}`);
    if (err?.cause !== undefined) {
      const causeText =
        err.cause instanceof Error
          ? `${err.cause.name}: ${err.cause.message}`
          : String(err.cause);
      lines.push(`Cause: ${causeText}`);
    }
    if (err?.stack) lines.push(`Stack:\n${err.stack}`);

    return lines.join("\n");
  }

  debugLog("Userscript loaded", {
    url: typeof location !== "undefined" ? location.href : "",
    defaultModel: DEFAULT_MODEL,
  });

  const CUSTOM_PROMPTS = [
    {
      name: "100 Word Summary",
      prompt: "Summarize the content in 100 words."
    },
    {
      name: "3 line Summary",
      prompt: "Summarize the content in less than 3 lines specifically for someone working as SDE."
    },
    {
      name: "6 Line Summary",
      prompt: "Summarize the content in less than 6 lines specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler."
    },
    {
      name: "20% Summary",
      prompt: "Summarize the content specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling and filler. Don't exceed one-fifth of the original length."
    },
    {
      name: "Technical Summary",
      prompt: "Produce a technical summary highlighting mechanisms, architecture, and important details."
    },
    {
      name: "ELI5",
      prompt: "Explain the content in extremely simple language as if teaching a beginner."
    },
    {
      name: "Critical Analysis",
      prompt: "Identify claims, assumptions, weaknesses, and important arguments."
    }
  ];

  const DEFAULT_PROMPT = CUSTOM_PROMPTS[1].prompt // 3 line summary as default

  /* ---------------- SHORTCUTS ---------------- */

  document.addEventListener("keydown", e => {

    // toggle main menu (with 2 buttons) with Ctrl+Alt+P
    if (e.altKey && e.ctrlKey && e.key === "p") {
      debugLog("Shortcut Ctrl+Alt+P pressed", { menuOpen: Boolean(menuView) });
      if (menuView) removeMenuView()
      else createMenuView()
    }

    if (e.altKey && e.ctrlKey && e.key === "l") {
      debugLog("Shortcut Ctrl+Alt+L pressed");
      initializeSummarizationTask(DEFAULT_PROMPT)
    }

    if (e.altKey && e.ctrlKey && e.key === "x") {
      debugLog("Shortcut Ctrl+Alt+X pressed");
      cleanupUI();
    }

  })

  /* INIT */
  function initializeSummarizationTask(prompt = DEFAULT_PROMPT) {
    if (isGenerating) {
      debugWarn("Summarization skipped: generation already in progress");
      return;
    }
    debugLog("Initializing summarization task", { promptLength: prompt.length });
    isGenerating = true;
    createOverlay();
    //outputBox.textContent = "Generating...\n";
    fetchAndStreamAIOutput(prompt);
  }

  /* ------------ UI ------------------ */
  /* ---------------- OVERLAY with AI summary ---------------- */

  let menuView = null
  let overlay = null
  let outputBox = null
  let progressView = null

  function createOverlay() {
    if (overlay) {
      debugLog("Overlay already exists; reusing");
      return;
    }
    debugLog("Creating overlay");
    overlay = document.createElement("div")
    overlay.style.cssText = `
position:fixed;
top:10%;
right:20px;
width:420px;
max-height:75%;
overflow:hidden;
background:black;
color:lightgrey;
border:1px solid #c0c0c0;
box-shadow:0 6px 20px rgba(255,255,255,.3);
z-index:999999;
font-family:system-ui;
display:flex;
flex-direction:column;
`
    const header = document.createElement("div")
    header.style.cssText = "display:flex;gap:8px;padding:6px;border-bottom:1px solid #ddd"

    outputBox = document.createElement("div")
    outputBox.style.cssText = "padding:10px;overflow:auto;font-size:14px;white-space:pre-wrap"

    const closeBtn = document.createElement("button")
    closeBtn.textContent = "close"
    closeBtn.onclick = () => {
      debugLog("Overlay close button clicked");
      overlay.remove();
      overlay = null;
    }

    const copyBtn = document.createElement("button")
    copyBtn.textContent = "copy"
    copyBtn.onclick = () => {
      const text = outputBox?.innerText || "";
      debugLog("Copy button clicked", { length: text.length });
      navigator.clipboard?.writeText(text)?.catch((err) => {
        debugError("Failed to copy output to clipboard:", err);
      });
    }

    const hHeader = document.createElement("div")
    hHeader.textContent = "AI Summary"
    hHeader.style.cssText = "font-weight:bold;color:#007acc;font-size:10px;flex-grow:1"

    if(!progressView){
      progressView = document.createElement("div")
      progressView.style.cssText = "color:#007acc;font-size:10px;"
      progressView.textContent = "Loading..."
    }

    header.appendChild(hHeader)
    header.appendChild(progressView)
    header.appendChild(copyBtn)
    header.appendChild(closeBtn)

    overlay.appendChild(header)
    overlay.appendChild(outputBox)

    document.body.appendChild(overlay)
  }

  function appendOutput(text) {
    if (!outputBox) {
      debugWarn("appendOutput called without outputBox");
      return;
    }
    outputBox.textContent += text
  }

  /* ---------------- BUTTON UI ---------------- */

  // Add GUI to webpage for Summarize and Prompts
  function createMenuView() {
    debugLog("Creating menu view");
    menuView = document.createElement("div")
    menuView.style.cssText = `
position:fixed;
bottom:20px;
right:20px;
z-index:999999;
display:flex;
gap:6px;
padding:4px;
background:rgba(0,0,0,0.6);
`
    const sBtn = document.createElement("button")
    sBtn.style.cssText = "padding:6px 12px;font-size:14px;color:white;background:#007acc;border:none;border-radius:4px;cursor:pointer;"
    sBtn.textContent = "Summarize"
    sBtn.onclick = () => {
      debugLog("Summarize button clicked");
      initializeSummarizationTask(DEFAULT_PROMPT);
    }
    //sBtn.onfocus = () => { sBtn.style.color = "green" }
    //sBtn.focus() // focus for keyboard shortcut hints

    const menuBtn = document.createElement("button")
    menuBtn.style.cssText = "padding:6px 12px;font-size:14px;color:white;background:#007acc;border:none;border-radius:4px;cursor:pointer;"
    menuBtn.textContent = "Prompts"
    menuBtn.onclick = showPromptMenu
    //menuBtn.onfocus = () => { menuBtn.style.color = "green" }

    menuView.appendChild(sBtn)
    menuView.appendChild(menuBtn)
    document.body.appendChild(menuView)
  }

  function removeMenuView() {
    if (menuView) {
      debugLog("Removing menu view");
      menuView.remove()
      menuView = null
    }
  }

  /* ---------------- MENU to show prompts ---------------- */

  function showPromptMenu() {
    debugLog("Showing prompts menu", { count: CUSTOM_PROMPTS.length });
    const menu = document.createElement("div")
    menu.style.cssText = `
position:fixed;
bottom:60px;
right:20px;
background:gray;
color:white;
border:1px solid #ccc;
z-index:999999;
display:flex;
flex-direction:column;
`
    CUSTOM_PROMPTS.forEach(p => {
      const b = document.createElement("button")
      b.textContent = p.name
      b.onclick = () => {
        debugLog("Prompt selected:", p.name);
        menu.remove()
        initializeSummarizationTask(p.prompt)
      }
      menu.appendChild(b)
    })
    document.body.appendChild(menu)
  }

  function cleanupUI(){
    debugLog("Cleaning up UI");
    if(overlay) {
      overlay.remove()
      overlay = null;
    }
    if(menuView){
      menuView.remove()
      menuView = null;
    }
    if(progressView){
      progressView.remove()
      progressView = null;
    }
  }


  /* ---------------- STREAM OUTPUT ---------------- */

  async function fetchAndStreamAIOutput2(prompt) {
    const key = getKey();
    if (!key) {
      alert("API key missing");
      return;
    }

    const model = getModel();
    const article = extractArticle();

    // Reset UI
    setOutput("Generating...\n");

    const payload = {
      contents: [
        {
          parts: [
            {
              text: prompt + ":\n" + article
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1, // Lower temperature for more factual, stable summaries
      }
    };

    try {
      const response = await fetch(
        `${API_BASE}/models/${model}:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": key
          },
          body: JSON.stringify(payload)
        }
      );

      if (!response.ok) {
        //const error = await response.json();
        //throw new Error(`Gemini API Error: ${error.error.message}`);
        let msg = `HTTP ${response.status}`;
        try { const e = await response.json(); msg = e?.error?.message ?? msg; } catch { }
        throw new Error(`AI API Error: ${msg}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode(); // flush remaining bytes
          break;
        }

        // Append new data to buffer
        buffer += decoder.decode(value, { stream: true });

        // Gemini SSE (Server-Sent Events) returns lines starting with "data: "
        let lines = buffer.split("\n");
        // Keep the last partial line in the buffer
        buffer = lines.pop();

        for (const line of lines) {
          const cleanedLine = line.replace(/^data: /, "").trim();
          if (!cleanedLine || cleanedLine === "[DONE]") continue;

          try {
            const json = JSON.parse(cleanedLine);
            // Safely access the deeply nested text bit
            const content = json.candidates?.[0]?.content?.parts?.[0]?.text;
            if (content) {
              appendOutput(content);
            }
          } catch (e) {
            // If JSON is incomplete, it stays in buffer for next iteration
            // buffer += cleanedLine; // wrong
            console.warn("Skipping unparseable SSE chunk:", cleanedLine);
          }
        }
      }
    } catch (err) {
      appendOutput(`\n⛔[ERROR]: ${err.message}`);
    }
  }

  /* refactored fetchAndStreamAIOutput2 code - separate UI from network logic */

  function buildApiError(response, rawBody, requestInfo) {
    const httpStatus = `${response.status} ${response.statusText || ""}`.trim();
    let msg = `HTTP ${httpStatus}`;
    let formattedBody = rawBody || "(empty)";

    if (rawBody) {
      try {
        const parsed = JSON.parse(rawBody);
        msg = parsed?.error?.message || msg;
        formattedBody = JSON.stringify(parsed, null, 2);
      } catch {
        msg = rawBody.slice(0, 200);
      }
    }

    const err = new Error(`AI API Error: ${msg}`);
    err.requestInfo = requestInfo;
    err.httpStatus = httpStatus;
    err.responseBody = formattedBody;
    return err;
  }

  async function streamAIResponse(prompt, article, { model, apiKey, signal }) {
    const url = `${API_BASE}/models/${model}:streamGenerateContent?alt=sse`;
    const requestInfo = { url, model };
    const payload = {
      contents: [{ parts: [{ text: `${prompt}:\n${article}` }] }],
      generationConfig: { temperature: 0.1 },
    };

    debugLog("Sending streaming request", {
      url,
      model,
      promptLength: prompt.length,
      articleLength: article.length,
      apiKeyLength: apiKey.length,
    });

    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (err) {
      if (err && typeof err === "object") err.requestInfo = requestInfo;
      debugError("Fetch threw before receiving a response", requestInfo, err);
      throw err;
    }

    debugLog("Response received", {
      url,
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      contentType: response.headers?.get?.("content-type"),
    });

    if (!response.ok) {
      let rawBody = "";
      try {
        rawBody = await response.text();
      } catch (readErr) {
        rawBody = `[Failed to read response body: ${readErr?.message || readErr}]`;
      }
      debugError("AI API returned error response", {
        url,
        model,
        status: response.status,
        statusText: response.statusText,
        rawBody,
      });
      throw buildApiError(response, rawBody, requestInfo);
    }

    if (!response.body) {
      const err = new Error("Response body stream is empty");
      err.requestInfo = requestInfo;
      err.httpStatus = `${response.status} ${response.statusText || ""}`.trim();
      throw err;
    }

    return parseSSEStream(response.body, requestInfo);
  }

  async function* parseSSEStream(body, requestInfo = {}) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let rawChunkCount = 0;
    let eventCount = 0;
    let yieldedCount = 0;
    let totalChars = 0;
    let lastFinishReason = null;

    debugLog("Starting SSE stream parsing", requestInfo);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (!done) rawChunkCount++;
        buffer += done
          ? decoder.decode()
          : decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = done ? "" : lines.pop();          // keep incomplete trailing line until stream ends

        for (const line of lines) {
          const cleaned = line.replace(/^data: /, "").trim();
          if (!cleaned || cleaned === "[DONE]") continue;
          eventCount++;

          try {
            const json = JSON.parse(cleaned);
            if (json.promptFeedback?.blockReason) {
              debugWarn("Prompt blocked by API:", json.promptFeedback);
            }
            const candidate = json.candidates?.[0];
            if (candidate?.finishReason) {
              lastFinishReason = candidate.finishReason;
              if (candidate.finishReason !== "STOP") {
                debugWarn("Candidate finishReason:", candidate.finishReason, candidate);
              }
            }
            const text = candidate?.content?.parts?.[0]?.text;
            if (text) {
              yieldedCount++;
              totalChars += text.length;
              yield text;
            }
          } catch (parseErr) {
            debugWarn("❌Skipping unparseable SSE chunk:", cleaned, parseErr);
          }
        }

        if (done) break;
      }
    } catch (err) {
      if (err && typeof err === "object" && !err.requestInfo) {
        err.requestInfo = requestInfo;
      }
      debugError("SSE stream read error:", err);
      throw err;
    } finally {
      reader.releaseLock();
      debugLog("SSE stream closed", {
        ...requestInfo,
        rawChunkCount,
        eventCount,
        yieldedCount,
        totalChars,
        lastFinishReason,
      });
    }
  }

  function updateProgress(text) {
    if (progressView) progressView.textContent = text;
    debugLog("Progress updated:", text);
  }

  function showOverlayError(err, fallbackContext) {
    if (!overlay) {
      debugLog("Overlay was closed; reopening to display error");
      createOverlay();
    }
    updateProgress("Error");
    appendOutput(formatErrorForOverlay(err, fallbackContext));
  }

  // summarize text with streaming response, appending to output box as data arrives
  async function fetchAndStreamAIOutput(prompt) {
    const controller = new AbortController();
    const model = getModel();
    const requestContext = {
      model,
      url: `${API_BASE}/models/${model}:streamGenerateContent?alt=sse`,
    };
    const startedAt = Date.now();

    updateProgress("Loading...");

    try {
      const apiKey = getKey();
      if (!apiKey) {
        debugWarn("Summarization aborted: Gemini API key missing");
        alert("API key missing");
        showOverlayError(
          new Error("Gemini API key is missing. Set it from the userscript menu (Set Gemini API Key)."),
          requestContext
        );
        return;
      }

      const article = extractArticle();
      const chunks = await streamAIResponse(prompt, article, {
        model,
        apiKey,
        signal: controller.signal,
      });

      for await (const text of chunks) {
        appendOutput(text);
      }
      updateProgress("Done");
      debugLog("Summarization completed", {
        model,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      //if (err.name === "AbortError") return;
      debugError("Summarization failed:", err);
      showOverlayError(err, requestContext);
    } finally {
      isGenerating = false;
      debugLog("Generation lock released", { isGenerating });
    }
  }

  /* Summarize text (No streaming) */

  async function summarizeText(prompt) {
    const key = getKey();
    if (!key) {
      alert("API key missing");
      return;
    }

    const model = getModel();
    const article = extractArticle();

    // Reset UI
    setOutput("Generating...\n");

    const payload = {
      contents: [
        {
          parts: [
            {
              text: prompt + ":\n" + article
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1, // Lower temperature for more factual, stable summaries
      }
    };

    try {
      const response = await fetch(`${API_BASE}/models/${model}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(`Gemini API Error: ${error.error.message}`);
      }

      const data = await response.json();

      // The summary text is nested deep in the candidates array
      const summary = data.candidates[0].content.parts[0].text;
      console.log("Summary:", summary);
      return summary;

    } catch (error) {
      console.error("Failed to fetch summary:", error);
    }

  }

  /* --------------- STORAGE ------------------ */

  function getKey() { return GM_getValue("gemini_api_key", "") }
  function getModel() {
    const raw = (GM_getValue("model", DEFAULT_MODEL) || "").trim();
    return raw.replace(/^models\//, "") || DEFAULT_MODEL;
  }

  GM_registerMenuCommand("Set Gemini API Key", () => {
    const k = prompt("Gemini API key");
    if (k && k.trim()) {
      const trimmed = k.trim();
      GM_setValue("gemini_api_key", trimmed);
      debugLog("Gemini API key updated", { length: trimmed.length });
    } else {
      debugLog("Set Gemini API Key cancelled or empty");
    }
  });

  GM_registerMenuCommand("Set AI Model", () => {
    const m = prompt("Model name", getModel());
    if (m && m.trim()) {
      const normalized = m.trim().replace(/^models\//, "");
      GM_setValue("model", normalized);
      debugLog("AI model updated", { model: normalized });
    } else {
      debugLog("Set AI Model cancelled or empty");
    }
  });

  /* --------------- ARTICLE EXTRACTION ---------------- */

  function extractArticle() {
    try {
      const clone = document.cloneNode(true);
      const reader = new Readability(clone);
      const article = reader.parse();
      if (!article) {
        const fallback = (document.body?.innerText || "").slice(0, 30000);
        debugWarn("Readability returned null; falling back to body.innerText", {
          length: fallback.length,
        });
        return fallback;
      }
      const text = (article.textContent || "").slice(0, 30000);
      debugLog("Article extracted via Readability", {
        title: article.title,
        rawLength: article.textContent?.length || 0,
        truncatedLength: text.length,
      });
      return text;
    } catch (err) {
      debugError("Readability extraction failed; falling back to body.innerText:", err);
      const fallback = (document.body?.innerText || "").slice(0, 30000);
      debugLog("Fallback body.innerText extracted", { length: fallback.length });
      return fallback;
    }
  }


})();

