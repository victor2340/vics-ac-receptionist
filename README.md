# AI Receptionist (work in progress)

Missed-call text-back for HVAC companies. If the business misses a call, the server texts the caller back and an AI receptionist (OpenAI) chats with them over SMS to get their name, what's wrong, and where they are. The lead goes into a Google Sheet and the owner gets a text.

Still in progress: it works in testing, but it isn't live yet. I'm waiting on A2P 10DLC registration and then deploying to Render.

Built with Node/Express, Twilio, the OpenAI API and the Google Sheets API.

## Running it

```
npm install
npm start
```

You need a `.env` with your OpenAI and Twilio keys, `TWILIO_PHONE_NUMBER`, `OWNER_PHONE_NUMBER` and `GOOGLE_SHEETS_ID`, plus a Google service account key saved as `credentials.json`. Point the Twilio number's webhooks at `/voice` and `/sms`.

## To do
- A2P registration
- Deploy
- Test with a few real HVAC shops
- Support more than one business
