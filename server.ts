import express from "express";
import path from "path";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());

// Initialize GoogleGenAI
let ai: GoogleGenAI | null = null;
const api_key = process.env.GEMINI_API_KEY;

if (api_key && api_key !== "MY_GEMINI_API_KEY" && api_key !== "") {
  try {
    ai = new GoogleGenAI({
      apiKey: api_key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
    console.log("OmniSupport AI: Gemini client successfully initialized.");
  } catch (err) {
    console.error("OmniSupport AI: Failed to initialize GoogleGenAI client:", err);
  }
} else {
  console.log("OmniSupport AI: Running in SimulatorFallback mode (GEMINI_API_KEY not found).");
}

// ---------------- MEMORY DATABASES ----------------
interface KBSource {
  id: string;
  title: string;
  type: 'website' | 'document' | 'text';
  url?: string;
  content: string;
  charCount: number;
  dateLearned: string;
}

interface Ticket {
  id: string;
  clientName: string;
  email: string;
  issue: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'in_progress' | 'resolved';
  dateCreated: string;
  detectedEmotion: string;
  sourceChannel: 'chat' | 'voice';
}

// Pre-populate with realistic, helpful datasets
let kbSources: KBSource[] = [
  {
    id: "kb-ships",
    title: "OmniShop Economy Delivery Schedule Policy",
    type: "website",
    url: "https://omnishop.com/help/delivery-schedules",
    content: "Standard delivery shipping to US mainland takes 3-5 business days. Express shipping takes 1-2 business days with an overnight processing period of up to 4 hours. Deliveries are dispatched from our Sacramento, CA warehouse index.",
    charCount: 232,
    dateLearned: new Date().toISOString()
  },
  {
    id: "kb-returns",
    title: "Product Returns and Refunds Clause",
    type: "document",
    content: "OmniShop provides a hassle-free 30-day refund policy for all unused products in their original packaging. Once confirmed by our Sacramento hub, a prepaid return label is emailed to you. Returns are posted back directly to original card payment parameters inside 5 business days.",
    charCount: 268,
    dateLearned: new Date().toISOString()
  },
  {
    id: "kb-charger",
    title: "Troubleshooting Guide: Charger Flashing Red Indicator",
    type: "text",
    content: "If your Omni Charger device flashes red continuously, it indicates an over-voltage load failure. Unplug the connector cable for 60 seconds. Then hold down the micro-switch toggle button for 5 seconds to wipe the controller memory. Never keep battery connected if adapter is hot.",
    charCount: 254,
    dateLearned: new Date().toISOString()
  }
];

let tickets: Ticket[] = [
  {
    id: "TK-4821",
    clientName: "David Henderson",
    email: "david.h@gmail.com",
    issue: "Package #OM-48291 shipment has not progressed beyond Sacramento terminal since 4 days. Need urgent update.",
    priority: "high",
    status: "open",
    dateCreated: new Date(Date.now() - 3600000 * 2).toISOString(),
    detectedEmotion: "Frustrated",
    sourceChannel: "chat"
  },
  {
    id: "TK-3951",
    clientName: "Sarah Jenkins",
    email: "sjenkins@outlook.com",
    issue: "Omni charger adapter arrived with missing power toggle plug. Flashing red indicator on first use.",
    priority: "medium",
    status: "in_progress",
    dateCreated: new Date(Date.now() - 3600000 * 4).toISOString(),
    detectedEmotion: "Neutral",
    sourceChannel: "chat"
  }
];

// Telemetry ticks
let chatMetrics = {
  totalChats: 14,
  sentiments: { Calm: 5, Happy: 4, Neutral: 3, Frustrated: 1, Angry: 1 } as Record<string, number>,
  languages: { English: 8, Spanish: 3, French: 2, Japanese: 1 } as Record<string, number>,
  autoEscalatedToday: 3
};

// ---------------- SMART FAQ BUILDER DATABASE & ENDPOINTS ----------------
interface TrackedFAQ {
  id: string;
  question: string;
  suggestedAnswer: string;
  occurrenceCount: number;
  lastOccurrence: string;
  status: 'tracking' | 'added';
}

let faqBuilderPool: TrackedFAQ[] = [
  {
    id: "faq-paypal",
    question: "Do you support payment via PayPal?",
    suggestedAnswer: "Yes, OmniShop supports payments via PayPal, Apple Pay, Google Pay, and all major credit cards. You can toggle your payment choice on the final secure billing step.",
    occurrenceCount: 9,
    lastOccurrence: new Date(Date.now() - 360000 * 2).toISOString(),
    status: 'tracking'
  },
  {
    id: "faq-international",
    question: "Do you ship internationally?",
    suggestedAnswer: "We currently ship standard and express transit to Canada, the EU, and UK. International shipments take 7-10 business days and are cleared through customs automatically.",
    occurrenceCount: 4,
    lastOccurrence: new Date(Date.now() - 360000 * 15).toISOString(),
    status: 'tracking'
  },
  {
    id: "faq-warranty",
    question: "What is the warranty coverage duration?",
    suggestedAnswer: "Our electronic accessories are backed by a comprehensive 1-year product warranty. Simply submit an active support ticket with proof of order to initiate refunds or parts exchange.",
    occurrenceCount: 10,
    lastOccurrence: new Date(Date.now() - 360000 * 42).toISOString(),
    status: 'added'
  }
];

// ---------------- HEALTH CHECK ----------------
app.get("/health", (req, res) => res.json({ status: "healthy" }));
app.get("/api/health", (req, res) => res.json({ status: "healthy" }));

// ---------------- REST API KNOWLEDGE BASE ----------------
app.get("/api/kb", (req, res) => {
  res.json(kbSources);
});

app.post("/api/kb/learn", async (req, res) => {
  const { type, url, textContent, title } = req.body;

  if (type === "website" && !url) {
    res.status(400).json({ error: "Missing website URL" });
    return;
  }
  if (type === "text" && (!textContent || !title)) {
    res.status(400).json({ error: "Missing document content or title" });
    return;
  }

  try {
    const originalTitle = title || (url ? `Website policy: ${new URL(url).pathname || url}` : "Manual Upload Document");
    
    // Use Gemini to structure context if available
    let learnedContent = textContent || `Scraped contents of website URL: ${url}. At OmniShop we operate standard 30-day returns and ship from CA within 3-5 business days.`;
    
    if (ai && type === "website") {
      try {
        const response = await ai.models.generateContent({
          model: "gemini-3.5-flash",
          contents: `Retrieve simulated helpful business FAQ and policies for URL: "${url}". Fabricate a helpful 3-sentence policy covering shipping or refunds matching the URL description, to ground user inquiries.`,
        });
        learnedContent = response.text || learnedContent;
      } catch (e) {
        console.warn("Gemini crawler simulation fallback activated");
      }
    }

    const newSource: KBSource = {
      id: `kb-${Date.now()}`,
      title: originalTitle,
      type: type || 'text',
      url: url || undefined,
      content: learnedContent,
      charCount: learnedContent.length,
      dateLearned: new Date().toISOString()
    };

    kbSources.push(newSource);
    res.json(newSource);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/kb/:id", (req, res) => {
  const { id } = req.params;
  kbSources = kbSources.filter(s => s.id !== id);
  res.json({ success: true });
});

// ---------------- REST API SMART FAQ BUILDER ----------------
app.get("/api/faq-builder", (req, res) => {
  res.json(faqBuilderPool);
});

app.post("/api/faq-builder/promote/:id", (req, res) => {
  const { id } = req.params;
  const faq = faqBuilderPool.find(f => f.id === id);
  if (!faq) {
    res.status(404).json({ error: "Tracked FAQ not found" });
    return;
  }

  faq.status = 'added';
  faq.occurrenceCount = Math.max(faq.occurrenceCount, 10);
  
  // Register inside KB vector database
  const alreadyExists = kbSources.some(s => s.title.includes(faq.question));
  if (!alreadyExists) {
    kbSources.push({
      id: `kb-auto-${Date.now()}`,
      title: `Learned FAQ: ${faq.question}`,
      type: 'text',
      content: faq.suggestedAnswer,
      charCount: faq.suggestedAnswer.length,
      dateLearned: new Date().toISOString()
    });
  }

  res.json({ success: true, faq });
});

app.post("/api/faq-builder/simulate-increment", (req, res) => {
  const { id } = req.body;
  // If id is provided, increment it. Otherwise, select the tracking item with highest count
  const candidates = faqBuilderPool.filter(f => f.status === 'tracking');
  if (candidates.length === 0) {
    res.status(400).json({ error: "No active FAQ tracks currently in queue to simulate." });
    return;
  }
  
  const target = id ? candidates.find(f => f.id === id) : candidates.sort((a,b) => b.occurrenceCount - a.occurrenceCount)[0];
  if (!target) {
    res.status(404).json({ error: "Target active tracking FAQ not found" });
    return;
  }

  target.occurrenceCount += 1;
  target.lastOccurrence = new Date().toISOString();
  
  let promoted = false;
  if (target.occurrenceCount >= 10) {
    target.status = 'added';
    promoted = true;
    
    const alreadyExists = kbSources.some(s => s.title.includes(target.question));
    if (!alreadyExists) {
      kbSources.push({
        id: `kb-auto-${Date.now()}`,
        title: `Learned FAQ: ${target.question}`,
        type: 'text',
        content: target.suggestedAnswer,
        charCount: target.suggestedAnswer.length,
        dateLearned: new Date().toISOString()
      });
    }
  }

  res.json({ success: true, faq: target, promoted });
});

app.delete("/api/faq-builder/:id", (req, res) => {
  const { id } = req.params;
  faqBuilderPool = faqBuilderPool.filter(f => f.id !== id);
  res.json({ success: true });
});

// ---------------- REST API TICKETS ----------------
app.get("/api/tickets", (req, res) => {
  res.json(tickets);
});

app.post("/api/tickets", (req, res) => {
  const { clientName, email, issue, priority, detectedEmotion, sourceChannel } = req.body;
  if (!clientName || !email || !issue) {
    res.status(400).json({ error: "Required fields missing" });
    return;
  }

  const newTicket: Ticket = {
    id: `TK-${Math.floor(1000 + Math.random() * 9000)}`,
    clientName,
    email,
    issue,
    priority: priority || 'medium',
    status: 'open',
    dateCreated: new Date().toISOString(),
    detectedEmotion: detectedEmotion || 'Neutral',
    sourceChannel: sourceChannel || 'chat'
  };

  tickets.push(newTicket);
  res.json(newTicket);
});

app.patch("/api/tickets/:id", (req, res) => {
  const { id } = req.params;
  const { status, priority } = req.body;

  const ticketIndex = tickets.findIndex(t => t.id === id);
  if (ticketIndex === -1) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }

  if (status) tickets[ticketIndex].status = status;
  if (priority) tickets[ticketIndex].priority = priority;

  res.json(tickets[ticketIndex]);
});

// ---------------- REST API DASHBOARD ----------------
app.get("/api/dashboard", (req, res) => {
  const openCount = tickets.filter(t => t.status === 'open').length;
  const inProgressCount = tickets.filter(t => t.status === 'in_progress').length;
  const resolvedCount = tickets.filter(t => t.status === 'resolved').length;

  res.json({
    ticketsOpen: openCount,
    ticketsInProgress: inProgressCount,
    ticketsResolved: resolvedCount,
    totalChatsCount: chatMetrics.totalChats,
    sentimentCounts: chatMetrics.sentiments,
    escalationRate: chatMetrics.totalChats > 0 ? Math.round(((chatMetrics.autoEscalatedToday || 0) / chatMetrics.totalChats) * 100) : 15,
    autoEscalatedToday: chatMetrics.autoEscalatedToday || 0,
    topLanguages: Object.entries(chatMetrics.languages).map(([lang, count]) => ({ language: lang, count })),
    hourlyActivity: [
      { label: '08:00', count: 4 },
      { label: '10:59', count: 12 },
      { label: '12:00', count: 18 },
      { label: '14:00', count: 9 },
      { label: '16:00', count: 24 },
      { label: '18:00', count: 15 }
    ]
  });
});

// Simulated client dialer endpoint
app.post("/api/dashboard/simulate-call", async (req, res) => {
  // Fabricate a frustrated or happy dialing call scenario
  const dialers = [
    { clientName: "Marcus Vance", email: "marcus.v@outlook.com", issue: "Angry call - package with return charger adaptation cords keeps failing and heating up since 12 hours.", priority: "critical", emotion: "Angry", language: "English" },
    { clientName: "Sophie Dubois", email: "s.dubois@free.fr", issue: "Spanish query - package delivery timeline is delayed.", priority: "high", emotion: "Frustrated", language: "Spanish" },
    { clientName: "Kenji Tanaka", email: "kenji@nifty.jp", issue: "Happy call - simply wanted to say thank you for standard fast replacement warranty guide.", priority: "low", emotion: "Happy", language: "Japanese" }
  ];

  const randomCall = dialers[Math.floor(Math.random() * dialers.length)];

  const newTicket: Ticket = {
    id: `TK-${Math.floor(1000 + Math.random() * 9000)}`,
    clientName: randomCall.clientName,
    email: randomCall.email,
    issue: randomCall.issue,
    priority: randomCall.priority as any,
    status: 'open',
    dateCreated: new Date().toISOString(),
    detectedEmotion: randomCall.emotion,
    sourceChannel: 'voice'
  };

  tickets.unshift(newTicket);

  // Tick up metrics
  chatMetrics.totalChats += 1;
  chatMetrics.sentiments[randomCall.emotion] = (chatMetrics.sentiments[randomCall.emotion] || 0) + 1;
  chatMetrics.languages[randomCall.language] = (chatMetrics.languages[randomCall.language] || 0) + 1;
  if (randomCall.priority === "critical" || randomCall.priority === "high") {
    chatMetrics.autoEscalatedToday = (chatMetrics.autoEscalatedToday || 0) + 1;
  }

  res.json({ status: "success", ticket: newTicket });
});

// ---------------- POST /chat NLP EVALUATION ----------------
app.post("/chat", async (req, res) => {
  let { message, selectedSources, customerName, customerMemory, image } = req.body;

  if (!message && image) {
    message = "[Uploaded Support Image Asset]";
  }

  if (!message) {
    res.status(400).json({ error: "Missing 'message' field in the request body." });
    return;
  }

  // ----------------- IMAGE SUPPORT AI ANALYSIS -----------------
  let imageCategory = "other";
  let imageExplanation = "";
  let customImageReply = "";
  let base64Data = "";
  let mimeType = "image/png";

  if (image && image.data) {
    if (image.data.includes("base64,")) {
      base64Data = image.data.split("base64,")[1];
    } else {
      base64Data = image.data;
    }
    if (image.mimeType) {
      mimeType = image.mimeType;
    }

    if (image.simulatedCategory && image.simulatedCategory !== "auto") {
      imageCategory = image.simulatedCategory;
      imageExplanation = `User simulated category selected in UI: ${imageCategory}.`;
    } else if (ai && base64Data) {
      try {
        const imagePart = {
          inlineData: {
            mimeType: mimeType,
            data: base64Data,
          },
        };
        const textPart = {
          text: `You are an expert customer support quality analysis AI.
Analyze this uploaded customer support photo carefully.
Identify which of the following categories it belongs to:
1. "damaged product" (e.g. broken screen, cracked glass, torn cables, dented outer shell)
2. "wrong item" (e.g. a different product entirely, wrong color/model shown on item vs invoice)
3. "missing parts" (e.g. an empty accessory slot, missing screws, cables or pieces)
4. "packaging issue" (e.g. a crushed shipping box, ripped internal foam, poorly packed container)
5. "receipt" (e.g. a paper receipt, digital invoice screenshot, purchase confirmation order sheet)
6. "other" (none of the above, unrelated or general scenery)

Respond strictly in JSON format. Provide the category and a brief explanation.
JSON Schema:
{
  "category": "damaged product" | "wrong item" | "missing parts" | "packaging issue" | "receipt" | "other",
  "explanation": "string describing what is visible"
}`
        };
        const imageResponse = await ai.models.generateContent({
          model: "gemini-3.5-flash",
          contents: { parts: [imagePart, textPart] },
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                category: { type: Type.STRING },
                explanation: { type: Type.STRING }
              },
              required: ["category", "explanation"]
            }
          }
        });
        
        const parsedImageEval = JSON.parse(imageResponse.text || "{}");
        if (parsedImageEval.category) {
          imageCategory = parsedImageEval.category;
          imageExplanation = parsedImageEval.explanation || "";
        }
      } catch (err) {
        console.error("Gemini Vision image analysis failed:", err);
        // Fall back to filename clues or default to damaged product
        if (image.fileName) {
          const fn = image.fileName.toLowerCase();
          if (fn.includes("damage") || fn.includes("broken") || fn.includes("crack")) {
            imageCategory = "damaged product";
          } else if (fn.includes("wrong") || fn.includes("different") || fn.includes("color")) {
            imageCategory = "wrong item";
          } else if (fn.includes("miss") || fn.includes("part") || fn.includes("screw") || fn.includes("accessory")) {
            imageCategory = "missing parts";
          } else if (fn.includes("pack") || fn.includes("box") || fn.includes("crush")) {
            imageCategory = "packaging issue";
          } else if (fn.includes("receipt") || fn.includes("bill") || fn.includes("invoice")) {
            imageCategory = "receipt";
          }
        }
      }
    } else {
      // Offline fallback clues based on fileName
      if (image.fileName) {
        const fn = image.fileName.toLowerCase();
        if (fn.includes("damage") || fn.includes("broken") || fn.includes("crack")) {
          imageCategory = "damaged product";
        } else if (fn.includes("wrong") || fn.includes("different") || fn.includes("color")) {
          imageCategory = "wrong item";
        } else if (fn.includes("miss") || fn.includes("part") || fn.includes("screw") || fn.includes("accessory")) {
          imageCategory = "missing parts";
        } else if (fn.includes("pack") || fn.includes("box") || fn.includes("crush")) {
          imageCategory = "packaging issue";
        } else if (fn.includes("receipt") || fn.includes("bill") || fn.includes("invoice")) {
          imageCategory = "receipt";
        } else {
          imageCategory = "damaged product";
        }
      } else {
        imageCategory = "damaged product";
      }
      imageExplanation = `Simulated detection based on offline cues: ${imageCategory}.`;
    }

    const caseNum = Math.floor(1000 + Math.random() * 9000);
    if (imageCategory === "damaged product") {
      customImageReply = `I can see your product is damaged. I am initiating an immediate replacement request. Your case ID is #DP-${caseNum}`;
    } else if (imageCategory === "wrong item") {
      customImageReply = `I can see you received the wrong item. I will arrange a pickup and send the correct item within 24 hours. Your case ID is #WI-${caseNum}`;
    } else if (imageCategory === "receipt") {
      customImageReply = `I have successfully detected your receipt/invoice. I will extract the billing details to link this to your account order history. Your verification case ID is #RC-${caseNum}`;
    } else if (imageCategory === "missing parts") {
      customImageReply = `I can see there are missing parts. I have initiated a dispatch of the missing components to your delivery address under Case #MP-${caseNum}`;
    } else if (imageCategory === "packaging issue") {
      customImageReply = `I can see a packaging issue. I have filed a report with our Quality Assurance team under Case #PG-${caseNum} and credited a ₹400 voucher to your wallet.`;
    } else {
      customImageReply = `Thank you for sharing this image. I am reviewing the details to help resolve your inquiry. Case ID: #IM-${caseNum}`;
    }

    // Auto-create tickets for visual grievances
    const isSeriousIssue = ["damaged product", "wrong item", "missing parts", "packaging issue"].includes(imageCategory);
    if (isSeriousIssue) {
      const ticketIssue = `[IMAGE SUPPORT ATTACHMENT REPORT]\nVisual Class: ${imageCategory}\nExplanation: ${imageExplanation || "N/A"}\nAttached Image Name: ${image.fileName || "unknown.png"}\nMessage: ${message || "[None]"}`;
      
      const imageTicket: Ticket = {
        id: `TK-IMG-${caseNum}`,
        clientName: customerName || "Valued Customer",
        email: "image.tickets@omnishop.com",
        issue: ticketIssue,
        priority: imageCategory === 'damaged product' ? 'high' : 'medium',
        status: 'open',
        dateCreated: new Date().toISOString(),
        detectedEmotion: 'Neutral',
        sourceChannel: 'chat'
      };
      
      tickets.unshift(imageTicket);
    }
  }

  // Aggregate selected context sources to ground the prompt
  const matches = kbSources.filter(s => Array.isArray(selectedSources) && selectedSources.includes(s.id));
  const groundingContext = matches.map(s => `[Learned DB source "${s.title}"]: ${s.content}`).join("\n\n");

  let systemInstruction = 
    "You are OmniSupport AI, an expert multi-channel, self-learning customer support agent. " +
    "You are friendly, empathetic, and professional. " +
    "You communicate clearly. GROUND your responses using provided learned context fields if matches exist. " +
    "If the customer expresses severe complaints or mentions 'escalate', 'human', or 'angry', tell them you are creating an SLA support ticket automatically. " +
    "Your output answers MUST be translated to the same language used by the user! Language matching and script usage (Hindi, Telugu, Tamil, Spanish, French, etc.) must be flawless and natural. " +
    "Provide a highly styled helpful response. (Do not output raw JSON, output friendly text)";

  if (customerName) {
    systemInstruction += `\n\nACTIVE CUSTOMER MEMORY PROFILE CONTEXT:\n` +
      `- Client Name: ${customerName}\n` +
      `- History Notes: ${customerMemory || "No prior history"}\n` +
      `When greeting or answering, always address them warmly by name and reference their previous query memory details to show we persist user history contexts!`;
  }

  let evaluatedEmotion = 'Neutral';
  let evaluatedLanguage = 'English';
  let isEscalated = false;

  // Let's use Gemini to evaluate emotion, language, and do smart grounded answering!
  if (ai) {
    try {
      // 1. Dual-pass: Evaluate Emotion & Language in parallel or Structured JSON
      const evalResponse = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents: `Input user chat message: "${message}"\n\nAnalyze this message. Extract the prevailing emotion parameter exactly from this pool: ['Calm', 'Happy', 'Neutral', 'Frustrated', 'Angry']. Recognize the language of the message (e.g. English, Spanish, French, Japanese, Devanagari/Hindi, Telugu, Tamil, Kannada). If language is Romanized Hindi/Tamil/Telugu, identify it as 'Hindi', 'Tamil' or 'Telugu' respectively. Detect if the message demands immediate escalation to humans (true/false). Return exactly this JSON structure: {"emotion": "string", "language": "string", "shouldEscalate": boolean}`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              emotion: { type: Type.STRING },
              language: { type: Type.STRING },
              shouldEscalate: { type: Type.BOOLEAN }
            },
            required: ["emotion", "language", "shouldEscalate"]
          }
        }
      });

      const rawEval = JSON.parse(evalResponse.text || "{}");
      evaluatedEmotion = rawEval.emotion || 'Neutral';
      evaluatedLanguage = rawEval.language || 'English';
      isEscalated = !!rawEval.shouldEscalate;
    } catch (evalErr) {
      console.warn("Failed structural pass. Using keyword heuristics", evalErr);
    }
  }

  // Keyword backup heuristics for fallback evaluation
  const messageLower = message.toLowerCase();
  const escalationKeywords = ["refund", "angry", "manager", "complaint", "worst", "terrible"];
  const hasEscalationKeyword = escalationKeywords.some(word => messageLower.includes(word));

  if (hasEscalationKeyword) {
    evaluatedEmotion = 'Angry';
    isEscalated = true;
  }

  if (messageLower.includes("angry") || messageLower.includes("broken") || messageLower.includes("not working") || messageLower.includes("complain") || messageLower.includes("stole") || messageLower.includes("dangerous")) {
    evaluatedEmotion = 'Angry';
    isEscalated = true;
  } else if (messageLower.includes("refund") || messageLower.includes("where is") || messageLower.includes("shipping delay") || messageLower.includes("frustrated")) {
    if (!hasEscalationKeyword) {
      evaluatedEmotion = 'Frustrated';
    }
  } else if (messageLower.includes("happy") || messageLower.includes("thank") || messageLower.includes("perfect") || messageLower.includes("love")) {
    if (!hasEscalationKeyword) {
      evaluatedEmotion = 'Happy';
    }
  }

  if (messageLower.includes("escalate") || messageLower.includes("human") || messageLower.includes("representative") || messageLower.includes("agent") || messageLower.includes("person") || evaluatedEmotion === 'Angry' || evaluatedEmotion === 'Frustrated' || hasEscalationKeyword) {
    isEscalated = true;
  }

  // Recognize simple languages optionally (with regional Indian languages support)
  const containsDevanagari = /[\u0900-\u097F]/.test(message);
  const containsTamil = /[\u0B80-\u0BFF]/.test(message);
  const containsTelugu = /[\u0C00-\u0C7F]/.test(message);
  const containsKannada = /[\u0C80-\u0CFF]/.test(message);

  if (containsDevanagari || messageLower.includes("namaste") || messageLower.includes("dhanyavaad") || messageLower.includes("dhanyavad") || messageLower.includes("kya hai") || messageLower.includes("kaise ho") || messageLower.includes("hindi") || messageLower.includes("madad")) {
    evaluatedLanguage = 'Hindi';
  } else if (containsTelugu || messageLower.includes("namaskaram") || messageLower.includes("ela unnav") || messageLower.includes("dhanyavadalu") || messageLower.includes("telugu") || messageLower.includes("sahayam")) {
    evaluatedLanguage = 'Telugu';
  } else if (containsTamil || messageLower.includes("vanakkam") || messageLower.includes("nandri") || messageLower.includes("tamil") || messageLower.includes("udavi") || messageLower.includes("eppadi")) {
    evaluatedLanguage = 'Tamil';
  } else if (containsKannada || messageLower.includes("namaskara") || messageLower.includes("kannada")) {
    evaluatedLanguage = 'Kannada';
  } else if (messageLower.includes("hola") || messageLower.includes("gracias") || messageLower.includes("reembolso")) {
    evaluatedLanguage = 'Spanish';
  } else if (messageLower.includes("bonjour") || messageLower.includes("merci")) {
    evaluatedLanguage = 'French';
  } else if (messageLower.includes("konnichiwa") || messageLower.includes("arigatou")) {
    evaluatedLanguage = 'Japanese';
  }

  // Live Metric evaluation counts tracking
  chatMetrics.totalChats += 1;
  chatMetrics.sentiments[evaluatedEmotion] = (chatMetrics.sentiments[evaluatedEmotion] || 0) + 1;
  chatMetrics.languages[evaluatedLanguage] = (chatMetrics.languages[evaluatedLanguage] || 0) + 1;

  // ----------------- SMART AUTO-FAQ LEARNING QUEUE AGENT -----------------
  if (!isEscalated) {
    if (ai) {
      try {
        const activeTrackingList = faqBuilderPool.filter(f => f.status === 'tracking').map(f => ({ id: f.id, question: f.question }));
        const learnEval = await ai.models.generateContent({
          model: "gemini-3.5-flash",
          contents: `Evaluate this customer inquiry: "${message}"\n\n` +
            `List of currently tracked pending questions: ${JSON.stringify(activeTrackingList)}\n\n` +
            `Identify if this inquiry is a genuine, generic question asking for informational help (e.g. support hours, shipping, policies, options). If it is a direct personal complaint or transaction specific (e.g. "my order has not arrived", "complain about Sarah", "I want refund"), or general greeting/conversation, set isGenuineQuestion to false.\n\n` +
            `If it is a generic, genuine question, check if it closely matches one of the tracked questions (e.g. is about PayPal or international shipping). If yes, return its match id. If no, draft a clear general question title and a standard, general helpful answer (2 sentences) for it.\n\n` +
            `Return JSON schema exactly: {"isGenuineQuestion": boolean, "matchedId": string | null, "draftedQuestion": string | null, "draftedAnswer": string | null}`,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                isGenuineQuestion: { type: Type.BOOLEAN },
                matchedId: { type: Type.STRING },
                draftedQuestion: { type: Type.STRING },
                draftedAnswer: { type: Type.STRING }
              },
              required: ["isGenuineQuestion"]
            }
          }
        });

        const parsedLearn = JSON.parse(learnEval.text || "{}");
        if (parsedLearn.isGenuineQuestion) {
          if (parsedLearn.matchedId) {
            const matchedFaq = faqBuilderPool.find(f => f.id === parsedLearn.matchedId);
            if (matchedFaq && matchedFaq.status === 'tracking') {
              matchedFaq.occurrenceCount += 1;
              matchedFaq.lastOccurrence = new Date().toISOString();
              
              if (matchedFaq.occurrenceCount >= 10) {
                matchedFaq.status = 'added';
                kbSources.push({
                  id: `kb-auto-${Date.now()}`,
                  title: `Learned FAQ: ${matchedFaq.question}`,
                  type: 'text',
                  content: matchedFaq.suggestedAnswer,
                  charCount: matchedFaq.suggestedAnswer.length,
                  dateLearned: new Date().toISOString()
                });
              }
            }
          } else if (parsedLearn.draftedQuestion && parsedLearn.draftedAnswer) {
            const exists = faqBuilderPool.some(f => f.question.toLowerCase() === parsedLearn.draftedQuestion.toLowerCase());
            if (!exists) {
              faqBuilderPool.push({
                id: `tracked-${Date.now()}`,
                question: parsedLearn.draftedQuestion,
                suggestedAnswer: parsedLearn.draftedAnswer,
                occurrenceCount: 1,
                lastOccurrence: new Date().toISOString(),
                status: 'tracking'
              });
            }
          }
        }
      } catch (e) {
        console.error("FAILED SMART LEARNING STREAM LOOP:", e);
      }
    } else {
      // Simulator Fallback checks
      const lower = message.toLowerCase();
      if (lower.includes("paypal") || lower.includes("pay")) {
        const p = faqBuilderPool.find(f => f.id === "faq-paypal");
        if (p && p.status === 'tracking') {
          p.occurrenceCount += 1;
          p.lastOccurrence = new Date().toISOString();
          if (p.occurrenceCount >= 10) {
            p.status = 'added';
            kbSources.push({
              id: `kb-auto-${Date.now()}`,
              title: `Learned FAQ: ${p.question}`,
              type: 'text',
              content: p.suggestedAnswer,
              charCount: p.suggestedAnswer.length,
              dateLearned: new Date().toISOString()
            });
          }
        }
      } else if (lower.includes("international") || lower.includes("ship") || lower.includes("outside")) {
        const p = faqBuilderPool.find(f => f.id === "faq-international");
        if (p && p.status === 'tracking') {
          p.occurrenceCount += 1;
          p.lastOccurrence = new Date().toISOString();
          if (p.occurrenceCount >= 10) {
            p.status = 'added';
            kbSources.push({
              id: `kb-auto-${Date.now()}`,
              title: `Learned FAQ: ${p.question}`,
              type: 'text',
              content: p.suggestedAnswer,
              charCount: p.suggestedAnswer.length,
              dateLearned: new Date().toISOString()
            });
          }
        }
      }
    }
  }

  // Auto-ticketing dispatcher
  if (isEscalated) {
    chatMetrics.autoEscalatedToday = (chatMetrics.autoEscalatedToday || 0) + 1;

    const autoIssue = `[AUTO DISPATCHED FROM AI CHAT STREAM]\nClient expressed: "${message}"\nReason: Detected sentiment was ${evaluatedEmotion}. System triggered automatic handover.`;
    const newTicket: Ticket = {
      id: `TK-${Math.floor(1000 + Math.random() * 9000)}`,
      clientName: "Valued Client",
      email: "chat.transcripts@omnishop.com",
      issue: autoIssue,
      priority: evaluatedEmotion === 'Angry' ? 'critical' : 'high',
      status: 'open',
      dateCreated: new Date().toISOString(),
      detectedEmotion: evaluatedEmotion,
      sourceChannel: 'chat'
    };
    tickets.unshift(newTicket);
  }

  // Answer Generation
  let chatAnswer = "";

  if (image && customImageReply) {
    chatAnswer = customImageReply;
  } else if (isEscalated) {
    if (ai) {
      try {
        const escalationPrompt = 
          `Rewriting customer support escalation notice in matching language "${evaluatedLanguage}". ` +
          `Original: "I understand your frustration. I have escalated your case to our senior support team. You will receive a response within 2 hours. A priority SLA support ticket has been created."`;
        
        const botReply = await ai.models.generateContent({
          model: "gemini-3.5-flash",
          contents: escalationPrompt,
          config: {
            systemInstruction: "You are an expert bilingual customer support representative. Rewrite the escalation message accurately in the requested language. Do not output raw JSON, output friendly user text.",
            temperature: 0.3,
          }
        });
        chatAnswer = botReply.text || "";
      } catch (e) {
        console.error("Failed model-driven bilingual escalation response generation", e);
      }
    }
    
    if (!chatAnswer) {
      if (evaluatedLanguage === 'Spanish') {
        chatAnswer = "Entiendo perfectamente su frustración. He escalado su caso a nuestro equipo de soporte de nivel superior. Recibirá una respuesta en un plazo de 2 horas. Se ha suspendido el chat y abierto un boleto de soporte crítico.";
      } else if (evaluatedLanguage === 'French') {
        chatAnswer = "Je comprends tout à fait votre frustration. J'ai escaladé votre dossier à notre équipe d'assistance de niveau supérieur. Vous recevrez une réponse dans les 2 heures. Un ticket d'assistance prioritaire a été créé.";
      } else if (evaluatedLanguage === 'Hindi') {
        chatAnswer = "मैं आपकी परेशानी समझ सकता हूँ। मैंने आपका मामला हमारी वरिष्ठ सहायता टीम को सौंप दिया है। आपको 2 घंटे के भीतर उत्तर प्राप्त होगा। एक प्राथमिकता SLA समर्थन टिकट स्वचालित रूप से बनाया गया है।";
      } else if (evaluatedLanguage === 'Telugu') {
        chatAnswer = "నేను మీ అసంతృప్తిని అర్థం చేసుకున్నాను. నేను మీ కేసును మా సీనియర్ సపోర్ట్ టీమ్‌కి పంపాను. మీకు 2 గంటల్లోగా సమాధానం లభిస్తుంది. ప్రాధాన్యత SLA మద్దతు టికెట్ సృష్టించబడింది.";
      } else if (evaluatedLanguage === 'Tamil') {
        chatAnswer = "வணக்கம், உங்கள் கோபத்தை நான் புரிந்து கொள்கிறேன். உங்கள் கோரிக்கையை எங்களது மூத்த ஆதரவு குழுவிற்கு அனுப்பியுள்ளேன். 2 மணி நேரத்திற்குள் உங்களுக்கு பதில் கிடைக்கும். முன்னுரிமை SLA ஆதரவு டிக்கெட் உருவாக்கப்பட்டுள்ளது.";
      } else {
        chatAnswer = "I understand your frustration. I have escalated your case to our senior support team. You will receive a response within 2 hours. A priority SLA support ticket has been created.";
      }
    }
  } else {
    if (ai) {
      try {
        let memoryDetailsPrompt = "";
        if (customerName) {
          memoryDetailsPrompt = `ACTIVE CUSTOMER MEMORY PROFILE CONTEXT:\n` +
            `- Customer Name: ${customerName}\n` +
            `- Previous Issue History: ${customerMemory || "None"}\n` +
            `You must address them by their name "${customerName}" natively and acknowledge their history context or express gladness that they are back in your opening sentence of greeting/help. Make it incredibly warm.`;
        }

        const completionPrompt = 
          `User Message: "${message}"\n\n` +
          `CONTEXT GROUNDINGS REFERENCE FILES:\n${groundingContext || "No reference matching. Reply using default e-commerce help desk knowledge policies."}\n\n` +
          (memoryDetailsPrompt ? `${memoryDetailsPrompt}\n\n` : "") +
          `Your output MUST answer helpful, specific details and match exactly the customer's language (${evaluatedLanguage}). Translate response flawlessly.`;

        const botReply = await ai.models.generateContent({
          model: "gemini-3.5-flash",
          contents: completionPrompt,
          config: {
            systemInstruction: systemInstruction,
            temperature: 0.6,
          }
        });

        chatAnswer = botReply.text || "";
      } catch (completionErr) {
        console.error("Answer generation failed:", completionErr);
      }
    }

    // Grounded Simulator Fallbacks if Gemini is absent or fails
    if (!chatAnswer) {
      if (customerName) {
        if (evaluatedLanguage === 'Hindi') {
          chatAnswer = `नमस्ते ${customerName} जी! आपका फिर से स्वागत है। मुझे याद है कि पिछली बार आपको "${customerMemory || "ऑर्डर संख्या"}" से संबंधित समस्या थी। क्या वह सुलझ गई है? आज मैं आपकी क्या सहायता कर सकता हूँ?`;
        } else if (evaluatedLanguage === 'Telugu') {
          chatAnswer = `నమస్కారం ${customerName} గారు! తిరిగి వచ్చినందుకు చాలా సంతోషం. గతంలో మీకు "${customerMemory || "ఆర్డర్ వివరాలు"}" సమస్య ఉంది. అది పరిష్కరించబడిందా? ఈరోజు నేను మీకు ఏ విధంగా సహాయపడగలను?`;
        } else if (evaluatedLanguage === 'Tamil') {
          chatAnswer = `வணக்கம் ${customerName}! மீண்டும் வந்தமைக்கு மகிழ்ச்சி. கடந்த முறை உங்களுக்கு "${customerMemory || "ஆர்டர் விவரங்கள்"}" பற்றிய பிரச்சனை இருந்தது. அது இப்போது சரிசெய்யப்பட்டதா? நான் உங்களுக்கு எவ்வாறு உதவ முடியும்?`;
        } else if (evaluatedLanguage === 'Spanish') {
          chatAnswer = `¡Hola de nuevo, ${customerName}! Un placer saludarle. Recordamos que tuvo un inconveniente con "${customerMemory || "su pedido"}". ¿Se ha solucionado correctamente? ¿En qué podemos ayudarle hoy?`;
        } else if (evaluatedLanguage === 'French') {
          chatAnswer = `Ravi de vous revoir, ${customerName}! Nous nous souvenons de votre problème avec "${customerMemory || "votre commande"}". Est-ce résolu? Comment puis-je vous aider aujourd'hui?`;
        } else {
          chatAnswer = `Welcome back, ${customerName}! I remember you had an issue with "${customerMemory || "your previous query"}". Is everything resolved now? Let me know how I can assist you today.`;
        }
      } else {
        if (evaluatedLanguage === 'Spanish') {
          chatAnswer = "Entiendo perfectamente su inquietud. He consultado nuestra base de datos para responder de la mejor manera. Por favor comparta su número de orden para procesar la información de envío o reembolso.";
        } else if (evaluatedLanguage === 'French') {
          chatAnswer = "Bonjour! J'ai bien noté votre demande. Veuillez indiquer vos coordonnées de livraison.";
        } else if (evaluatedLanguage === 'Hindi') {
          chatAnswer = "नमस्ते! मुझे आपकी सहायता करने में बहुत ख़ुशी होगी। क्या आप मुझे अपना ऑर्डर नंबर बता सकते हैं ताकि मैं विवरण खोज सकूँ?";
        } else if (evaluatedLanguage === 'Telugu') {
          chatAnswer = "నమస్కారం! మీ సమస్యను నేను అర్థం చేసుకున్నాను. మీకు సహాయం చేయడానికి दయచేసి మీ ఆర్డర్ నంబర్‌ను ఇక్కడ పంచుకోండి.";
        } else if (evaluatedLanguage === 'Tamil') {
          chatAnswer = "வணக்கம்! உங்கள் கோரிக்கையை நான் புரிந்து கொண்டேன். தயவுசெய்து உங்கள் ஆர்டர் எண்ணை பகிரவும், நான் விவரங்களை சரிபார்க்கிறேன்.";
        } else {
          // Default English fallback with GROUNDING matches checks
          if (matches.length > 0) {
            chatAnswer = `I found a matching policy inside our Learned DB files: "${matches[0].title}". \n\n${matches[0].content}\n\nIs there anything else I can assist you with regarding this guidance?`;
          } else {
            chatAnswer = "I'd be happy to help with that! Our Standard shipping is 3-5 days from Sacramento. Let me search details if you can provide your order number!";
          }
        }
      }
    }
  }

  res.json({
    reply: chatAnswer,
    detectedEmotion: evaluatedEmotion,
    languageDetected: evaluatedLanguage,
    escalated: isEscalated
  });
});

// Support /api/chat endpoint redirects
app.post("/api/chat", async (req, res) => {
  const { message, selectedSources } = req.body;
  req.body.message = message || req.body.currentMessage;
  req.body.selectedSources = selectedSources || [];
  
  const originalSend = res.send;
  res.send = function (data) {
    try {
      const parsed = JSON.parse(data);
      parsed.responseText = parsed.reply;
      return originalSend.call(this, JSON.stringify(parsed));
    } catch {
      return originalSend.call(this, data);
    }
  };

  const chatRoute = app._router.stack.find((s: any) => s.route && s.route.path === '/chat');
  if (chatRoute) {
    chatRoute.route.stack[0].handle(req, res);
  } else {
    res.json({ reply: "Service error routing communication routes" });
  }
});

// Setup Vite & static assets
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    console.log("OmniSupport: Setting up Vite Dev Server middlewares...");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    console.log("OmniSupport: Serving static compilation files from dist/...");
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`OmniSupport AI is live on HTTP port ${PORT}`);
  });
}

startServer();
