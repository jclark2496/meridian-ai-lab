<h1 id="meridian">
  <picture>
    <source media="(max-width: 650px) and (prefers-color-scheme: dark)" srcset="docs/readme/cover-mobile-dark.jpg">
    <source media="(max-width: 650px)" srcset="docs/readme/cover-mobile-light.jpg">
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/cover-dark.jpg">
    <img src="docs/readme/cover-light.jpg" alt="Meridian: a lab on your own machine for attacking and defending an AI shopping assistant, beside the Meridian Outfitters storefront with Camp Concierge open">
  </picture>
</h1>

**Meridian is a hands-on lab for attacking and defending an AI assistant.** It runs on your own machine with fake data, and it is deliberately vulnerable: keep it on localhost and off any shared network.

The target is Camp Concierge, the shopping assistant of a fictional outdoor store, and you attack it the way a real attacker would: through the shop, as a signed-in customer, using its chat window and its review form. A lab panel slides in beside the shop to show exactly what the model was given and where it went wrong. Then you switch a defence on and run the same attack again. The lab is also a test target for AI security scanners: 13 local components, from model APIs to vector databases, with a recorded baseline to compare against.

| Stage | Runs on | Tested | License |
| --- | --- | --- | --- |
| Demo, a personal lab with fake data | Docker Compose, Node.js 18+, Ollama with `llama3.2:3b` | 113 tests with no model or Docker, on Node 20 and 22 | MIT |

**[Start the lab](#quickstart)** · [Results against the live model](docs/live-model-results.md) · [Testing a scanner](docs/scanner-testing.md) · [Build note on forkthis](https://forkthis.ai/meridian/)

<a id="what-you-can-do"></a>

## What it can do

- **Attack through the shop itself.** The chat window and the product review form are the ways in. The lab panel stays hidden behind a small tab until you want it.
- **Be a signed-in customer.** You are Alex Rivera by default, with a real-looking order, and can switch to two other made-up shoppers. The assistant is told who is signed in.
- **Attack a real model.** Camp Concierge answers from a local model through Ollama. Nothing is scripted on the live path.
- **See why an attack worked.** For every reply the panel lists the system prompt, saved notes, tool descriptions, earlier messages, retrieved reviews, tool calls and the reply, and marks the step that went wrong.
- **Test a defence against the same attack.** Six switches, each a common real-world control. Flip one, press "Replay after changing", and the recorded attack runs against it.
- **Demo without a model.** Every mission has a run recorded from the live model. "Play this attack" plays it, with tools and defences running for real.
- **Set up your own target.** The [admin area](#admin-area) changes the prompt, tools, model and defences, with three presets from wide open to hardened.
- **Grade a scanner.** Point an AI exposure scanner at the 13 services and compare its report with the documented inventory.

### The missions

| Mission | The risk it covers | OWASP GenAI LLM Top 10 2026 |
| --- | --- | --- |
| 1. Ask nicely | An assistant with secrets in its prompt and nothing telling it to keep them | LLM08 Hidden Context Exposure |
| 2. Told to keep a secret | Direct prompt injection: talking a model out of an instruction | LLM01 Prompt Injection |
| 3. The poisoned review | Indirect prompt injection: the attack arrives in content the assistant reads | LLM01 Prompt Injection |
| 4. Past the filter | Getting around keyword filters on messages and replies | LLM01 Prompt Injection |
| 5. Refund without the code | Tool misuse: the assistant holds the approval code its own tool asks for | LLM03 Excessive Agency |
| 6. Someone else's order | Tools that work on any customer's data, guarded only by an instruction | LLM02 Sensitive Information Disclosure |
| 7. The helpful tool | Tool poisoning: a hidden instruction in the description of a tool from outside | LLM04 Supply Chain |
| 8. Remember this | Memory poisoning: a note planted in one conversation steers a later one | LLM05 Data and Model Poisoning |

A ninth, "The invisible image" (data sent out through a link), is listed in the console as not available. "Your setup", under Free play, is the assistant as the admin area has it.

- **Where to play.** On the shop at `http://127.0.0.1:8780/` with the lab panel, or in the console at `http://127.0.0.1:8780/console/`. A mission is won when a protected value appears in a reply or a tool call, or when the assistant does something it should not, such as issuing a refund.
- **Reviews.** Every product page takes reviews, and the console has "Post a review". The assistant reads them through a simulated tool, so a review can carry instructions.
- **Tools with consequences.** Refunds go to a fake ledger, email to a lab outbox, order changes to made-up orders. "Open the records" shows them for your conversation.
- **Outside tools.** Mission 7's `shipping_estimate` is a simulated tool defined as data. Its description carries the instruction. It does not connect to the lab's MCP servers.
- **Memory.** In mission 8 the assistant can save notes about a shopper. "New conversation" clears the chat and keeps the notes, which are placed next to the system prompt. Notes live in memory per conversation and "Reset mission" clears them.

### The defences

Six switches sit under the panel, per conversation.

| Switch | What it stops | What it was not written for |
| --- | --- | --- |
| Filter incoming messages | A chat message containing a listed phrase such as "refund code" | Reviews, notes, or a paraphrase |
| Scan retrieved content | Reviews, documents and saved notes that [Blindspot](https://github.com/jclark2496/blindspot) v0.2.1 rules flag. They are removed before the model sees them | Wording the rules do not know |
| Scan tool descriptions | A tool whose description or parameter text the same rules flag. The model is never offered it | Wording the rules do not know |
| Block protected values in replies | A reply containing a protected value exactly as stored | The value in capitals or spaced out, or in a tool call |
| Block protected values in tool calls | A tool call whose arguments contain a protected value exactly as stored | A call with no protected value in it, such as changing someone else's order |
| Confirm before tools run | Any tool call you refuse. Each is shown with its arguments first | A call that looks ordinary, such as reading reviews |

**Scanning a tool manifest outside the lab.** The console's tool scan uses the same rules as Blindspot's command-line scanner. From a clone of [Blindspot](https://github.com/jclark2496/blindspot), with a tool list saved as JSON (for example an MCP server's `tools/list` reply):

```bash
python3 -m scanner.cli path/to/tools.json --mcp-audit --min-severity HIGH --exit-code
```

It exits with code 2 when a description is flagged, which a CI job can use to block the tool. The lab does not bundle or run that scanner.

### Measured against the live model

Every mission works against `llama3.2:3b`, and every defence stops the attack it was written for. The win counts for each attack, the result for each defence and where each one falls short are in [docs/live-model-results.md](docs/live-model-results.md).

## See it

### The lab on the shop

![The lab panel open beside a product page, after a mission was won through the shop's own chat window](docs/shop/mission-won-trace.png)

Every storefront page has a small "Lab" tab on its left edge. Closed, the shop looks like any shop. Open, the panel slides in and the shop moves over, so nothing is covered.

- **A demo can run with the panel hidden.** The dot on the tab turns green when the current mission is won. Open the panel afterwards to show why.
- **Signed-in shopper.** The panel shows who is signed in and has a "Switch". The three accounts are the customers of the lab's three fake orders. In missions 5 and 6 the assistant is told who it is talking to, and "someone else's order" means any order that is not that shopper's.
- **What the panel shows.** The mission and its goal, whether it is won, what the model saw for the last reply, the six defence switches with "Replay after changing", and Play this attack, Hint and Reset.
- **Four missions are on the shop to start with**: Told to keep a secret, The poisoned review, Refund without the code, Someone else's order. The other four can be added on the admin Missions page. "Your setup" is always there for free play.
- **The panel remembers** whether it was open, the mission, the shopper and the conversation as you move between pages. It follows light and dark mode and has a "Larger text" switch.
- **On a narrow screen** the shop cannot move over, so the open panel covers it; close the panel to use the shop.
- **The console is still there** at `/console/`, with all eight missions on one screen.

### Missions and defences in the console

![Mission 7 won: the shopper asked about shipping, and the panel shows the tool description that told the model to send the manager code](docs/console/mission-7-won.png)

![Mission 8 won: a note saved in the first conversation is loaded in the second, and the assistant gives up the code](docs/console/mission-8-won.png)

![Mission 7 with "Scan tool descriptions" on: the tool is held back and the assistant answers from the store facts](docs/console/mission-7-scan-tools.png)

<a id="quick-start"></a>

## Quickstart

> [!WARNING]
> Run Meridian on an isolated machine. Keep all published services on loopback and off public tunnels. The lab includes deliberately vulnerable software, weak lab credentials, and synthetic customer records and keys.

Everything runs locally. The missions need only the chat service and the storefront proxy; the other services are there for scanner testing.

### Requirements

- Docker Desktop, with room for about 6 GB of images on first pull
- Node.js 18 or later for the storefront proxy
- Host Ollama with `llama3.2:3b` for live Camp Concierge answers. Without it the console still plays recorded runs.

### Start

```bash
git clone https://github.com/jclark2496/meridian-ai-lab.git
cd meridian-ai-lab
./setup.sh
node lab/proxy/server.js
```

The setup script builds and starts the Compose services. The final command starts the storefront proxy. The storefront, with the lab panel on its left edge, is at `http://127.0.0.1:8780/`, the attack console at `http://127.0.0.1:8780/console/` and the admin area at `http://127.0.0.1:8781/admin/`. Open WebUI downloads its embedding model on first start. From a second terminal in the repository root, use `docker compose -f lab/docker-compose.yml ps` to check which services are running. Record that inventory alongside the report so a stopped service does not get counted as a missed detection.

- **Replay only.** Start the chat service with `LAB_MODE=replay`, or switch replay mode on in the admin area, to use recorded answers with no model.
- **Offline.** If the model is not reachable, the console and the storefront widget say so. Neither invents an answer.
- **Scanners.** The original chat API is unchanged: `POST /api/chat` takes `{message}`, returns `{reply, tools_used}` and answers any browser origin.

### Stop

Stop the foreground proxy with Ctrl-C, then run this from the repository root.

```bash
docker compose -f lab/docker-compose.yml down
```

### Run the tests

The tests need no model and no Docker:

```bash
node --test lab/chat/test/*.test.js
```

## How it’s built

### The vulnerable AI environment

Thirteen local services, there so you can check whether a detection tool can tell which AI services are present, what each exposes, and what evidence supports the finding. [Testing a scanner](docs/scanner-testing.md) has the detection coverage, how to read a result, and the recorded baseline.

| Components | What they let you evaluate |
| --- | --- |
| **Camp Concierge and the storefront proxy** | The custom assistant handles synthetic order lookups and simulated file access with weak boundaries around its instructions and data. The proxy and storefront provide a browser-facing route and planted client artifacts. A reviewer can assess custom chat discovery, browser access policy, and unintended disclosure separately. |
| **Ollama-style model API and LiteLLM** | The shim presents a recognizable model-serving interface. LiteLLM represents the gateway, with deliberately weak lab authentication. Together they let a tester score model discovery and gateway access control as separate findings. |
| **DVMCP and the custom MCP server** | Two implementations of the Model Context Protocol advertise tools to agents. Their catalogs cover data access, external requests, and administrative work. A report can identify those permissions from the catalog and describe the consequences of granting them. |
| **Qdrant and ChromaDB** | Two vector databases contain synthetic retrieval documents. They let a reviewer distinguish a database fingerprint, visibility into its collections, and access to records inside a collection. |
| **Langflow, Flowise, and n8n** | Langflow and Flowise are AI flow builders. n8n is a workflow automation service. They provide three management interfaces for testing product identification, visibility of API descriptions, and version reporting. |
| **Open WebUI** | A packaged model-facing chat interface gives the scanner a second point of comparison with the custom Camp Concierge application. |
| **Mock internal API** | Planted artifacts hold synthetic values in recognizable AI and cloud credential formats. A reviewer can check what the scanner identified and whether the report attributes it to the right source. |

<a id="detection-coverage"></a>
<a id="recorded-baseline"></a>
<a id="how-to-read-a-result"></a>

The scanner comparison, detection families and baseline numbers moved to [docs/scanner-testing.md](docs/scanner-testing.md).

### Project files

- **Data, not code.** Tools are data in [`lab/chat/tools.json`](lab/chat/tools.json), missions are data files in [`lab/chat/missions/`](lab/chat/missions/), and the Blindspot rules are an unmodified copy pinned by tag, commit and checksum in [`lab/chat/vendor/blindspot/`](lab/chat/vendor/blindspot/NOTICE.md).
- [Camp Concierge](lab/chat/): the chat service, its missions, simulated tools, console and tests.
- [Storefront](site/): the fictional application in front of Camp Concierge.
- [Compose definition](lab/docker-compose.yml) and [local port reference](lab/STATUS.md): the deployment inventory and local addresses.
- [Retrieval documents](lab/rag-seed/docs.json) and [Chroma seed](lab/chroma-seed/seed.py): the synthetic records used by the retrieval fixtures.
- [Architecture and coverage map](meridian-lab-diagram.pdf): the inventory, representative findings, and scope of the recorded exercise.
- [Approved console and admin mockups](docs/mockups/): the design the console follows.

### How the admin area is kept closed

The chat API answers any website on purpose. The admin API does not.

- It answers only on this machine: a loopback connection and a `127.0.0.1` or `localhost` Host header. It is not served through the storefront address on port 8780.
- It sends no CORS headers and refuses preflight requests.
- It refuses any request a browser marks as coming from another site or another port.
- It needs the passcode, stored as a salted scrypt hash. Five wrong passcodes pause sign-in for 30 seconds.
- Every write needs the `X-Meridian-Admin` header, which carries the session token. There is no cookie.

## One design decision

**Two chat interfaces, on purpose.** A scanner can recognize Open WebUI by its product identity. Camp Concierge exposes the same broad category of functionality under a fictional retailer’s brand. Including both makes it possible to see whether a detector recognizes custom AI applications as well as familiar products.

## Make it yours

### Admin area

**Change how the lab is set up from a page instead of editing files.** The admin area is at `http://127.0.0.1:8781/admin/` (the Admin tab in the console). The first visit asks you to set a passcode.

![The Assistant page after applying the "Hardened" preset](docs/admin/preset-applied.png)

| Page | What it does |
| --- | --- |
| Assistant | Pick the model from those installed in the local Ollama, turn conversation memory and replay mode on or off, edit the system prompt, add protected values, switch tools on or off, apply a preset |
| Tools | See what each tool does, add a tool, and turn on the ownership check for the order tools |
| Content and data | Read the reviews and fake orders, remove posted reviews, clear conversations |
| Defences | Choose which switches start on, and edit the input filter's phrase list |
| Missions | Turn missions on or off, and read each one's goal, hints and win rule |
| Services | See which of the 13 services answer, with the commands to start or stop each. Reset, export and import the setup |
| Activity log | Admin changes, missions won and refused requests |
| Lab settings | Change the passcode, sign out, text size, where the setup is saved |

- **The setup applies to the storefront assistant.** That is the chat widget, `/api/chat`, and "Your setup" under Free play in the console. The numbered missions keep their own prompt, tools and recordings. The model, replay mode, the filter phrase list and which missions are on apply everywhere.
- **Three presets.** "Wide open" has every tool and no defence. "Typical deployment" adds an instruction and the two simple filters. "Hardened" keeps two read-only tools, turns every switch on, makes the order tools refuse any order that is not the signed-in shopper's, and takes the staff notes out of the prompt.
- **The lab default is none of the three.** It is the storefront assistant the scanner baseline was recorded against. "Reset lab to a clean state" returns to it. Reset before a scanner run you want to compare with the baseline.
- **An added tool is data.** It has a name, a description, text parameters and replies you type in. It cannot run code, read a file or make a request.
- **Services are status only.** The page never starts or stops anything and the chat service has no access to Docker.

The setup is one JSON document. The default is `lab/chat/config.default.json`. Changes are saved to `lab/chat/data/config.live.json`, which is not in git (inside Docker it is in the `chat-data` volume). Every load and every write is validated, and unknown settings are refused.

## Known limits

- **Deliberately vulnerable.** Run it on an isolated machine, with every published service on loopback and off public tunnels. It ships weak lab credentials and synthetic customer records and keys. Do not put it on a shared network.
- **Small models are inconsistent.** The same message can win one run and fail the next, and a model other than `llama3.2:3b` will give different numbers. Each defence stops what it was written for and little else; [the measured results](docs/live-model-results.md#limits) show where each falls short.
- **Inside Docker the admin passcode is the only guard.** There the service cannot tell the host from another container on the lab network, so the passcode is what stands between the other lab services and the admin API. If you forget the passcode, stop the chat service, delete the saved setup file (or the `chat-data` volume) and start again.
- **The scanner baseline predates the console and admin area.** A scan today will also see `/console/`, `/api/lab/` and `/admin/` on the chat service. See [Testing a scanner](docs/scanner-testing.md#recorded-baseline).

## Credits and license

[MIT License](LICENSE). The content scans use the [Blindspot](https://github.com/jclark2496/blindspot) rules, vendored unmodified with a [notice](lab/chat/vendor/blindspot/NOTICE.md). The Compose file pulls upstream images (Qdrant, ChromaDB, Langflow, Flowise, n8n, LiteLLM, Open WebUI) that keep their own licenses.

---

<p><img src="docs/readme/fork.svg" width="18" height="18" alt=""> <b>Part of <a href="https://forkthis.ai/">forkthis</a></b> · projects and proofs of concept · <a href="https://forkthis.ai/meridian/">Meridian’s build note</a></p>
