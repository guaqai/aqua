import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import Razorpay from "razorpay";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4050;
const SHYAM_PHONE = process.env.SHYAM_PHONE || "+918123288564";
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || "rzp_test_TZfNbISwH2L3ej";
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "vljPV6H7YWNqYI5iHKtmZE2V";
const KB_PATH = path.join(__dirname, "kb.json");
const LEADS_PATH = path.join(__dirname, "leads.json");

const fastify = Fastify({ logger: true });
await fastify.register(cors, { origin: true });

const razorpay = new Razorpay({
  key_id: RAZORPAY_KEY_ID,
  key_secret: RAZORPAY_KEY_SECRET
});

// Helper: Read Knowledge Base
function getKB() {
  try {
    if (fs.existsSync(KB_PATH)) {
      return JSON.parse(fs.readFileSync(KB_PATH, "utf-8"));
    }
  } catch (err) {
    fastify.log.error("Error reading KB:", err);
  }
  return { faqs: [], customNotes: [], company: {}, delivery: {} };
}

// Helper: Save Knowledge Base
function saveKB(data) {
  const current = getKB();
  const updated = { ...current, ...data, lastUpdated: new Date().toISOString() };
  fs.writeFileSync(KB_PATH, JSON.stringify(updated, null, 2), "utf-8");
  return updated;
}

// Helper: Log Lead
function recordLead(lead) {
  let leads = [];
  try {
    if (fs.existsSync(LEADS_PATH)) {
      leads = JSON.parse(fs.readFileSync(LEADS_PATH, "utf-8"));
    }
  } catch (e) {}
  leads.unshift({ ...lead, id: `lead_${Date.now()}`, timestamp: new Date().toISOString() });
  fs.writeFileSync(LEADS_PATH, JSON.stringify(leads, null, 2), "utf-8");
}

// 1. Healthcheck
fastify.get("/health", async () => {
  return {
    status: "ok",
    service: "aqua-ai-backend",
    port: PORT,
    timestamp: new Date().toISOString(),
    razorpayConfigured: Boolean(RAZORPAY_KEY_ID)
  };
});

// 2. Knowledge Base Retrieval
fastify.get("/api/kb", async () => {
  return getKB();
});

// 3. Knowledge Base Update
fastify.post("/api/kb/update", async (request) => {
  const body = request.body || {};
  const updated = saveKB(body);
  return { success: true, kb: updated };
});

// 4. Ingest Document / Text Snippet (for PDF/RAG support)
fastify.post("/api/kb/ingest", async (request, reply) => {
  const { title, text, source } = request.body || {};
  if (!text) {
    return reply.code(400).send({ error: "Text content is required for ingestion" });
  }

  const kb = getKB();
  const noteEntry = `[INGESTION: ${title || "Document"}]: ${text.trim()}`;
  kb.customNotes = kb.customNotes || [];
  kb.customNotes.push(noteEntry);
  saveKB(kb);

  return {
    success: true,
    message: "Document text snippet successfully indexed into Knowledge Base",
    notesCount: kb.customNotes.length
  };
});

// 5. HITL High-Priority WhatsApp Alert Dispatcher
fastify.post("/api/alerts/hitl", async (request, reply) => {
  const lead = request.body || {};
  const { name, businessName, phone, location, interest, quantity, notes } = lead;

  recordLead(lead);

  const cleanPhone = (phone || "").replace(/[^0-9]/g, "");
  const alertMessage = 
`🚨 *NEW B2B LEAD ALERT - Aqua Ventures*
👤 *Customer:* ${name || "N/A"}
🏢 *Business:* ${businessName || "Individual Buyer"}
📞 *Phone:* ${phone || "N/A"}
📍 *Location:* ${location || "N/A"}
📦 *Interest:* ${interest || "General Bulk"} (${quantity || "N/A"})
💬 *Notes:* "${notes || "No extra notes"}"
🔗 *Direct WhatsApp:* https://wa.me/${cleanPhone}`;

  fastify.log.info(`[HITL ALERT DISPATCHED TO ${SHYAM_PHONE}]:\n${alertMessage}`);

  return {
    success: true,
    leadSaved: true,
    targetPhone: SHYAM_PHONE,
    alertPreview: alertMessage
  };
});

// 6. Razorpay Payment Link Generator for WhatsApp Chat Checkout
fastify.post("/api/payments/create-link", async (request, reply) => {
  const { amount, description, customerName, customerPhone } = request.body || {};

  if (!amount || amount <= 0) {
    return reply.code(400).send({ error: "Valid amount required" });
  }

  try {
    const paymentLink = await razorpay.paymentLink.create({
      amount: Math.round(amount * 100), // paise
      currency: "INR",
      accept_partial: false,
      description: description || "Aqua Ventures Order Payment",
      customer: {
        name: customerName || "Customer",
        contact: customerPhone || undefined
      },
      notify: {
        sms: false,
        email: false
      },
      reminder_enable: false,
      notes: {
        channel: "whatsapp_ai_chat",
        origin: "Aqua Ventures Siddapur"
      }
    });

    return {
      success: true,
      paymentLinkId: paymentLink.id,
      paymentUrl: paymentLink.short_url,
      amount: amount
    };
  } catch (err) {
    fastify.log.error("Razorpay link error:", err);
    return reply.code(500).send({ error: err.message || "Failed to create payment link" });
  }
});

// 7. WhatsApp Webhook (Meta / YCloud compatible)
fastify.get("/webhook", async (request, reply) => {
  const query = request.query || {};
  const VERIFY_TOKEN = process.env.WEBHOOK_VERIFY_TOKEN || "aqua_ventures_secure_verify_2026";

  if (query["hub.mode"] === "subscribe" && query["hub.verify_token"] === VERIFY_TOKEN) {
    fastify.log.info("WhatsApp webhook verified!");
    return query["hub.challenge"];
  }
  return reply.code(403).send("Forbidden");
});

// 8. Inbound WhatsApp Message Handler & Lead Qualification
fastify.post("/webhook", async (request, reply) => {
  const body = request.body || {};
  
  // Return immediate 200 OK to WhatsApp/Meta/YCloud
  reply.code(200).send("EVENT_RECEIVED");

  try {
    const entry = body.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;
    const message = value?.messages?.[0];

    if (!message) return;

    const sender = message.from; // e.g. "918123288564"
    const text = message.text?.body?.trim() || "";

    fastify.log.info(`[INBOUND WA MESSAGE] From: ${sender} | Text: "${text}"`);

    // A. Check if sender is Founder Shyam sending admin commands
    const cleanShyam = SHYAM_PHONE.replace(/[^0-9]/g, "");
    if (sender === cleanShyam && text.startsWith("!")) {
      fastify.log.info(`[ADMIN COMMAND DETECTED FROM SHYAM]: ${text}`);

      if (text.startsWith("!kb add ")) {
        const raw = text.replace("!kb add ", "");
        const [qPart, aPart] = raw.split(" A: ");
        const q = qPart.replace("Q: ", "").trim();
        const a = (aPart || "").trim();
        if (q && a) {
          const kb = getKB();
          kb.faqs.push({ question: q, answer: a });
          saveKB(kb);
          fastify.log.info(`[ADMIN KB UPDATED]: Added FAQ "${q}"`);
        }
      } else if (text.startsWith("!stock ")) {
        const note = text.replace("!stock ", "").trim();
        const kb = getKB();
        kb.customNotes.push(`Stock update (${new Date().toLocaleDateString()}): ${note}`);
        saveKB(kb);
      } else if (text.startsWith("!price ")) {
        const note = text.replace("!price ", "").trim();
        const kb = getKB();
        kb.customNotes.push(`Price override: ${note}`);
        saveKB(kb);
      }
      return;
    }

    // B. Check if message is a B2B / Bulk enquiry
    const lower = text.toLowerCase();
    const isB2B = 
      lower.includes("fingerling") || 
      lower.includes("seed") || 
      lower.includes("bulk") || 
      lower.includes("kg") || 
      lower.includes("resort") || 
      lower.includes("hotel") || 
      lower.includes("restaurant") ||
      lower.includes("commercial") ||
      lower.includes("pond");

    if (isB2B) {
      // Trigger instant HITL alert to Shyam
      const cleanCustomerPhone = sender;
      const b2bAlert = 
`🚨 *NEW B2B ENQUIRY ON WHATSAPP*
📞 *Customer Phone:* +${cleanCustomerPhone}
💬 *Message:* "${text}"
🔗 *Reply Immediately:* https://wa.me/${cleanCustomerPhone}`;

      fastify.log.info(`[AUTO B2B HITL ALERT TO SHYAM]:\n${b2bAlert}`);
    }
  } catch (err) {
    fastify.log.error("Error processing inbound WhatsApp webhook:", err);
  }
});

// Start Server
try {
  await fastify.listen({ port: PORT, host: "0.0.0.0" });
  console.log(`Aqua Ventures AI Backend running on port ${PORT}`);
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
