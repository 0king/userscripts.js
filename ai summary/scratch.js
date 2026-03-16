// ==UserScript==
// @name         AI Webpage Summarize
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
// ==/UserScript==

/*
Violentmonkey userscript implementing:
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
  const DEFAULT_MODEL = "gemini-3-flash-preview";
  const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
  const STREAMING_ENABLED = true; // set to false to disable streaming and show full summary at once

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

  const DEFAULT_PROMPT = CUSTOM_PROMPTS[1].prompt; // 3 line summary as default

  // ---
  let gIsGenerating = false; // flag to prevent multiple simultaneous generations

  // UI elements
  let gMainMenuView = null; // the View containing Summarize and Prompts buttons
  //let gPromptsMenuView = null; // the View containing the list of prompts
  let gAiResponseView = null; // the View containing the AI response
  //let gOutputView = null; // the View inside the overlay where AI response text is appended
  //let gProgressView = null; // state UI - loading, error, done

  /* ---------------- SHORTCUTS ---------------- */
  /* entry point: */

  function addHintView() {
    const v = document.createElement("div");
    v.style.cssText = `
position:fixed;
bottom:10px;
right:10px;
width:20px;
height:20px;
background:black;
color:white;
border:1px solid #c0c0c0;
box-shadow:0 6px 20px rgba(255,255,255,.3);
z-index:999999;
`;
    v.innerText = "Ctrl+Alt+P for AI";
    v.onclick = () => {
      toggleMainMenuView();
    };
    document.body.appendChild(v);
    setTimeout(() => {
      v.remove();
    }, 3000);
  }

  /* INIT */
  addHintView();

  document.addEventListener("keydown", (e) => {
    // toggle main menu (with 2 buttons) with Ctrl+Alt+P
    if (e.altKey && e.ctrlKey && e.key === "p") {
      toggleMainMenuView();
    }

    // trigger default summarization with Ctrl+Alt+L
    if (e.altKey && e.ctrlKey && e.key === "l") {
      toggleAiResponseView();
    }

    // hide all Views with Ctrl+Alt+X
    if (e.altKey && e.ctrlKey && e.key === "x") {
      hideAllViews();
    }
  });

  function initializeSummarizationTask(prompt = DEFAULT_PROMPT) {
    if (gIsGenerating) return;
    gIsGenerating = true;
    if (STREAMING_ENABLED) {
      fetchAndStreamAIOutput(prompt);
      return;
    }
    summarizeText(prompt)
      .then((summary) => {
        appendOutput(summary);
      })
      .catch((err) => {
        appendOutput(`⛔[ERROR]: ${err.message}`);
      })
      .finally(() => {
        gIsGenerating = false;
      });
  }

  /* ------------ UI ------------------ */
  /* ---------------- OVERLAY with AI summary ---------------- */

  function createAiResponseView() {
    gAiResponseView = document.createElement("div");
    gAiResponseView.style.cssText = `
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
`;
    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;gap:8px;padding:6px;border-bottom:1px solid #ddd";

    const outputView = document.createElement("div");
    outputView.id = "outputView";
    outputView.style.cssText =
      "padding:10px;overflow:auto;font-size:14px;white-space:pre-wrap";

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "close";
    closeBtn.onclick = () => {
      //gAiResponseView.remove();
      //gAiResponseView = null;
      //toggleView(gAiResponseView, true);
      hideAllViews();
    };

    const copyBtn = document.createElement("button");
    copyBtn.textContent = "copy";
    copyBtn.onclick = () => navigator.clipboard.writeText(outputView.innerText);

    const hHeader = document.createElement("div");
    hHeader.textContent = "AI Summary";
    hHeader.style.cssText =
      "font-weight:bold;color:#007acc;font-size:10px;flex-grow:1";

    const progressView = document.createElement("div");
    progressView.id = "progressView";
    progressView.style.cssText = "color:#007acc;font-size:10px;";
    progressView.textContent = "Loading...";

    header.appendChild(hHeader);
    header.appendChild(progressView);
    header.appendChild(copyBtn);
    header.appendChild(closeBtn);

    gAiResponseView.appendChild(header);
    gAiResponseView.appendChild(outputView);

    document.body.appendChild(gAiResponseView);
  }

  function resetAiResponseView() {
    if (gOutputView) gOutputView.textContent = "";
    if (gProgressView) gProgressView.textContent = "";
  }

  function showLoadingState() {
    gAiResponseView?.getElementById("progressView").textContent = "Loading...";
  }

  function showErrorState(msg) {
    gAiResponseView?.getElementById("progressView").textContent = `Error`;
  }

  function hideLoadingState() {
    gAiResponseView?.getElementById("progressView").textContent = "";
  }

  function hideAllViews() {
    toggleView(gAiResponseView, true);
    toggleView(gMainMenuView, true);
  }

  function toggleAiResponseView() {
    if (!gAiResponseView) {
      createAiResponseView();
      initializeSummarizationTask(DEFAULT_PROMPT);
      return;
    }
    const isOpen = gAiResponseView.style.display !== "none";
    toggleView(gAiResponseView, isOpen);
  }

  function toggleMainMenuView() {
    if (!gMainMenuView) createMainMenuView();
    const isOpen = gMainMenuView.style.display !== "none";
    toggleView(gMainMenuView, isOpen);
  }

  function onPromptsMenuItemClick(prompt) {
    if (gIsGenerating) return;
    if (!gAiResponseView) {
      createAiResponseView();
    }
    toggleView(gAiResponseView, false);
    resetAiResponseView();
    initializeSummarizationTask(prompt);
    toggleView(gPromptsMenuView, true);
    toggleView(gMainMenuView, true);
    gMainMenuView?.focus();
  }

  function appendOutput(text) {
    gAiResponseView?.getElementById("outputView").textContent += text;
  }

  /* ---------------- BUTTON UI ---------------- */

  // Add GUI to webpage for Summarize and Prompts
  function createMainMenuView() {
    gMainMenuView = document.createElement("div");
    gMainMenuView.style.cssText = `
position:fixed;
bottom:20px;
right:20px;
z-index:999999;
display:flex;
gap:6px;
padding:4px;
background:rgba(0,0,0,0.6);
`;
    const sBtn = document.createElement("button");
    sBtn.style.cssText =
      "padding:6px 12px;font-size:14px;color:white;background:#007acc;border:none;border-radius:4px;cursor:pointer;";
    sBtn.textContent = "Summarize";
    sBtn.onclick = () => initializeSummarizationTask(DEFAULT_PROMPT);
    sBtn.onfocus = () => {
      sBtn.style.color = "green";
    };
    sBtn.tabIndex = 0;

    const menuBtn = document.createElement("button");
    menuBtn.style.cssText =
      "padding:6px 12px;font-size:14px;color:white;background:#007acc;border:none;border-radius:4px;cursor:pointer;";
    menuBtn.textContent = "Prompts";
    menuBtn.onclick = createPromptsMenu;
    menuBtn.tabIndex = 0;

    gMainMenuView.appendChild(sBtn);
    gMainMenuView.appendChild(menuBtn);

    document.body.appendChild(gMainMenuView);
    sBtn.focus(); // focus for keyboard shortcut hints
    setTimeout(() => sBtn.focus(), 0);
  }

  // toggle view visibility
  function toggleView(elm, isOpen = false) {
    // use empty string to reset to default (usually 'block'), 'none' to hide
    // emppty string = restore/reverts to stylesheet/default, not hardcoded value
    const x = isOpen ? "none" : "";
    elm.style.display = x;
  }

  /* ---------------- MENU to show prompts ---------------- */

  function createPromptsMenu() {
    gPromptsMenuView = document.createElement("div");
    gPromptsMenuView.style.cssText = `
position:fixed;
bottom:60px;
right:20px;
background:gray;
color:white;
border:1px solid #ccc;
z-index:999999;
display:flex;
flex-direction:column;
`;
    CUSTOM_PROMPTS.forEach((p) => {
      const b = document.createElement("button");
      b.textContent = p.name;
      b.onclick = () => {
        onPromptsMenuItemClick(p.prompt);
      };
      gPromptsMenuView.appendChild(b);
    });
    document.body.appendChild(gPromptsMenuView);
  }

  function cleanupUI() {
    gAiResponseView?.remove();
    gAiResponseView = null;
    gMainMenuView?.remove();
    gMainMenuView = null;
    gPromptsMenuView?.remove();
    gPromptsMenuView = null;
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
              text: prompt + ":\n" + article,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1, // Lower temperature for more factual, stable summaries
      },
    };

    let buffer = "";
    let processedLength = 0;

    GM_xmlhttpRequest({
      method: "POST",
      url: `${API_BASE}/models/${model}:streamGenerateContent?alt=sse`,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      data: JSON.stringify(payload),
      onload: function (response) {
        if (response.status !== 200) {
          let msg = `HTTP ${response.status}`;
          try {
            const e = JSON.parse(response.responseText);
            msg = e?.error?.message ?? msg;
          } catch {}
          appendOutput(`\n⛔[ERROR]: AI API Error: ${msg}`);
        } else {
          // Process any remaining buffer
          let lines = buffer.split("\n");
          for (const line of lines) {
            const cleanedLine = line.replace(/^data: /, "").trim();
            if (!cleanedLine || cleanedLine === "[DONE]") continue;
            try {
              const json = JSON.parse(cleanedLine);
              const content = json.candidates?.[0]?.content?.parts?.[0]?.text;
              if (content) {
                appendOutput(content);
              }
            } catch (e) {
              console.warn("Skipping unparseable SSE chunk:", cleanedLine);
            }
          }
        }
      },
      onerror: function (response) {
        appendOutput(`\n⛔[ERROR]: Network error`);
      },
      onprogress: function (response) {
        const newData = response.responseText.slice(processedLength);
        buffer += newData;
        processedLength = response.responseText.length;

        let lines = buffer.split("\n");
        buffer = lines.pop();

        for (const line of lines) {
          const cleanedLine = line.replace(/^data: /, "").trim();
          if (!cleanedLine || cleanedLine === "[DONE]") continue;
          try {
            const json = JSON.parse(cleanedLine);
            const content = json.candidates?.[0]?.content?.parts?.[0]?.text;
            if (content) {
              appendOutput(content);
            }
          } catch (e) {
            console.warn("Skipping unparseable SSE chunk:", cleanedLine);
          }
        }
      },
    });
  }

   /* TODO: refactor fetchAndStreamAIOutput2 code - separate UI from network logic */

  function streamAIResponse(prompt, article, { model, apiKey, onChunk }) {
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

  // summarize text with streaming response, appending to output box as data arrives
  async function fetchAndStreamAIOutput(prompt) {
    const apiKey = getKey();
    if (!apiKey) {
      alert("API key missing");
      return;
    }

    try {
      await streamAIResponse(prompt, extractArticle(), {
        model: getModel(),
        apiKey,
        onChunk: (text) => appendOutput(text),
      });
    } catch (err) {
      appendOutput(`\n⛔[ERROR]: ${err.message}`);
      gProgressView?.textContent = "Error";
    } finally {
      gIsGenerating = false;
    }
  }

  /* Summarize text (No streaming) */

  function summarizeText(prompt) {
    const key = getKey();
    if (!key) {
      alert("API key missing");
      return;
    }

    const model = getModel();
    const article = extractArticle();

    const payload = {
      contents: [
        {
          parts: [
            {
              text: prompt + ":\n" + article,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1, // Lower temperature for more factual, stable summaries
      },
    };

    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "POST",
        url: `${API_BASE}/models/${model}:generateContent`,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        data: JSON.stringify(payload),
        onload: function (response) {
          if (response.status !== 200) {
            reject(new Error(`HTTP ${response.status}`));
          } else {
            try {
              const data = JSON.parse(response.responseText);
              const summary = data.candidates[0].content.parts[0].text;
              console.log("Summary:", summary);
              resolve(summary);
            } catch (e) {
              reject(e);
            }
          }
        },
        onerror: function (response) {
          reject(new Error("Network error"));
        },
      });
    });
  }

  /* --------------- STORAGE ------------------ */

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
  GM_registerMenuCommand("Show Menu", () => {
    toggleMainMenuView();
  });

  /* --------------- ARTICLE EXTRACTION ---------------- */

  function extractArticle() {
    const clone = document.cloneNode(true);
    const reader = new Readability(clone);
    const article = reader.parse();
    if (!article) article = document.body.innerText.slice(0, 30000);
    else article = article.textContent.slice(0, 30000);
    article = article.replace(/\s+/g, " ").trim();
    return article;
  }
})();

