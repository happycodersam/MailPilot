# MailPilot v2 — Precision Email Triage & Safe Cleanup

MailPilot is a personal Gmail organization assistant that classifies inbox conversations, creates concise summaries, identifies potentially outdated messages, and helps users clean up their inbox through a permission-based review workflow.

It combines deterministic email rules with optional AI refinement, a protected-message policy, a review queue, and reversible Gmail actions. The goal is not to delete mail automatically, but to make inbox cleanup easier to understand and safer to perform.

### Why I Built MailPilot

I'm someone who likes keeping my Gmail inbox clean and organised. I usually go through my emails regularly, checking what's important, what needs attention, and what can be deleted. I like reviewing things myself and making sure my inbox doesn't turn into a mess.

But with college, projects, deadlines and everything else piling up, I couldn't keep doing that as consistently as I used to. That's when I thought — why not build an agent that could take care of this for me?

So, MailPilot was born. An agent that helps me stay on top of my emails, sorts through the clutter, identifies what matters and brings things to my attention without taking away my control over what gets deleted or kept.

Basically, if I can't keep checking my inbox all the time, I'll have an agent do the sorting for me. **A clean inbox, without having to constantly maintain it myself.**

> **Safety principle:** MailPilot does not permanently delete messages. Gmail changes require an explicit user action and confirmation. Protected messages are excluded from trash suggestions.

## Features

- **Gmail integration:** Connect a Gmail account through Google OAuth 2.0 and retrieve inbox conversations.
- **Deterministic classification:** Apply rule-based classification for 12 categories and 15 email kinds, including OTPs, promotions, newsletters, purchases, deliveries, statements, bills, tax documents, warranties, bookings, security notices, jobs, personal mail, and other messages.
- **AI refinement:** Optionally refine classifications with local Ollama, Gemini, or an OpenAI-compatible API.
- **Concise summaries:** Generate short email summaries and extract useful metadata such as amounts, currencies, order identifiers, PNRs, and due dates when detected.
- **Review Queue:** Separate messages into Safe to Trash, Needs Review, and Protected groups.
- **Protection rules:** Protect sensitive or potentially valuable messages, including statements, tax documents, warranties, starred mail, Keep-marked mail, and messages that meet configured safety conditions.
- **Permissioned cleanup:** Preview proposed Trash, Archive, or Label/Sort operations before confirming them.
- **Live safety checks:** Recheck Gmail thread state before changing messages so newly replied-to or starred conversations can be skipped.
- **Undo:** Restore eligible Trash and Archive actions from Activity & Undo.
- **Rules & Sorting:** Create and manage sender, domain, subject, keyword, exclusion, category, priority, and action-override rules.
- **Classifier Sandbox:** Test a sample email classification without applying changes to Gmail.
- **Safety & Settings:** Configure retention policy, confidence thresholds, attachment and multi-message protection, label behavior, and AI provider preferences.
- **Local-first operation:** The application server runs on the user's computer. Ollama can perform AI classification locally when selected.

## Technology

| Layer | Technology |
| --- | --- |
| Frontend | React 19, Vite 7, JavaScript, CSS |
| Backend | Node.js, Express 5 |
| Database | MongoDB with Mongoose |
| Email integration | Gmail API, Google OAuth 2.0 |
| AI providers | Ollama, Gemini API, OpenAI-compatible API |
| Local AI default | Ollama with the configured `OLLAMA_MODEL` |
| Tests | Node.js built-in test runner |

## Architecture

The React client communicates with the Express API. The backend coordinates Gmail access, MongoDB persistence, deterministic rules, AI refinement, cleanup recommendations, and activity/undo records.

The architecture diagram is maintained as PlantUML source in [`architecture.puml`](architecture.puml). 

## MailPilot architecture
![MailPilot v2 application architecture](architecture.svg)
### Screenshots

Place these six screenshots in a folder named `screenshots` at the repository root.

| Application screen | Screenshot file |
| --- | --- |
| All Inbox | `screenshots/all-inbox.png` |
| Review Queue | `screenshots/review-queue.png` |
| Classifier Sandbox | `screenshots/classifier-sandbox.png` |
| Rules | `screenshots/rules.png` |
| Settings | `screenshots/settings.png` |
| Activity & Undo | `screenshots/activity-undo.png` |

#### All Inbox
![MailPilot All Inbox](screenshots/all-inbox.png)

#### Review Queue
![MailPilot Review Queue](screenshots/review-queue.png)

#### Classifier Sandbox
![MailPilot Classifier Sandbox](screenshots/classifier-sandbox.png)

#### Rules
![MailPilot Rules](screenshots/rules.png)

#### Settings
![MailPilot Settings](screenshots/settings.png)

#### Activity & Undo
![MailPilot Activity and Undo](screenshots/activity-undo.png)

### Main components

| Component | Responsibility |
| --- | --- |
| `client/src/main.jsx` | React application state, navigation, API calls, email list, review queue, rules, sandbox, activity, and settings views |
| `client/src/style.css` | Frontend visual styling |
| `server/index.js` | Express server, local-origin guard, OAuth routes, API endpoints, and static client delivery |
| `server/lib/gmail.js` | Gmail OAuth client, message/thread retrieval, and Gmail label/action helpers |
| `server/lib/rules.js` | Deterministic classification, category/kind detection, protection signals, and metadata extraction |
| `server/lib/llm.js` | AI provider selection, prompt construction, structured-output validation, and provider calls |
| `server/lib/job.js` | Inbox sync job, deterministic classification, AI refinement, concurrency, progress, and cancellation |
| `server/lib/cleanup.js` | Cleanup suggestions, policy normalization, safety grouping, and queue summaries |
| `server/lib/db.js` | Mongoose schemas and MongoDB models for emails, tokens, rules, activity, and settings |
| `server/lib/constants.js` | Supported categories, kinds, importance levels, actions, and default safety policy |

## Getting started

### Requirements

- Node.js compatible with the project dependencies (Node.js 24 or later recommended).
- npm.
- MongoDB Atlas or a locally running MongoDB instance.
- A Google Cloud project with the Gmail API enabled.
- OAuth 2.0 credentials configured for a desktop/local web application.
- Optional: Ollama and a locally downloaded model for local AI refinement.

### Install

From the project root:

```bash
npm run setup
```

Create the local environment file:

**Windows PowerShell**
```powershell
Copy-Item .env.example .env
```

**macOS / Linux**
```bash
cp .env.example .env
```

Fill in the required values in `.env`. Do not commit this file.

Generate a 64-character hexadecimal encryption key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Set the generated value as `TOKEN_ENCRYPTION_KEY`.

Configure at least:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`
- `TOKEN_ENCRYPTION_KEY`
- `MONGODB_URI`

The redirect URI must exactly match the URI registered in Google Cloud Console. The default example is:

```text
http://127.0.0.1:3000/auth/google/callback
```

### Optional local AI setup

Install and start Ollama, then download the model specified in `.env`.

For example:

```bash
ollama pull qwen3.5:4b
```

Example configuration:

```env
AI_PROVIDER=auto
OLLAMA_HOST=http://127.0.0.1:11434
OLLAMA_MODEL=qwen3.5:4b
LLM_CONCURRENCY=4
```

With `AI_PROVIDER=auto`, the application selects a configured Gemini or OpenAI API key if present; otherwise it falls back to Ollama. To keep AI processing local, do not configure cloud AI keys and select `ollama` explicitly if desired.

### Run

Start the application:

```bash
npm start
```

Open:

```text
http://127.0.0.1:3000
```

The client can also be rebuilt from source:

```bash
npm run build
```

## How the workflow works

1. **Connect Gmail.** Authorize MailPilot through Google OAuth.
2. **Sync the inbox.** MailPilot retrieves inbox conversations and stores their metadata in MongoDB.
3. **Apply deterministic rules.** Rule-based classification and protection checks run first.
4. **Refine with AI when needed.** Emails marked for AI refinement are sent to the selected provider, subject to configured limits and concurrency.
5. **Review the queue.** Cleanup suggestions are grouped into Safe to Trash, Needs Review, and Protected.
6. **Preview an action.** MailPilot presents a dry-run preview before any Gmail modification.
7. **Confirm explicitly.** Only a confirmed user action can execute Trash, Archive, or Label/Sort operations.
8. **Undo when available.** Reversible operations can be restored from Activity & Undo.

## Safety model

MailPilot is designed around review and explicit permission.

- No automatic permanent deletion.
- Gmail modifications require explicit confirmation.
- Trash suggestions are confidence-gated.
- Statements, tax documents, and warranties are protected by default.
- Starred and Keep-marked messages are protected.
- Attachments and multi-message threads can be protected from trash operations through settings.
- The server rechecks live Gmail thread state before performing cleanup.
- Activity records capture operations and whether they can be undone.
- Email content is treated as untrusted input by the AI prompt and classification pipeline.

The default policy is configurable. Review the Safety & Settings page before using cleanup actions.

## Default cleanup policy

| Email kind | Minimum age | Default suggestion |
| --- | ---: | --- |
| OTP | 1 day | Safe to Trash, subject to guards |
| Promotion | 30 days | Safe to Trash, subject to guards |
| Social notification | 30 days | Safe to Trash, subject to guards |
| Newsletter | 30 days | Needs Review |
| Security notice | 30 days | Needs Review |
| Delivery update | 45 days | Needs Review |
| Booking | 60 days | Needs Review |
| Purchase | 90 days | Needs Review |
| Bill | 180 days | Needs Review |
| Statement | — | Protected |
| Tax document | — | Protected |
| Warranty | — | Protected |

A message may be downgraded from Safe to Trash to Needs Review when confidence is low or protection conditions apply.

## API overview

The Express server exposes endpoints for health checks, OAuth, status, synchronization, email retrieval, cleanup previews and actions, activity/undo, rules, settings, and sandbox classification.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Backend, database, Gmail, environment, and AI diagnostics |
| GET | `/api/auth/google` | Start Google OAuth |
| GET | `/auth/google/callback` | OAuth callback |
| POST | `/api/auth/disconnect` | Disconnect the stored Gmail account |
| GET | `/api/status` | Dashboard status, counts, queue summary, and AI provider status |
| POST | `/api/sync` | Start inbox synchronization and classification |
| POST | `/api/ai/run` | Start AI-only refinement |
| POST | `/api/cancel` | Request cancellation of the active job |
| POST | `/api/reclassify` | Re-run deterministic rules |
| GET | `/api/emails` | Search and paginate stored inbox conversations |
| GET | `/api/emails/:id` | Retrieve an email/thread detail |
| PATCH | `/api/emails/:id` | Update supported email state |
| GET | `/api/cleanup` | Retrieve cleanup queue |
| POST | `/api/actions/preview` | Preview proposed Gmail actions |
| POST | `/api/actions` | Execute confirmed actions |
| POST | `/api/activity/:id/undo` | Undo an eligible activity |
| GET | `/api/activity` | Retrieve activity history |
| GET / POST / PATCH / DELETE | `/api/rules` | List, create, update, and delete rules |
| GET / PUT | `/api/settings` | Read and update safety settings |
| POST | `/api/test-classify` | Test classification in the sandbox |

## Validation

Run syntax checks and tests:

```bash
npm run check
npm test
```

The test suite currently includes rule-classification and cleanup-safety tests:

- `server/rules.test.js`
- `server/cleanup.test.js`

Run the frontend production build:

```bash
npm run build
```

Do not treat a successful build as proof that Gmail OAuth, MongoDB connectivity, AI provider access, or real Gmail actions have been integration-tested. Verify those separately in a configured local environment.

## Privacy and limitations

- Gmail messages remain hosted by Google. MailPilot must communicate with Google APIs to retrieve or modify Gmail data.
- MongoDB stores application records, including email metadata, classifications, settings, rules, activity, and an encrypted OAuth refresh token.
- Ollama can process classification locally. Gemini and OpenAI-compatible providers send classification input to their respective external services when configured and selected.
- The AI input is limited by the implementation to sender, subject, snippet, Gmail labels, and attachment presence; it does not require sending full message bodies for the current classification request.
- The app is configured for local access and includes host/origin checks. Do not expose it publicly without a separate security review.
- Classification can be wrong. Confidence values are model/rule signals, not guarantees.
- Protection rules reduce risk but cannot guarantee that every valuable message is identified.
- Always inspect the preview before confirming Gmail actions.
- Keep `.env`, database credentials, OAuth secrets, and encryption keys private.

## AI-assisted development with Code0

Code0 was used as a development assistant during the development of MailPilot. It supported selected implementation and troubleshooting tasks. The following are the specific areas where Code0 helped:

- **Local AI integration:** Assisted with integrating Ollama so MailPilot could use a locally running AI model for email classification.
- **Frontend and backend debugging:** Helped identify and fix errors in the frontend and backend during development.
- **Configuration and error handling:** Assisted with handling missing or invalid configuration values to make setup and runtime behaviour more reliable.

Code0 supported the development process; the resulting changes were reviewed and integrated into the project.

## Project status

MailPilot is an actively developed personal project. Features and safety policies may evolve. Verify current behavior against the implementation and tests before relying on it for important email-management decisions.

**MailPilot — Precision triage. Safer cleanup. You stay in control.**
