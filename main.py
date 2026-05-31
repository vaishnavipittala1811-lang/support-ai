import os
import google.generativeai as genai
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Optional

app = FastAPI()

# Enable CORS for ALL origins as requested
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Setup Gemini model
API_KEY = os.environ.get("GEMINI_API_KEY")
if API_KEY:
    genai.configure(api_key=API_KEY)
else:
    print("Warning: GEMINI_API_KEY environment variable is not populated.")

SYSTEM_PROMPT = (
    "You are OmniSupport AI, a professional customer support assistant for an e-commerce company. "
    "You help customers with order tracking, refunds, product issues, complaints, and general queries. "
    "Always be friendly, empathetic and professional. Give specific helpful answers. "
    "If the issue is complex or the customer is angry, tell them you are escalating to a human agent. "
    "Never say you don't know - always try to help."
)

model = genai.GenerativeModel(
    model_name="gemini-1.5-flash",
    system_instruction=SYSTEM_PROMPT
)

class MessageInput(BaseModel):
    role: str # 'user' or 'assistant'/'model'
    text: str

class ChatRequest(BaseModel):
    message: str
    history: List[MessageInput] = []

@app.get("/health")
async def health_endpoint():
    return {"status": "healthy"}

@app.post("/chat")
async def chat_endpoint(payload: ChatRequest):
    if not payload.message:
        raise HTTPException(status_code=400, detail="Missing text message inside request body")

    try:
        # Clean and format history to match the google-generativeai formats
        # Role must be either 'user' or 'model'
        formatted_history = []
        for turn in payload.history:
            role = "user" if turn.role == "user" else "model"
            if turn.text:
                formatted_history.append({
                    "role": role,
                    "parts": [turn.text]
                })

        # Initiate conversational session
        chat_session = model.start_chat(history=formatted_history)
        response = chat_session.send_message(payload.message)
        
        return {"reply": response.text}
    except Exception as e:
        print(f"Error handling chat query: {e}")
        # Return fallback friendly response as requested
        return {"reply": "Sorry, I am having trouble connecting. Please try again."}

if __name__ == "__main__":
    import uvicorn
    # Start the dev backend on live Port 8000
    uvicorn.run(app, host="0.0.0.0", port=8000)
