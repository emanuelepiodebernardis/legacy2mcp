# Legacy2MCP

A chat on a web site can only answer from what the site's tools return, and most old sites have no tools: no API, no
MCP server, nobody left who knows the code. Legacy2MCP gives such a site a read only MCP server, starting from the
traffic its own pages already produce, and connects it to [AI Connect](https://github.com/tensorpass/aiconnect).

[![Watch the demo, 1 minute 50, with sound](demo/video.png)](https://emanuelepiodebernardis.github.io/legacy2mcp/)

```
site you own -> capture -> clean -> propose -> you review -> serve -> <aiconnect-chat mcp="...">
                                                          -> check (did the site change?)
                                                          -> verify (does a real model answer right?)
```

## Try it

Node 26 or newer and an installed Chrome.

```sh
npm install
npm test
node demo/start.ts   # the old shop on http://127.0.0.1:8088, its MCP server on :8787; the chat signs in with OpenRouter
SITE_KEY=tpk_... node demo/start.ts   # with a free site key, it answers without a sign in
```

The commands for your own site are in [`packages/cli`](packages/cli). The tool records only a site whose owner confirms
it, never sends a form that writes, and serves only what the owner approved.

## What is inside

| Part | What it answers |
| --- | --- |
| [`packages/cli`](packages/cli), [`packages/runtime`](packages/runtime) | How does a site with no API get an MCP server, and how do you know when it breaks? |
| [`packages/search-bench`](packages/search-bench) | Which site search finds the right page in 12 languages? |
| [`packages/providers`](packages/providers) | Does the same tool call behave the same on OpenAI, Anthropic, Gemini and OpenRouter? |
| [`eval`](eval), [`examples`](examples) | Two old sites with made up data, and questions with known answers |

## Measured on 27 December 2026

**Answers.** Questions with a known answer, asked through AI Connect's published loop and guards.

| Site | Tools | Right answers |
| --- | --- | --- |
| Bookshop, 30 questions in 5 languages | written by `propose`, then corrected by hand | 30, and 30 in a second run |
| | as `propose` wrote them, shaped by task | 26, then 29 after a fix |
| | as `propose` wrote them, one for each address | 26, then 30 after the same fix |
| | recorded again with the final version, reviews withheld | 25: four calls failed at the gateway, one asks what the reviews say |
| Town library, 20 questions in 5 languages | as `propose` wrote them | 13, then 17 after fixes |
| | the same, with the POST that reads availability allowed by the owner | 20 |

The library was written without knowledge of this tool, to find what it gets wrong. It found plenty: a tool for each book, form
labels mixed up, opening hours masked as phone numbers. The fixes were made after reading those answers, so 17 and 20 are not
blind scores. In the last run the checker first said 18: two right answers used words it did not know, "two copies" and "9 hours
and 20 minutes", and were added. Shaping tools by task did no better than one tool for each address on a site this small.

The first three bookshop rows were measured before reviews were withheld by default, so the model could read them.

**Claude, GPT and Gemini**, the cheapest model of each on the bookshop, reviews withheld, through OpenRouter:

| Model | Right answers of 30 | The others |
| --- | --- | --- |
| Claude Haiku 5.5 | 29 | asks what the reviews say, which are withheld |
| GPT-6 Luna | 29 | the same question |
| Gemini 2.5 Flash Lite | 19 | 8 empty answers from the provider, 2 stopped by the answer guard, the same question |

GPT's run was cut by a limit for new accounts, and the 16 questions it had refused were asked again, more slowly. Gemini's 8
empty answers were asked once more and 2 came out right, not counted above. The larger models are not tested.

**Security.** The server passes the 28 checks that AI Connect's own pen test runs on an MCP server (`pentest.mjs --mcp`, commit
f45c26b). It withholds what visitors write, such as reviews, by default.

**Search.** Mean over languages, the right page comes first:

| | XQuAD, 12 languages | MLQA, 7 languages |
| --- | --- | --- |
| words and 4-grams of letters (ours) | 92.5% | 52.8% |
| AI Connect's search with its open pull request #1154 | 89.5% | 51.0% |
| AI Connect's search today | 76.2% | 43.5% |

It is behind in Chinese on MLQA, and its index is larger. [Method, intervals and limits](packages/search-bench).

**Which models.** The first answer runs used a free gateway that chose among Nemotron 3.5 Lightning 30B,
gpt-oss-120b and Gemini 3.5 Flash Lite; each result names the model that answered. Claude, GPT and Gemini were run on
the bookshop as above, with the cheapest model of each.

## Licence

Apache-2.0. Author: Emanuele Pio De Bernardis. This is an independent project, not an official part of AI Connect.
