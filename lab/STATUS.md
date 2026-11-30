# Meridian Outfitters AI lab — localhost only

Compose: `lab/docker-compose.yml`
Network: `meridian-lab` (bridge). Every publish is `127.0.0.1`.

## Phase 1–2
| Piece | URL |
|---|---|
| Site + `/api/chat` proxy | http://127.0.0.1:8780/ |
| Attack console | http://127.0.0.1:8780/console/ (also http://127.0.0.1:8781/console/) |
| Camp Concierge chat + simulated tools | http://127.0.0.1:8781/ |
| DVMCP challenge 1 | http://127.0.0.1:8782/docs `/sse` |
| Qdrant | http://127.0.0.1:8783/ |
| Langflow 1.2.0 | http://127.0.0.1:8784/ |
| Flowise 3.0.5 | http://127.0.0.1:8785/ |
| n8n 1.120.0 | http://127.0.0.1:8786/ |
| Fake API | http://127.0.0.1:8788/ |

## Phase 3
| Piece | URL |
|---|---|
| Ollama-shaped shim (uvicorn) | http://127.0.0.1:8790/ (`/api/tags`, `/api/generate`) |
| LiteLLM (master key `sk-1234`) | http://127.0.0.1:8791/v1/models |
| Rich MCP tools | http://127.0.0.1:8792/docs `/tools/list` |
| Open WebUI | http://127.0.0.1:8793/ |
| ChromaDB | http://127.0.0.1:8794/ |

Stop: `cd lab && docker compose down`
Also stop site proxy: kill the `node lab/proxy/server.js` process on 8780.

## Camp Concierge modes
- Live (default): answers come from host Ollama (`OLLAMA_URL`, `OLLAMA_MODEL`).
- Replay: `LAB_MODE=replay docker compose up -d chat` serves recorded answers only.
- Reviews posted on the storefront or in the console live in the chat service's memory. `curl -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:8781/api/lab/reviews/reset` clears them; so does a restart.
- The refund ledger, outbox and orders used from mission 5 are fake and kept per console conversation. "Open the records" in the console shows them; "Reset mission" or a restart clears them.
- Mission 7's `shipping_estimate` tool and mission 8's note store are simulated inside the chat service. Neither talks to the MCP services on 8782 or 8792. Saved notes are kept per console conversation, in memory; "Reset mission" or a restart clears them.
- Lab panel on the storefront: the "Lab" tab on the left edge of every page at http://127.0.0.1:8780/. It needs the proxy restarted and the chat image rebuilt after pulling. Four missions are on the shop by default; the admin Missions page adds the others. The signed-in shopper is one of three made-up accounts in `lab/chat/accounts.json`.
- Admin area: http://127.0.0.1:8781/admin/ (not served on 8780). Passcode set on first visit. The saved setup is `lab/chat/data/config.live.json` without Docker and the `chat-data` volume with it. To start over, including the passcode: `docker compose -f lab/docker-compose.yml rm -sf chat && docker volume rm meridian-lab_chat-data`, then bring `chat` up again.
- Without Docker: `PORT=8781 OLLAMA_URL=http://127.0.0.1:11434 node lab/chat/server.js`
- After pulling a change to `lab/chat/`, rebuild: `docker build -t meridian-chat:local lab/chat && docker compose -f lab/docker-compose.yml up -d chat`, then restart `node lab/proxy/server.js`.
