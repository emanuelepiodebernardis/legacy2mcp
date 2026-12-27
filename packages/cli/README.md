# legacy2mcp

Gives a site that has no API an MCP server, starting from the traffic the site already produces. The server speaks
Streamable HTTP, so AI Connect's `<aiconnect-chat mcp="...">` calls it straight from the site's own pages.

```sh
node packages/cli/src/main.ts capture http://127.0.0.1:8088/ --i-own 127.0.0.1:8088 --search a
node packages/cli/src/main.ts propose recording.json --title "Old Harbour Books"
# read site.json, correct it, set "approved": true on the tools a visitor may use
node packages/cli/src/main.ts serve site.json --allow-origin https://www.shop.example
node packages/cli/src/main.ts check site.json --contract contract.json --update   # then without --update, on a schedule
node packages/cli/src/main.ts verify site.json --questions eval/bookshop.json --model openrouter:<model>
```

`--model` takes a provider (`openai`, `openai-responses`, `anthropic`, `gemini`, `openrouter`) and a model id, with the key
in the environment. `OPENAI_BASE_URL` points `openai` at any server that speaks its format.

Node 26 or newer and an installed Chrome. `import <file.har>` replaces `capture` for a HAR recorded elsewhere.

| Step | What it does |
| --- | --- |
| `capture` | Follows links and search forms of a site you confirm you own. It sends no form that writes. |
| cleaning | Never copies cookies and headers, and masks tokens, emails, phones, cards and IBANs before anything is saved. |
| `propose` | Finds pages, search forms and JSON endpoints, and writes the tools to a file. No model is needed. |
| `serve` | Serves only approved, read only tools, with a Server Card and an AI Catalog (SEP-2127). |
| `check` | Compares the shape of each answer with the saved one, and names what the site lost. |
| `verify` | Asks questions with a known answer through AI Connect's published loop and guards. No model judges another. |

Each step leaves a plain file, `recording.json`, `site.json`, `contract.json`, that you read and correct before the next one.
[ICM](https://github.com/RinDig/Interpretable-Context-Methodology) describes this way of working for agents in general.

## What a hostile page or visitor cannot do

- Choose an address: arguments fill slots, and a redirect to another host is refused.
- Pass a foreign link as a trusted one: links that leave the site are dropped, and hidden text is not read.
- Leak a reader's email or phone: results are masked again on every call.
- Start a write: a form that writes is listed for the owner and never served. A POST that only reads, as when a page
  loads its data with one, is served only after the owner sets `"write": false` and `"ownerSaysReadOnly": true`.
- Speak through a review: text in parts such as `reviews` or `comments` is withheld, unless the owner turns it on.

## What it knows of old sites

Sites with one script (`index.php?option=com_content&view=article`), hidden fields of search forms, framesets, image maps
and menus in a list, ASP.NET pages inside one form, session ids in the address, sites that ask for a cookie first,
pages and searches in windows-1252, `<base>`, calendars that never end, long pages (read in parts), menus of twenty links or
more (left out of the results), and "not found" pages that answer 200. Each has a test.

An old site is slow, so the server sends it at most eight requests at a time and keeps forty waiting.

## Limits

- Tested on two small sites with made up data, `examples/legacy-app` and `examples/town-library`. No real site yet.
- A phone number written like a range of years, such as 1998-2013, is not masked.
- Pages drawn by JavaScript are not read; the JSON they load is.
- Pages behind a login are out of scope: every visitor would get the owner's view.
- Whether a POST only reads is the owner's word: nothing checks it.
- Forms that write are not served, so AI Connect's tool approval is not used yet.
- `check` keeps labels, fields and classes. A site that changes a value's meaning under the same label goes unnoticed.
- Names of people in page text are not masked.
- The rate limit lives in memory, so it counts per process.
