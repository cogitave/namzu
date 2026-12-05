---
'@namzu/anthropic': patch
'@namzu/deepseek': patch
'@namzu/http': patch
'@namzu/openrouter': patch
---

A working event stream sent under a media type other than `text/event-stream`, or with none, was refused with "the endpoint did not return an event stream", so every message through such a gateway or subscription route failed. These drivers now read the stream when the media type is anything else and the body opens like an event stream (after any blank space or byte-order mark, a field or a comment line). A sign-in page or a JSON error is still refused before anything is parsed, the message now names the media type it came with, and the body is never echoed. A response labelled `text/event-stream` is read as before. Nothing to change on your side.
