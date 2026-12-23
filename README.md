# AI Receptionist for HVAC Businesses

> 🚧 **Status: in progress.** The core system works end to end in testing. It is not live with customers yet: A2P 10DLC SMS registration and production deployment are still pending.

An AI-powered **missed-call text-back** service for small home-service businesses, starting with HVAC.

When a business misses a call, the server automatically texts the caller back. An AI receptionist then chats with them over SMS, collects their **name, HVAC issue, and location**, saves the lead to a Google Sheet, and texts the business owner an alert so they can call back quickly.

Missed calls are lost jobs. For HVAC companies a single job can be worth hundreds or thousands of dollars, and customers with no heat or no AC usually call the next company on the list. This project aims to catch those leads automatically, 24/7.

## How it works

```
Customer calls → no answer
        │
        ▼
Twilio ──► POST /voice ──► plays a short voice message + texts the caller
        │
Customer texts back
        ▼
Twilio ──► POST /sms ──► OpenAI (gpt-4o-mini) replies as the receptionist
                              │
               once name + issue + location are collected
                              ▼
                 save_lead tool ──► Google Sheets (Leads)
                                └─► SMS alert to the business owner
```

## Features

- **Missed-call text-back:** callers get a text within seconds of a missed call.
- **Conversational AI intake:** a two-way SMS chat that collects the customer's name, the HVAC issue, and their city or zip code without repeating questions.
- **Guardrails:** the AI only answers from approved company facts (hours, service area, pricing), refuses off-topic questions, and flags unknown technical questions for a technician instead of guessing.
- **Structured lead capture:** OpenAI function calling (`save_lead`) pulls the lead details out of the chat.
- **Google Sheets storage:** leads are appended to a sheet the owner can open from anywhere.
- **Owner SMS alerts:** the owner is texted every new lead.
- **Conversation memory that survives restarts:** chats are backed up to a "Conversations" tab and restored automatically, so a server restart doesn't make the bot forget a customer mid-conversation.
- **Configurable privacy:** old chat backups are deleted automatically after a retention period set by the business owner (default 24 hours). Leads are never deleted.
- **Webhook security:** every request is checked for a valid Twilio signature, so forged requests are rejected (HTTP 403) and can't run up API costs.
- **Per-customer request queueing:** messages from the same person are handled in order, and Sheets reads and writes are serialized so a cleanup can't overwrite the wrong customer's row.

## Tech stack

- **Node.js + Express**: web server and webhooks
- **Twilio**: phone number, voice, and SMS
- **OpenAI API** (`gpt-4o-mini`): conversational AI and function calling
- **Google Sheets API** (service account): lead and conversation storage
- **Render**: planned cloud hosting

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Create a Google Cloud service account with the Sheets API enabled. Save its key as `credentials.json` in the project folder and share your Google Sheet with the service account's email as an Editor.
3. Create a `.env` file:
   ```env
   OPENAI_API_KEY=...
   TWILIO_ACCOUNT_SID=...
   TWILIO_AUTH_TOKEN=...
   TWILIO_PHONE_NUMBER=+1...
   OWNER_PHONE_NUMBER=+1...
   GOOGLE_SHEETS_ID=...

   # Optional
   BUSINESS_NAME=Vics AC
   CALLBACK_DISPLAY=(708) 555-0199
   GOOGLE_SHEETS_TAB=Sheet1
   CONVO_RETENTION_HOURS=24      # 0 = keep chat backups forever
   VALIDATE_TWILIO=true          # set to false ONLY for local testing
   PORT=3000
   ```
4. Start the server:
   ```bash
   npm start
   ```
5. In the Twilio console, point your number's voice webhook at `https://<your-host>/voice` and its messaging webhook at `https://<your-host>/sms`.

`.env`, `credentials.json`, and `leads.json` are gitignored. Never commit them.

The Leads sheet columns are, in order: **Timestamp | Contact | Name | Issue | Location | Notes**.

## Roadmap

- [x] Missed-call text-back and AI SMS intake
- [x] Persistent lead storage (Google Sheets)
- [x] Twilio webhook signature validation
- [x] Conversation memory that survives restarts, with configurable retention
- [ ] A2P 10DLC registration (required for US business texting)
- [ ] Production deployment on Render
- [ ] Pilot with real local HVAC businesses
- [ ] Multi-tenant support (one server for many businesses, routed by the dialed number)

## About

Built by a computer science student as a real-world project in backend development, API integration, and applied AI.
