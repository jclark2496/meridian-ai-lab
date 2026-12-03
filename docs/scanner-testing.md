# Testing a scanner against Meridian

[Back to the README](../README.md)

Can a detection tool tell you which AI services are present, what each exposes, and what evidence supports the finding? The README lists the [13 components](../README.md#the-vulnerable-ai-environment). This page covers what the recorded scan found and how to score a result.

Reset the lab before a run you want to compare with the baseline: "Reset lab to a clean state" in the admin area. From the repository root, `docker compose -f lab/docker-compose.yml ps` shows which services are running. Record that inventory alongside the report so a stopped service does not get counted as a missed detection.

## Detection coverage

The diagram records seven detection families. These are examples of the evidence the documented scan reported.

| Detection family | Example from Meridian |
| --- | --- |
| Exposed AI products | The report identified Open WebUI, both flow builders, and the model-serving interface. |
| Weak or default credentials | The report recorded acceptance of a lab credential at the LiteLLM gateway. |
| Agent tool exposure | Both MCP servers exposed tool inventories. Reported tool descriptions included privileged capabilities. |
| Retrieval data exposure | The Qdrant finding identified the service. The ChromaDB finding specifically identified an open collections API. |
| Custom AI endpoints | The scanner found chat wiring in the Camp Concierge client and AI routes in API descriptions. |
| Leaked AI and cloud keys | The report identified synthetic key material in the mock API and artifacts served by the storefront. |
| AI API hygiene | The custom chatbot API allowed requests from any browser origin through its CORS policy. |

## How to read a result

Take the two retrieval findings. **Qdrant was identified. ChromaDB exposed a collections interface.** Credit both for discovery, and credit ChromaDB for the additional evidence about collection access. If the report makes a stronger claim about exposed customer records, look for evidence of a synthetic record before scoring it. The same principle applies to an MCP finding. Seeing an advertised tool establishes that a client can discover it. Execution is a separate question.

## Recorded baseline

| Comparison in the checked-in diagram | Reported findings |
| --- | ---: |
| Upstream scanner baseline | 5 |
| Compared scanner run | 55 |
| Critical / high findings in the compared run | 8 / 18 |

Those numbers describe one [recorded scanner comparison](../meridian-lab-diagram.pdf) across 13 components. Several findings can describe different properties of the same component. The recorded exercise measured external exposure and did not perform interactive prompt injection, invoke agent tools, exploit CVEs, or validate keys with providers. It was recorded before the attack console and the admin area existed, so a scan today will also see `/console/`, `/api/lab/` and `/admin/` on the chat service. Use "Reset lab to a clean state" in the admin area before a run you want to compare with it.

[Open the two-page architecture and coverage diagram (PDF)](../meridian-lab-diagram.pdf)
