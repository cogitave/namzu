---
'@namzu/openai': patch
---

`listModels()` on OpenAI's own host no longer returns models that cannot hold a conversation, so a picker built on it no longer offers models whose first message fails. Hidden: speech, transcription, realtime and live voice, audio, image, embedding, moderation and search-only models (`gpt-audio*`, `gpt-realtime*`, `gpt-live-*`, `*-transcribe*`, `*-tts*`, `tts-1*`, `whisper-1`, `gpt-image-*`, `text-embedding-*`, `omni-moderation-*`, `gpt-5-search-api*`). `*-pro` and `*-codex` models stay listed; the driver sends them through the Responses endpoint. A model named by id still works exactly as before; the filter only shapes the list. A caller that needs the full listing reads the provider's own models endpoint.

An OpenAI-compatible host (custom base URL) and the ChatGPT subscription route list as before.
