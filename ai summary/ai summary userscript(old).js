// ==UserScript==
// @name         AI Webpage Summarize (CAp)
// @namespace    vm-ai-summarizer
// @version      1.0
// @description  Summarize webpage using AI (gemini, chatgpt, etc)
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @require      https://unpkg.com/@mozilla/readability/Readability.js
// @require      https://unpkg.com/dompurify@3.0.8/dist/purify.min.js
// @require      https://cdn.jsdelivr.net/npm/@babel/polyfill@7.12.1/dist/polyfill.min.js
// ==/UserScript==

(function () {
  "use strict";

  const DEFAULT_MODEL = "gemini-3-flash-preview";
  const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

  const CUSTOM_PROMPTS = [
    {
      name: "100 Word Summary",
      prompt: "Summarize the content in 100 words.",
    },
    {
      name: "3 line Summary",
      prompt:
        "Summarize the content in less than 3 lines specifically for someone working as SDE.",
    },
    {
      name: "6 Line Summary",
      prompt:
        "Summarize the content in less than 6 lines specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler.",
    },
    {
      name: "20% Summary",
      prompt:
        "Summarize the content specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling and filler. Don't exceed one-fifth of the original length.",
    },
    {
      name: "Technical Summary",
      prompt:
        "Produce a technical summary highlighting mechanisms, architecture, and important details.",
    },
    {
      name: "ELI5",
      prompt:
        "Explain the content in extremely simple language as if teaching a beginner.",
    },
    {
      name: "Critical Analysis",
      prompt:
        "Identify claims, assumptions, weaknesses, and important arguments.",
    },
  ];

  const PROMPTSLIST_VIEW_ID = "ai16326-prompts-list-view";
  const OUTPUT_VIEW_ID = "ai16326-output-view";
  const PROGRESS_VIEW_ID = "ai16326-progress-view";
  const HEADER_VIEW_ID = "ai16326-header-view";

  let gIsGenerating = false; // flag to prevent multiple simultaneous generations
  let gContainerView = null;

  function createContainerView() {
    gContainerView = document.createElement("div");
    gContainerView.style.cssText =
      "position:fixed;" +
      "top:10%;" +
      "right:30px;" +
      "width:40%;" +
      "max-height:75%;" +
      "overflow:scroll;" +
      "background:black;" +
      "color:lightgrey;" +
      "border:1px solid #c0c0c0;" +
      "box-shadow:0 6px 20px rgba(255,255,255,.3);" +
      "z-index:999999;" +
      "font-family:system-ui;" +
      "display:flex;" +
      "flex-direction:column;";

    const header = document.createElement("div");
    header.id = HEADER_VIEW_ID;
    header.style.cssText =
      "display:flex;" +
      "flex-direction:row;" +
      "justify-content:center;" +
      "align-items:center;" +
      "gap:8px;" +
      "border-bottom:1px solid #ddd";

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "close";
    closeBtn.onclick = () => {
      removeContainerView();
    };

    const title = document.createElement("div");
    title.textContent = "AI Summary";
    title.style.cssText = "flex-grow:1;";

    header.appendChild(title);
    header.appendChild(closeBtn);

    gContainerView.appendChild(header);
    document.body.appendChild(gContainerView);
  }

  function createOutputView() {
    const outputView = document.createElement("div");
    outputView.id = OUTPUT_VIEW_ID;
    outputView.style.cssText =
      "padding:10px;overflow:auto;font-size:14px;white-space:pre-wrap";

    gContainerView.appendChild(outputView);
    
    const copyBtn = document.createElement("button");
    copyBtn.textContent = "copy";
    copyBtn.onclick = () => navigator.clipboard.writeText(outputView.innerText);

    const progressView = document.createElement("button");
    progressView.id = PROGRESS_VIEW_ID;
    progressView.style.cssText = "color:#FFA07A;border:none;cursor:default;";
    progressView.textContent = "Loading...";

    const header = document.getElementById(HEADER_VIEW_ID);
    header.appendChild(copyBtn);
    header.appendChild(progressView);
  }

  function removeContainerView() {
    gContainerView.remove();
    gContainerView = null;
  }

  function createPromptsListView() {
    const v = document.createElement("div");
    v.id = PROMPTSLIST_VIEW_ID;
    CUSTOM_PROMPTS.forEach((p) => {
      const b = document.createElement("button");
      b.textContent = p.name;
      b.onclick = () => {
        onPromptsMenuItemClick(p.prompt);
      };
      v.appendChild(b);
    });
    gContainerView.appendChild(v);
  }

  function onPromptsMenuItemClick(prompt) {
    const apiKey = getKey();
    if (!apiKey) {
      alert("API key missing");
      return;
    }
    if (gIsGenerating) {
      alert("Summary generation in progress. Please wait.");
      return;
    }
    gIsGenerating = true;
    hidePromptsListView();
    showOutputView();
    clearOutputView();
    updateProgress("Loading...");
    tryFetchData(prompt);
  }

  function showOutputView() {
    const v = document.getElementById(PROMPTSLIST_VIEW_ID);
    if (v) v.remove();
    if (!document.getElementById(OUTPUT_VIEW_ID)) createOutputView();
  }

  function showPromptsListView() {
    const v = document.getElementById(OUTPUT_VIEW_ID);
    if (v) v.remove();
    if (!document.getElementById(PROMPTSLIST_VIEW_ID)) {
      createPromptsListView();
    }
  }

  function hidePromptsListView() {
    if (gContainerView) document.getElementById(PROMPTSLIST_VIEW_ID).remove();
  }

  function updateProgress(text) {
    document.getElementById(PROGRESS_VIEW_ID).textContent = text;
  }

  function appendOutput(text) {
    document.getElementById(OUTPUT_VIEW_ID).textContent += text;
  }

  function clearOutputView() {
    document.getElementById(OUTPUT_VIEW_ID).textContent = "";
  }

  function init() {
    if (gContainerView) {
      gContainerView.remove();
      gContainerView = null;
    }
    createContainerView();
    showPromptsListView();
  }

  /* network call */

  // summarize text with streaming response, appending to output box as data arrives
  async function tryFetchData(prompt) {
    try {
      await streamResponse(prompt, extractArticle(), {
        model: getModel(),
        apiKey: getKey(),
        onChunk: (text) => appendOutput(text),
      });
    } catch (err) {
      appendOutput(`\n⛔[ERROR]: ${err.message}`);
    } finally {
      gIsGenerating = false;
      updateProgress("Done");
    }
  }

  function streamResponse(prompt, article, { model, apiKey, onChunk }) {
    return new Promise((resolve, reject) => {
      const payload = {
        contents: [{ parts: [{ text: `${prompt}:\n${article}` }] }],
        generationConfig: { temperature: 0.1 },
      };

      let buffer = "";
      let processedLength = 0;

      // can return null if line is empty, [DONE], or unparseable
      function parseSSEChunk(line) {
        const clean = line.replace(/^data: /, "").trim();
        if (!clean || clean === "[DONE]") return null;
        try {
          const json = JSON.parse(clean);
          const content = json.candidates?.[0]?.content?.parts?.[0]?.text;
          return content;
        } catch (e) {
          console.warn("❌Skipping unparseable SSE chunk:", clean);
          return null;
        }
      }

      function processLines(lines) {
        for (const line of lines) {
          const text = parseSSEChunk(line);
          if (text) onChunk(text);
        }
      }

      GM_xmlhttpRequest({
        method: "POST",
        url: `${API_BASE}/models/${model}:streamGenerateContent?alt=sse`,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        data: JSON.stringify(payload),
        onload: function (response) {
          if (response.status !== 200) {
            let msg = `HTTP ${response.status}`;
            try {
              const e = JSON.parse(response.responseText);
              msg = e?.error?.message ?? msg;
            } catch {}
            reject(new Error(`AI API Error: ${msg}`));
            return;
          }
          if (buffer.trim()) processLines([buffer]);
          resolve();
        },
        onerror: function (response) {
          reject(new Error("Network error"));
        },
        onprogress(response) {
          buffer += response.responseText.slice(processedLength);
          processedLength = response.responseText.length;
          const lines = buffer.split("\n");
          buffer = lines.pop();
          processLines(lines);
        },
      });
    });
  }

  function extractArticle() {
    try {
      const clone = document.cloneNode(true);
      const reader = new Readability(clone);
      const parsed = reader.parse();
      let text = parsed?.textContent || document.body.innerText;
      return text.slice(0, 30000).replace(/\s+/g, " ").trim();
    } catch (e) {
      console.warn("Readability failed, falling back to body text", e);
      return document.body.innerText
        .slice(0, 30000)
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  function getKey() {
    return GM_getValue("gemini_api_key", "");
  }

  function getModel() {
    return GM_getValue("model", DEFAULT_MODEL);
  }

  GM_registerMenuCommand("Set Gemini API Key", () => {
    const k = prompt("Gemini API key");
    if (k) GM_setValue("gemini_api_key", k.trim());
  });

  GM_registerMenuCommand("Set AI Model", () => {
    const m = prompt("Model name", getModel());
    if (m) GM_setValue("model", m.trim());
  });

  /* INIT */
  GM_registerMenuCommand("Show Prompts List (Ctrl+Alt+L)", () => {
    init();
  });

  document.addEventListener("keydown", (e) => {
    if (e.altKey && e.ctrlKey && e.key === "l") {
      init();
    }
  });

})();
