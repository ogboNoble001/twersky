<div align="center">

<img src="./assets/twersky-banner.jpg" alt="Twersky Banner" width="320" />

# Twersky

**An agentic WhatsApp academic deadline & reminder assistant.**

![JavaScript](https://img.shields.io/badge/JavaScript-ES2022-F7DF1E?style=for-the-badge&logo=javascript&logoColor=000000)
![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.19-000000?style=for-the-badge&logo=express&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)
![Google Gemini](https://img.shields.io/badge/Gemini-LLM-4285F4?style=for-the-badge&logo=googlegemini&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-Fallback-F55036?style=for-the-badge)
![WAHA](https://img.shields.io/badge/WAHA-WhatsApp%20API-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)

</div>

---

## Overview

**Twersky** runs on a dedicated WhatsApp line via [WAHA](https://waha.devlike.pro/), silently monitors selected class/project groups, filters out casual chatter, resolves multi-message announcements and follow-up clarifications, tracks standalone deadlines, and delivers flexible reminders until work is marked done.

Instead of hardcoding brittle message rules, Twersky separates **deterministic execution** (Gateway checks, database writes, and cron scheduling) from **agentic reasoning** (an Orchestration Engine that dynamically loads `SKILL.md` tool contracts and maintains persistent Conversation State across independent webhook events).

---

## Architecture

```mermaid
flowchart LR
    WA["WhatsApp Groups & DMs"] --> WAHA["WAHA API"]
    WAHA -->|"POST /webhooks/whatsapp"| GW["Deterministic Gateway"]
    GW -->|"Monitored & Authorized?"| CR["Context & Relevance (Last 10 Msgs)"]
    GW -->|"Save Context"| DB[("Supabase PostgreSQL")]
    CR -->|"Relevant"| ORCH["Agentic Orchestrator (Reads SKILL.md + Conversation State)"]
    ORCH --> T1["Monitored Sources"]
    ORCH --> T2["Admin Authorization"]
    ORCH --> T3["Deadlines (Flat Model)"]
    ORCH --> T4["Unified Reminders"]
    T1 & T2 & T3 & T4 --> DB
    SCHED["24/7 Cron Scheduler"] -->|"Due Reminders"| WAHA
```

### Core Subsystems

1. **Deterministic WhatsApp Gateway** (`src/routes/webhook.js`, `src/utils/helpers.js`)
   * Normalizes WAHA payloads across `@c.us`, `@lid`, `participantAlt`, and `remoteJidAlt`.
   * Verifies monitored groups and sender authorization deterministically before invoking any LLM.
   * Always saves monitored group messages to `raw_messages` and `conversation_state.rolling_history` (so regular members' messages remain available as context without triggering actions).

2. **Context & Relevance Analysis** (`src/services/contextRelevance.js`)
   * Pulls the last 10 messages from `raw_messages` for surrounding context.
   * Filters out jokes and casual chatter so non-academic messages are marked `ignored` with zero notification noise.

3. **Agentic Orchestration Engine** (`src/services/agentOrchestrator.js`, `src/services/skillLoader.js`)
   * Dynamically loads all four `SKILL.md` contracts (`src/skills/*/SKILL.md`) before planning.
   * Verifies `source_quote` verbatim against incoming messages so deadlines cannot be hallucinated.
   * Logs structured `[Orchestrator] [Reasoning]` traces (`thought`, `tool_calls`, and errors) and guards against false-success alerts if a tool fails.

4. **Conversation State — Option C Reconciliation** (`src/services/conversationState.js`)
   * Persists `rolling_history`, `extracted_facts`, `unresolved_items`, `message_relationships`, and `processing_history` in Supabase.
   * When an announcement is ambiguous (e.g., *"GET manual submission will be Friday"* without naming the course), it holds the item in `unresolved_items` rather than guessing, then reconciles it cleanly when a clarification arrives.

5. **24/7 Background Scheduler** (`src/services/reminderScheduler.js`)
   * Runs via `node-cron` without waking the LLM.
   * Executes `interval`, `fixed_times`, `relative_offset`, and `one_shot` reminders, respects `snoozed_until` and `max_runs`, and automatically stops linked reminders when a deadline is marked `done`.

---

## Functional Tools (`SKILL.md` Contracts)

| Tool | Module | Responsibility |
| :--- | :--- | :--- |
| **Monitored Sources** | `src/tools/monitoredSources.js` | Discover WhatsApp groups, add/remove/list monitored groups, and auto-seed group admins. |
| **Admin Authorization** | `src/tools/adminAuthorization.js` | Group-specific sender permissions (WhatsApp group admins authorized by default, plus explicit `grant_member` / `revoke_member`). |
| **Deadlines** | `src/tools/deadlines.js` | Flat, standalone deadline records (`assignment`, `exam`, `report`, `lab`, etc.) with `due_at` shift propagation to linked reminders. |
| **Unified Reminders** | `src/tools/reminders.js` | Single configurable reminder engine supporting intervals, fixed daily times, relative offsets before due dates, and standalone reminders. |

---

## Tech Stack

* **Runtime:** Node.js, Express
* **Database:** PostgreSQL via Supabase (`@supabase/supabase-js`)
* **LLM:** Google Gemini (`@google/genai`, `@google/generative-ai`) with key rotation + Groq (`groq-sdk`) fallback
* **WhatsApp Integration:** WAHA (`axios`)
* **Scheduling:** `node-cron`

---

## Getting Started

### 1. Install Dependencies

```bash
npm install
```

### 2. Environment Variables

Create a `.env` file in the project root:

```env
PORT=4000
NODE_ENV=production

USER_PHONE_NUMBER=your_whatsapp_phone_number

WAHA_API_URL=https://your-waha-instance.example.com
WAHA_API_KEY=your_waha_api_key
WAHA_SESSION=default

SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_KEY=your_supabase_service_role_key
SUPABASE_ANON_KEY=your_supabase_anon_key

GEMINI_API_KEY=your_gemini_api_key
GEMINI_API_KEYS=key1,key2
GROQ_API_KEY=your_groq_api_key
```

### 3. Database Migration

Run [`docs/architecture/phase1_schema.sql`](docs/architecture/phase1_schema.sql) in your Supabase SQL Editor. It is idempotent and sets up `monitored_chats`, `raw_messages`, `group_authorizations`, `deadlines`, `reminders`, `conversation_state`, indexes, triggers, and `service_role` RLS policies.

### 4. Run the Server

```bash
npm start
```

The service exposes:
* `GET /health` — Health check endpoint
* `POST /webhooks/whatsapp` — WAHA webhook receiver

---

## Verification & Testing

Integration tests run against live Supabase with clean test-row teardown:

```bash
node tests/phase2_gateway_auth.test.js
node tests/phase3_deadlines_reminders.test.js
node tests/phase4_e2e_orchestrator.test.js
```

To run a full multi-turn simulation using real LLM calls and live Supabase (with WAHA outbound calls stubbed locally):

```bash
node scripts/live_simulation.js
```

---

## Project Structure

```text
twersky/
├── assets/                     # Repository media assets
├── docs/architecture/          # Phase 1 SQL migration & skill contracts
├── scripts/                    # Utility & live simulation scripts
├── src/
│   ├── db/                     # Supabase client
│   ├── routes/                 # Express webhook router
│   ├── services/               # Orchestrator, LLM, WAHA, Scheduler, State, Relevance
│   ├── skills/                 # Dynamic SKILL.md definitions for each tool
│   ├── tools/                  # Deterministic tool implementations
│   ├── utils/                  # Phone normalization & quote verification
│   └── server.js               # Express entry point
└── tests/                      # Phase 2, 3, and 4 integration suites
```
