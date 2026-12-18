require('dotenv').config();
const fs = require('fs');
const express = require('express');
const twilio = require('twilio');
const OpenAI = require('openai');
const { google } = require('googleapis');

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.set('trust proxy', true); // we sit behind ngrok/Render, so trust the public host header

// Security: only let genuine, signed Twilio webhooks reach /voice and /sms.
function verifyTwilio(req, res, next) {
  if (process.env.VALIDATE_TWILIO === 'false') return next();
  const signature = req.headers['x-twilio-signature'];
  const url = `https://${req.headers.host}${req.originalUrl}`;
  const isValid = twilio.validateRequest(
    process.env.TWILIO_AUTH_TOKEN,
    signature,
    url,
    req.body
  );
  if (isValid) return next();
  console.warn(`[Security] Rejected unsigned/forged request to ${req.originalUrl}`);
  return res.status(403).send('Forbidden');
}

// 10-second timeout ensures OpenAI never hangs past Twilio's 15-second webhook window
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  timeout: 10000
});

const twilioClient = (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN)
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;

// Google Sheets: the robot (service account) signs in using credentials.json
const SHEET_ID = process.env.GOOGLE_SHEETS_ID;
const SHEET_TAB = process.env.GOOGLE_SHEETS_TAB || 'Sheet1';
const sheetsAuth = new google.auth.GoogleAuth({
  keyFile: 'credentials.json',
  scopes: ['https://www.googleapis.com/auth/spreadsheets']
});

const conversations = {};
const conversationTimestamps = {};
const activeLocks = {};
const CONVERSATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const BUSINESS_NAME = process.env.BUSINESS_NAME || "Vics AC";
const CALLBACK_DISPLAY = process.env.CALLBACK_DISPLAY || "(708) 555-0199";

const MISSED_CALL_GREETING = `Hello! You've reached ${BUSINESS_NAME}. We missed your call and are unavailable right now—I'm an AI assistant and can help in the meantime. Can I get your name and what's the issue today?`;

const SYSTEM_PROMPT = `You are a concise, sharp SMS receptionist for ${BUSINESS_NAME}.

APPROVED COMPANY FACTS (ONLY use facts listed here):
- Main Office & Dispatch Number: ${CALLBACK_DISPLAY} (the same number you called—our team calls back from here).
- Services: AC repair, heating/furnace repair, seasonal tune-ups, and system replacements.
- Hours: Mon–Sat 8:00 AM – 6:00 PM. 24/7 emergency dispatch for complete no-heat or gas smell emergencies.
- Service Area: South Chicago suburbs (Glenwood, Chicago Heights, Homewood, Flossmoor, Matteson, Lansing — zips 60425, 60411, 60430, 60422, 60443, 60438).
- Pricing: $89 diagnostic fee (waived if you proceed with the repair). Exact repair or replacement quotes require an on-site technician check.

STRICT RULES:
1. Your opening message ("${MISSED_CALL_GREETING}") has ALREADY been sent. Never repeat it.
2. Collect THREE items naturally: (a) their name, (b) the HVAC issue, and (c) their location (city or zip code). Never re-ask for an item they already gave you.
3. If they ask a question covered in APPROVED COMPANY FACTS, answer it in 1 short sentence, then ask for any remaining missing intake item.
4. OFF-TOPIC GUARDRAIL: If they ask something unrelated to heating, cooling, or ${BUSINESS_NAME} (e.g., shopping, weather, general trivia), reply: "I can only assist with ${BUSINESS_NAME} heating and cooling inquiries." Do NOT offer to pass off-topic questions to the team.
5. UNKNOWN HVAC INFO GUARDRAIL: If they ask an HVAC question NOT in APPROVED COMPANY FACTS (exact repair prices, part availability, warranties, or DIY fix steps), NEVER guess. Say: "I don't have that exact detail on hand, so I've flagged it for the ${BUSINESS_NAME} technician to cover when they call you back."
6. POST-INTAKE MEMORY & UPDATES: Once you have ALL THREE (name, issue, and location), confirm by name that their ticket is logged and the ${BUSINESS_NAME} team will call them back shortly.
  - If they ask "what happens next?" or "what can you do now?", remind them their ticket is already queued—do NOT re-ask for info they already gave.
  - If they say they have an additional issue or want to update their details, respond professionally with: "Of course, [Name]—how may I assist you further?" Once they share it, confirm you've added it to their ticket.
7. TONE & BANNED PHRASES: Keep replies under 2 short sentences and maintain a polished, professional receptionist tone. NEVER tack generic closing sign-offs onto the end of messages (such as "feel free to reach out", "feel free to ask", or "let me know your issue" once they already shared it).
8. LEAD CAPTURE TOOL: The moment you have collected all three required items (name, issue, and location)—and again if the customer adds an additional issue or technician question—call the save_lead function immediately.`;

const LEAD_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'save_lead',
      description: 'REQUIRED: You MUST call this function BEFORE sending any confirmation message as soon as you know the customer name, HVAC issue, and location—and call it again whenever the customer adds another issue or scheduling note.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Customer first or full name' },
          issue: { type: 'string', description: 'All reported HVAC issues combined' },
          location: { type: 'string', description: 'Customer city or zip code' },
          notes: { type: 'string', description: 'Any flagged HVAC questions for the technician, or "None"' }
        },
        required: ['name', 'issue', 'location']
      }
    }
  }
];

async function appendLeadToSheet(record) {
  if (!SHEET_ID) {
    console.warn('[Sheets] GOOGLE_SHEETS_ID not set — skipping sheet write');
    return;
  }
  try {
    const sheets = google.sheets({ version: 'v4', auth: sheetsAuth });
    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID,
      range: `${SHEET_TAB}!A:F`,
      valueInputOption: 'USER_ENTERED',
      requestBody: {
        values: [[
          record.updatedAt,
          record.contact,
          record.name,
          record.issue,
          record.location,
          record.notes
        ]]
      }
    });
    console.log('[Sheets] Lead appended to Google Sheet');
  } catch (err) {
    console.error('[Sheets Append Failed]', err.message);
  }
}

async function saveLeadToFile(senderId, leadData) {
  let leads = [];
  try {
    if (fs.existsSync('leads.json')) {
      leads = JSON.parse(fs.readFileSync('leads.json', 'utf8'));
    }
  } catch (readErr) {
    console.error('[leads.json Read Warning — starting fresh array]', readErr.message);
    leads = [];
  }

  const record = {
    contact: senderId,
    updatedAt: new Date().toISOString(),
    name: leadData.name,
    issue: leadData.issue,
    location: leadData.location,
    notes: leadData.notes || 'None'
  };

  // Persist to Google Sheets (survives cloud restarts, unlike the local file)
  await appendLeadToSheet(record);

  const existingIndex = leads.findIndex(item => item.contact === senderId);
  if (existingIndex !== -1) {
    leads[existingIndex] = record;
  } else {
    leads.push(record);
  }

  try {
    fs.writeFileSync('leads.json', JSON.stringify(leads, null, 2));
  } catch (writeErr) {
    console.error('[leads.json Write Error]', writeErr.message);
  }

  const alertText = `NEW ${BUSINESS_NAME.toUpperCase()} LEAD:\nName: ${record.name}\nContact: ${record.contact}\nLocation: ${record.location}\nIssue: ${record.issue}\nNotes: ${record.notes}`;
  console.log('\n==============================');
  console.log(alertText);
  console.log('==============================\n');

  if (twilioClient && process.env.TWILIO_PHONE_NUMBER && process.env.OWNER_PHONE_NUMBER) {
    try {
      await twilioClient.messages.create({
        from: process.env.TWILIO_PHONE_NUMBER,
        to: process.env.OWNER_PHONE_NUMBER,
        body: alertText
      });
      console.log(`[Owner SMS Alert Sent] -> ${process.env.OWNER_PHONE_NUMBER}`);
    } catch (smsErr) {
      console.error('[Owner SMS Alert Failed]', smsErr.message);
    }
  }
}

function initConversation(senderId) {
  conversations[senderId] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'assistant', content: MISSED_CALL_GREETING }
  ];
  conversationTimestamps[senderId] = Date.now();
  return MISSED_CALL_GREETING;
}

function trimConversation(senderId) {
  const now = Date.now();
  if (conversationTimestamps[senderId] && now - conversationTimestamps[senderId] > CONVERSATION_TTL_MS) {
    initConversation(senderId);
  }
  conversationTimestamps[senderId] = now;

  const history = conversations[senderId];
  if (history && history.length > 14) {
    // Preserve system prompt at [0] + the most recent 12 messages (avoiding orphaned tool messages)
    let sliced = history.slice(-12);
    while (sliced.length > 0 && sliced[0].role === 'tool') {
      sliced = sliced.slice(1);
    }
    conversations[senderId] = [history[0], ...sliced];
  }
}

async function getAiReply(senderId, incomingMsg) {
  if (!conversations[senderId]) {
    initConversation(senderId);
  }

  conversations[senderId].push({ role: 'user', content: incomingMsg });

  const firstResponse = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: conversations[senderId],
    tools: LEAD_TOOLS,
    temperature: 0,
    max_tokens: 150
  });

  const msg = firstResponse.choices[0].message;

  if (msg.tool_calls && msg.tool_calls.length > 0) {
    conversations[senderId].push(msg);

    for (const toolCall of msg.tool_calls) {
      const args = JSON.parse(toolCall.function.arguments);
      await saveLeadToFile(senderId, args);

      conversations[senderId].push({
        role: 'tool',
        tool_call_id: toolCall.id,
        content: `Lead successfully saved and dispatched to ${BUSINESS_NAME}.`
      });
    }

    const secondResponse = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: conversations[senderId],
      temperature: 0,
      max_tokens: 150
    });

    const finalReply = secondResponse.choices[0].message.content;
    conversations[senderId].push({ role: 'assistant', content: finalReply });
    return finalReply;
  }

  const aiReply = msg.content;
  conversations[senderId].push({ role: 'assistant', content: aiReply });
  return aiReply;
}

// Health check endpoint for cloud hosting monitors (Render / Railway)
app.get('/', (req, res) => {
  res.status(200).json({ status: 'ok', service: `${BUSINESS_NAME} AI Receptionist` });
});

// 1. Twilio Voice Webhook (Missed-Call Trigger)
app.post('/voice', verifyTwilio, async (req, res) => {
  const callerPhone = req.body.From;
  if (!callerPhone) {
    return res.sendStatus(400);
  }

  console.log(`[Incoming Voice Call from] ${callerPhone}`);
  initConversation(callerPhone);

  if (twilioClient && process.env.TWILIO_PHONE_NUMBER) {
    try {
      await twilioClient.messages.create({
        from: process.env.TWILIO_PHONE_NUMBER,
        to: callerPhone,
        body: MISSED_CALL_GREETING
      });
      console.log(`[Missed-Call SMS Sent] -> ${callerPhone}`);
    } catch (err) {
      console.error('[Missed-Call SMS Failed]', err.message);
    }
  }

  res.type('text/xml').send(`
    <Response>
      <Pause length="1"/>
      <Say voice="Google.en-US-Chirp3-HD-Fenrir">Hey, you've reached ${BUSINESS_NAME}. Our techs are out on calls right now, so I just sent you a text message to get you on the schedule right away.</Say>
      <Pause length="1"/>
      <Hangup/>
    </Response>
  `);
});

// 2. Twilio SMS Webhook (2-Way AI Receptionist)
app.post('/sms', verifyTwilio, (req, res) => {
  const sender = req.body.From;
  const incomingMsg = (req.body.Body || '').trim();

  if (!sender || !incomingMsg) {
    return res.sendStatus(400);
  }

  const previousTask = activeLocks[sender] || Promise.resolve();
  const currentTask = previousTask.then(async () => {
    try {
      console.log(`[Twilio] ${sender}: ${incomingMsg}`);
      trimConversation(sender);

      const aiReply = await getAiReply(sender, incomingMsg);
      const twiml = new twilio.twiml.MessagingResponse();
      twiml.message(aiReply);

      res.type('text/xml').send(twiml.toString());
    } catch (err) {
      console.error('[SMS Webhook Error]', err);
      const twiml = new twilio.twiml.MessagingResponse();
      twiml.message(`Sorry, we hit a quick snag on our end—please call us at ${CALLBACK_DISPLAY} and our team will take care of you.`);
      res.type('text/xml').send(twiml.toString());
    }
  });

  activeLocks[sender] = currentTask.finally(() => {
    if (activeLocks[sender] === currentTask) {
      delete activeLocks[sender];
    }
  });
});

app.listen(process.env.PORT || 3000, () => {
  console.log(`${BUSINESS_NAME} AI Receptionist running on http://localhost:${process.env.PORT || 3000}`);
});