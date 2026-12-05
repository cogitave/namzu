---
"@namzu/openai": patch
"@namzu/deepseek": patch
"@namzu/anthropic": patch
"@namzu/http": patch
"@namzu/openrouter": patch
"@namzu/google": patch
"@namzu/lmstudio": patch
"@namzu/zen": patch
---

Streaming drivers preserve caller cancellation and report unexpected response media types without retrying. Rate-limit frames are classified as throttling, and malformed JSON fails without exposing frame contents. The OpenAI and DeepSeek timeout covers response start, and callers can pass an abort signal to stop an open stream.

The Google driver accepts the documented thinking levels for Gemini 3.1 Pro and the newer Flash models. The LM Studio driver reports listing connection failures and its setup example registers the local driver. The Zen install command uses Zod 4.
