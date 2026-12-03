---
'@namzu/sdk': minor
---

`ask_user_question` takes one more kind of answer and says more about what was picked. A host can answer with `discuss: true` on an `answer_question` decision (`HITLResumeDecision`) when the person wants to talk the question over instead of answering: the tool returns an error result (`success: false`) telling the model the person wants to talk the questions over first, not to assume consent, not to ask again, and listing each question with its options and `(No answer provided)`. When a picked option has a description, the result the model reads now ends with `What the picked options mean:` and those descriptions in the context of their questions, and `data.selected[]` carries `description`. A host that never sets `discuss` sees only the added lines; a caller that compared the result text with `toBe` for options that have descriptions should use `toContain`.
