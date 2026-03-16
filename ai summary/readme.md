# Intro
Violentmonkey userscript to get summary of a webpage from any AI provider like Gemini.

# AI Model names:
* **`gemini-3.1-pro-preview`**: The current flagship for complex problem-solving and coding.
* **`gemini-3-flash-preview`**: A high-speed version of the Gemini 3 architecture.
* **`gemini-3.1-flash-lite`**: Optimized for massive scale and extremely low cost.
* **`gemini-3-deep-think`**: A specialized reasoning model for scientific and mathematical research.

Gemini 2.5 Series (Stable)
* **`gemini-2.5-pro`**: High intelligence, best for multi-step reasoning and 1M+ context.
* **`gemini-2.5-flash`**: (Your current selection) Balanced speed and intelligence.
* **`gemini-2.5-flash-lite`**: The most efficient 2.5-tier model for high-frequency tasks.


# Prompts:
1. 100 word summary: Summarize the content in 100 words specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler.
2. 6 line summary: Summarize the content in less than 6 lines specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler.
3. 20% summary: Summarize the content specifically for someone working as SDE. Extract only the information necessary to reconstruct its meaning: key facts, essential relationships, and decisive context. Remove storytelling, examples, and filler. Don't exceed one-fifth of the original length.
4. Summarize the following text into three concise bullet points


# Flow:
menu -> show prompts list
prompts list click -> show summary view
repeat click -> clear view -> show summary

# details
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

