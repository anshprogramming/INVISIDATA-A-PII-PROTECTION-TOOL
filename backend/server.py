"""
INVISIDATA — PII Protection Backend
====================================
Detection pipeline (runs in order, all results combined):

  ZONE 0  : Document-type classifier  (medical / resume / bank / generic)
  ZONE 1  : Structural zone blurring  (OpenCV — finds bordered boxes & tables)
  ZONE 2  : Header / contact zone     (top-N% of image for resumes)
  ZONE 3  : Comprehensive regex       (char-index mapped → exact boxes)
  ZONE 4  : Label-trigger line blur   (label keyword → whole line + continuations)
  ZONE 5  : Presidio NLP              (PERSON, EMAIL, PHONE … context-aware)
  ZONE 6  : Whole-line safety net     (any line with a strong pattern → full blur)

All auth, OTP, document-management, and session routes are UNCHANGED.
"""

# ── Standard imports ──────────────────────────────────────────────────────────
from fastapi import FastAPI, APIRouter, UploadFile, File, HTTPException, Depends
from fastapi.responses import FileResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient

import os, logging, bcrypt, random, string, smtplib, io, re, shutil, uuid
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from pathlib import Path
from pydantic import BaseModel
from typing import List, Dict, Optional, Tuple, Set
from datetime import datetime, timezone

import cv2
import numpy as np
from PIL import Image
import pytesseract
from pdf2image import convert_from_bytes

# ── Presidio (free, no API key needed) ───────────────────────────────────────
from presidio_analyzer import AnalyzerEngine, PatternRecognizer, Pattern
from presidio_analyzer.nlp_engine import NlpEngineProvider

# ══════════════════════════════════════════════════════════════════════════════
# APP / DB SETUP
# ══════════════════════════════════════════════════════════════════════════════
ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

mongo_url = os.getenv("MONGO_URL", "mongodb://localhost:27017")
client    = AsyncIOMotorClient(mongo_url)
db        = client[os.getenv("DB_NAME", "invisidata")]

app        = FastAPI()
api_router = APIRouter(prefix="/api")
security   = HTTPBearer(auto_error=False)

TEMP_DIR = Path("/tmp/pii_processing")
TEMP_DIR.mkdir(exist_ok=True)

# ══════════════════════════════════════════════════════════════════════════════
# PRESIDIO — ONE-TIME STARTUP BUILD
# ══════════════════════════════════════════════════════════════════════════════
def _build_presidio() -> AnalyzerEngine:
    cfg = {"nlp_engine_name": "spacy",
           "models": [{"lang_code": "en", "model_name": "en_core_web_lg"}]}
    engine   = NlpEngineProvider(nlp_configuration=cfg).create_engine()
    analyzer = AnalyzerEngine(nlp_engine=engine, supported_languages=["en"])
    add      = analyzer.registry.add_recognizer

    # ── Each recognizer uses keyword args to avoid version-mismatch errors ────
    add(PatternRecognizer(
        supported_entity="IN_PAN",
        patterns=[Pattern(name="pan", regex=r'\b[A-Z]{5}[0-9]{4}[A-Z]\b', score=0.9)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="IN_AADHAAR",
        patterns=[Pattern(name="aadhaar", regex=r'\b\d{4}[\s\-]?\d{4}[\s\-]?\d{4}\b', score=0.85)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="IN_VOTER",
        patterns=[Pattern(name="voter", regex=r'\b[A-Z]{3}[0-9]{7}\b', score=0.8)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="IN_PASS",
        patterns=[Pattern(name="passport", regex=r'\b[A-Z]{1,2}[0-9]{6,7}\b', score=0.75)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="IN_PHONE",
        patterns=[Pattern(name="in_phone", regex=r'\b(?:\+91[\s\-]?)?[6-9]\d{9}\b', score=0.85)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="IN_IFSC",
        patterns=[Pattern(name="ifsc", regex=r'\b[A-Z]{4}0[A-Z0-9]{6}\b', score=0.9)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="IN_MICR",
        patterns=[Pattern(name="micr", regex=r'(?<!\d)\d{9}(?!\d)', score=0.7)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="BANK_ACC",
        patterns=[Pattern(name="bank_acc", regex=r'\b\d{11,18}\b', score=0.7)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="UHID",
        patterns=[Pattern(name="uhid",
            regex=r'\b(?:UHID|UHD|OPD|IPD|CR)\s*(?:No\.?)?\s*[:\-]?\s*[A-Z0-9\/\-]+',
            score=0.85)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="IN_DOB",
        patterns=[Pattern(name="dob",
            regex=(r'\b\d{1,2}[/\-]\d{1,2}[/\-]\d{2,4}\b'
                   r'|\b\d{4}[/\-]\d{2}[/\-]\d{2}\b'
                   r'|\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)'
                   r'\w*\s+\d{4}\b'),
            score=0.75)],
        supported_language="en"))

    add(PatternRecognizer(
        supported_entity="TXN_REF",
        patterns=[Pattern(name="txn_ref",
            regex=r'\b(?:IMPS|NEFT|RTGS|UPI|NACH|MAC|UTR)[A-Z0-9\/\-]{6,}\b',
            score=0.85)],
        supported_language="en"))

    return analyzer

try:
    PRESIDIO = _build_presidio()
    logging.info("Presidio ready.")
except Exception as _pe:
    PRESIDIO = None
    logging.error(f"Presidio init failed: {_pe}")

PRESIDIO_ENTITIES = [
    # High-precision entities only — DATE_TIME and LOCATION removed
    # as they produce too many false positives on document text
    "PERSON", "EMAIL_ADDRESS", "PHONE_NUMBER", "CREDIT_CARD", "US_SSN",
    "IP_ADDRESS", "IBAN_CODE",
    "IN_PAN", "IN_AADHAAR", "IN_VOTER", "IN_PASS", "IN_PHONE",
    "IN_IFSC", "IN_MICR", "BANK_ACC", "UHID", "IN_DOB", "TXN_REF",
]

# ══════════════════════════════════════════════════════════════════════════════
# REGEX PATTERN LIBRARY
# ══════════════════════════════════════════════════════════════════════════════
REGEX_PII: Dict[str, str] = {
    # ── IDs ──────────────────────────────────────────────────────────────────
    # PAN: strict 10-char format AAAAA9999A — very specific, low false-positive
    "pan":          r'\b[A-Z]{5}[0-9]{4}[A-Z]\b',
    # Aadhaar: 12-digit in groups — only match with separators to avoid bare 12-digit numbers
    "aadhaar":      r'\b\d{4}[\s\-]\d{4}[\s\-]\d{4}\b',
    # Voter ID: 3 letters + 7 digits — exact format
    "voter_id":     r'\b[A-Z]{3}[0-9]{7}\b',
    # Passport: must be preceded by label keyword to avoid false hits on codes
    "passport":     r'(?i)(?:passport\s*(?:no\.?|number|#)\s*[:\-]?\s*)[A-Z]{1,2}[0-9]{6,7}\b',
    # Driving licence: very specific long format
    "driving_lic":  r'\b[A-Z]{2}\d{2}\s?\d{4}\s?\d{7}\b',
    # ── Finance ───────────────────────────────────────────────────────────────
    # Account number: only match when preceded by account/a/c label to avoid bare long numbers
    "account_no":   r'(?i)(?:a[\/\.]?c\.?\s*(?:no\.?|number|#)?|account\s*(?:no\.?|number|#))\s*[:\-]?\s*(\d{9,18})',
    # IFSC: 4 letters + 0 + 6 alphanumeric — very specific bank code format
    "ifsc":         r'\b[A-Z]{4}0[A-Z0-9]{6}\b',
    # MICR: 9-digit code — only match when preceded by MICR label
    "micr":         r'(?i)(?:micr\s*(?:code|no\.?)?\s*[:\-]?\s*)(\d{9})\b',
    # Credit card: 4 groups of 4 with separators — very specific
    "credit_card":  r'\b\d{4}[\s\-]\d{4}[\s\-]\d{4}[\s\-]\d{4}\b',
    # SSN: US format with dashes — very specific
    "ssn":          r'\b\d{3}\-\d{2}\-\d{4}\b',
    # Transaction refs: must start with known banking prefix
    "txn_ref":      r'\b(?:IMPS|NEFT|RTGS|UPI|NACH|UTR)[A-Z0-9\/\-]{6,}\b',
    # ── Contact ───────────────────────────────────────────────────────────────
    # Email: standard format — very specific
    "email":        r'\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b',
    # Indian phone: must start with 6-9 and be exactly 10 digits (optionally +91 prefix)
    "phone_in":     r'\b(?:\+91[\s\-]?)[6-9]\d{9}\b|\b[6-9]\d{9}\b',
    # International phone: must have + prefix with country code
    "phone_intl":   r'\+(?!91)\d{1,3}[\s\-]\d{6,12}',
    # ── Dates — only specific formats with label context or text month ────────
    # Date with text month: unambiguous, e.g. "12 Jan 2024"
    "date_text":    r'\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+\d{4}\b',
    # ISO date: unambiguous YYYY-MM-DD format
    "date_ymd":     r'\b(?:19|20)\d{2}[/\-](?:0[1-9]|1[0-2])[/\-](?:0[1-9]|[12]\d|3[01])\b',
    # ── Medical IDs ───────────────────────────────────────────────────────────
    # UHID/OPD/IPD: must have the keyword prefix — specific hospital ID format
    "uhid":         r'\b(?:UHID|UHD|OPD\s*No|IPD\s*No|CR\s*No)\s*[:\-]?\s*[A-Z0-9\/\-]+',
    # Medical registration: must have label prefix
    "med_reg":      r'\bMedical\s*Reg(?:istration)?\s*(?:No\.?)?\s*[:\-]?\s*\d+\b',
    # Age/Gender combo: specific pattern "25Y/Male" or "25Yrs/F" — unambiguous
    "age_gender":   r'\b\d{1,3}\s*[Yy](?:rs?\.?)?\s*[\/,]\s*(?:Male|Female|Other|M|F)\b',
    # ── Address ───────────────────────────────────────────────────────────────
    # Pincode: only match with "Pin" / "Pincode" label prefix — not bare 6-digit numbers
    "pincode":      r'\bPin(?:code)?\s*[:\-]?\s*\d{6}\b',
    # Address keywords: specific structural markers
    "address_kw":   r'\b(?:FLAT|PLOT|H\.?NO\.?|HOUSE\s*NO|DOOR\s*NO)\s+[\w\d\-\/,]+\b',
    # ── Network ───────────────────────────────────────────────────────────────
    # IP address: all four octets in valid range
    "ip_addr":      r'\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b',
    # ── Vehicle ───────────────────────────────────────────────────────────────
    # Vehicle registration: standard Indian format like MH12AB1234
    "vehicle_reg":  r'\b[A-Z]{2}[\s\-]?\d{2}[\s\-][A-Z]{1,2}[\s\-]\d{4}\b',
}

# ══════════════════════════════════════════════════════════════════════════════
# LABEL TRIGGERS  →  (regex, extra_continuation_lines)
# Any line matching the regex gets the ENTIRE line blurred + next N non-label lines
# ══════════════════════════════════════════════════════════════════════════════
LABEL_TRIGGERS: List[Tuple[str, int]] = [
    # ── Name / relationship — require colon/dash separator to confirm it is a form label ──
    (r'\b(?:patient\s*name|full\s*name|account\s*(?:name|holder))\s*[:\-]',   1),
    (r'\b(?:w[\/\.]?o|d[\/\.]?o|s[\/\.]?o|c[\/\.]?o)\b',                     1),
    (r'\b(?:father|mother|husband|wife|spouse|guardian|nominee)\s*(?:name)?\s*[:\-]', 1),
    # ── Contact — require label + colon separator ─────────────────────────────
    (r'\b(?:mobile|phone|telephone|contact)\s*(?:no\.?|number|#)?\s*[:\-]',   1),
    (r'\b(?:e[\-\.]?mail)\s*(?:id|address|#)?\s*[:\-]',                       1),
    # ── ID numbers — specific label + separator required ──────────────────────
    (r'\bpan\s*(?:no\.?|number|card)?\s*[:\-]',                               1),
    (r'\b(?:aadhaar|aadhar|uid)\s*(?:no\.?|number|card)?\s*[:\-]',            1),
    (r'\bpassport\s*(?:no\.?|number)?\s*[:\-]',                               1),
    (r'\b(?:voter\s*(?:id|card)|driving\s*licen[sc]e)\s*(?:no\.?)?\s*[:\-]',  1),
    (r'\b(?:uhid|uhd)\s*(?:no\.?|#)?\s*[:\-]',                               1),
    (r'\b(?:patient\s*(?:id|no)|registration\s*(?:no|#)|file\s*no)\s*[:\-]',  1),
    (r'\bmedical\s*reg(?:istration)?\s*(?:no|number)?\s*[:\-]',               1),
    # ── Medical — doctor/consultant labels with colon ─────────────────────────
    (r'\b(?:doctor|consultant|physician|referring\s*doctor)\s*[:\-]',         1),
    (r'\b(?:date\s*of\s*birth|d\.?o\.?b\.?|birth\s*date)\s*[:\-]',           1),
    (r'\b(?:age\s*[\/]\s*sex|patient\s*age)\s*[:\-]',                         1),
    (r'\b(?:consult(?:ation)?\s*(?:date|time))\s*[:\-]',                      1),
    # ── Banking — specific label + separator ─────────────────────────────────
    (r'\b(?:account\s*(?:no|number|#)|a\/?c\s*(?:no)?)\s*[:\-]',             1),
    (r'\bcif\s*(?:no)?\s*[:\-]',                                              1),
    (r'\b(?:ifs\s*code|ifsc)\s*[:\-]',                                        1),
    (r'\b(?:micr|micr\s*code)\s*[:\-]',                                       1),
    # ── Address — require separator, blur up to 3 continuation lines ─────────
    (r'\b(?:address|permanent\s*address|present\s*address|'
     r'residential\s*address|home\s*address)\s*[:\-]',                         3),
    # ── Hindi labels ─────────────────────────────────────────────────────────
    (r'(?:उपनाम|दिया\s*गया\s*नाम|जन्मतिथि|पिता|माता|पता)',                  1),
]

# High-confidence single-line patterns → blur entire line when found
# Only keep patterns that are unambiguously PII with very low false-positive rates
WHOLE_LINE_TRIGGERS: List[Tuple[str, str]] = [
    # Email: extremely specific, almost never a false positive
    (r'\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b',   "email_line"),
    # Indian phone with +91 prefix: unambiguous
    (r'\b\+91[\s\-]?[6-9]\d{9}\b',                               "phone_line"),
    # IFSC: 4-letter bank code + 0 + 6 chars — very specific
    (r'\b[A-Z]{4}0[A-Z0-9]{6}\b',                                    "ifsc_line"),
    # PAN card: 5 letters + 4 digits + 1 letter — very specific
    (r'\b[A-Z]{5}[0-9]{4}[A-Z]\b',                                   "pan_line"),
    # Aadhaar with separators only: 4-4-4 with space/dash — unambiguous
    (r'\b\d{4}[\s\-]\d{4}[\s\-]\d{4}\b',                        "aadhaar_line"),
    # Transaction references with known banking prefix
    (r'\b(?:IMPS|NEFT|RTGS|UPI|NACH|UTR)[A-Z0-9\/\-]{6,}\b',     "txn_line"),
    # Age/gender combo: e.g. "25Yrs/Male" — very specific medical PII
    (r'\b\d{1,3}\s*[Yy]rs?\s*[,\/]\s*(?:Male|Female)\b',        "agegen_line"),
]

# ══════════════════════════════════════════════════════════════════════════════
# DOCUMENT TYPE KEYWORDS
# ══════════════════════════════════════════════════════════════════════════════
MEDICAL_KW  = {'prescription','hospital','clinic','patient','doctor','diagnosis',
               'medicine','tablet','capsule','dose','opd','ipd','uhid','vitals',
               'investigations','pathology','pharmacy','rx','bp','pulse','spo2',
               'chest','paras','health','consultation','physician','treatment'}

RESUME_KW   = {'resume','curriculum','vitae','education','experience','skills',
               'projects','internship','achievements','objective','summary',
               'certifications','work experience','references','linkedin',
               'github','gpa','cgpa','technical skills','soft skills',
               'professional experience','academic background','profile'}

BANK_KW     = {'statement','account','balance','debit','credit','transaction',
               'ifsc','micr','branch','deposit','withdrawal','cif','sbi',
               'hdfc','icici','axis','kotak','pnb','canara','ubi','bank of'}

# ══════════════════════════════════════════════════════════════════════════════
# PYDANTIC MODELS  (UNCHANGED)
# ══════════════════════════════════════════════════════════════════════════════
class RegisterRequest(BaseModel):
    full_name:str; username:str; email:str; phone:str
    password:str;  email_otp_token:str

class LoginRequest(BaseModel):
    email:str; password:str

class UserOut(BaseModel):
    user_id:str; username:str; email:str
    full_name:Optional[str]=""; phone:Optional[str]=""

class AuthResponse(BaseModel):
    token:str; user:UserOut

class PIIDetectionResult(BaseModel):
    file_id:str; original_filename:str; detected_pii:Dict[str,int]
    total_pii_found:int; processed_at:str; blurred_image_path:str

class CustomBlurBox(BaseModel):
    x: float; y: float; w: float; h: float   # canvas-normalised [0..1]

class CustomBlurRequest(BaseModel):
    file_id: str          # from PIIDetectionResult
    boxes: List[CustomBlurBox]
    label: Optional[str] = "custom"

class DocumentRecord(BaseModel):
    file_id:str; original_filename:str; detected_pii:Dict[str,int]
    total_pii_found:int; processed_at:str

class DocumentListResponse(BaseModel):
    documents:List[DocumentRecord]

class SendEmailOTPRequest(BaseModel):  email:str
class VerifyEmailOTPRequest(BaseModel): email:str; otp:str
class SendOTPRequest(BaseModel):       phone:str
class VerifyOTPRequest(BaseModel):
    phone:str; otp:str; username:Optional[str]=None

# ══════════════════════════════════════════════════════════════════════════════
# AUTH HELPERS  (UNCHANGED)
# ══════════════════════════════════════════════════════════════════════════════
def hash_password(p): return bcrypt.hashpw(p.encode(), bcrypt.gensalt()).decode()
def verify_password(p,h): return bcrypt.checkpw(p.encode(), h.encode())

async def get_current_user(creds:HTTPAuthorizationCredentials=Depends(security)):
    if not creds: return None
    return await db.sessions.find_one({"token": creds.credentials})

async def require_user(creds:HTTPAuthorizationCredentials=Depends(security)):
    user = await get_current_user(creds)
    if not user: raise HTTPException(401, "Authentication required.")
    return user

def generate_otp(n=6): return ''.join(random.choices(string.digits, k=n))

def normalize_phone(p:str)->str:
    p = re.sub(r'[\s\-\(\)]','',p)
    if p.startswith('0'):   p = '+91'+p[1:]
    elif not p.startswith('+'):
        p = '+91'+p if len(p)==10 else '+'+p
    return p

# ══════════════════════════════════════════════════════════════════════════════
# EMAIL OTP  (UNCHANGED)
# ══════════════════════════════════════════════════════════════════════════════
def send_email_otp_smtp(to:str, otp:str, name:str=""):
    host=os.getenv("SMTP_HOST","smtp.gmail.com"); port=int(os.getenv("SMTP_PORT","587"))
    user=os.getenv("SMTP_USER","");  pwd=os.getenv("SMTP_PASS","")
    frm =os.getenv("SMTP_FROM",user)
    if not user or not pwd:
        logging.warning(f"[DEV] OTP for {to}: {otp}"); return False
    greeting = f"Hi {name}," if name else "Hello,"
    body = (
        "<div style='font-family:Arial,sans-serif;max-width:480px;margin:0 auto;"
        "background:#f9f9f9;border-radius:12px;padding:32px;'>"
        "<h2 style='color:#667eea;text-align:center;letter-spacing:2px;'>INVISIDATA</h2>"
        f"<p>{greeting}</p><p>Your verification code:</p>"
        "<div style='text-align:center;margin:24px 0;'>"
        f"<span style='font-size:36px;font-weight:700;letter-spacing:10px;"
        f"color:#667eea;background:#eef2ff;padding:14px 24px;border-radius:10px;'>"
        f"{otp}</span></div>"
        "<p style='color:#888;font-size:13px;'>Expires in 10 minutes. Do not share.</p>"
        "<p style='color:#aaa;font-size:11px;text-align:center;'>"
        "&#169; INVISIDATA — GDPR &amp; HIPAA Compliance</p></div>"
    )
    msg=MIMEMultipart("alternative")
    msg["Subject"]=f"INVISIDATA — Code: {otp}"; msg["From"]=f"INVISIDATA <{frm}>"; msg["To"]=to
    msg.attach(MIMEText(body,"html"))
    try:
        with smtplib.SMTP(host,port) as s:
            s.ehlo(); s.starttls(); s.login(user,pwd); s.sendmail(frm,to,msg.as_string())
        return True
    except Exception as e:
        logging.error(f"SMTP: {e}"); return False

# ══════════════════════════════════════════════════════════════════════════════
# AUTH ROUTES  (UNCHANGED)
# ══════════════════════════════════════════════════════════════════════════════
@api_router.post("/send-email-otp")
async def send_email_otp(body:SendEmailOTPRequest):
    email=body.email.lower().strip()
    if not re.match(r'^[^@\s]+@[^@\s]+\.[^@\s]+$',email):
        raise HTTPException(400,"Invalid email.")
    if await db.users.find_one({"email":email}):
        raise HTTPException(409,"Email already registered.")
    otp=generate_otp(6); exp=datetime.now(timezone.utc).timestamp()+600
    await db.email_otps.update_one({"email":email},
        {"$set":{"otp":otp,"expires_at":exp,"attempts":0,"verified":False}},upsert=True)
    sent=send_email_otp_smtp(email,otp)
    r={"message":"OTP sent.","email":email}
    if not sent: r["dev_otp"]=otp
    return r

@api_router.post("/verify-email-otp")
async def verify_email_otp(body:VerifyEmailOTPRequest):
    email=body.email.lower().strip()
    rec=await db.email_otps.find_one({"email":email})
    if not rec: raise HTTPException(400,"No OTP found.")
    if datetime.now(timezone.utc).timestamp()>rec["expires_at"]:
        await db.email_otps.delete_one({"email":email}); raise HTTPException(400,"OTP expired.")
    if rec.get("attempts",0)>=5:
        await db.email_otps.delete_one({"email":email}); raise HTTPException(400,"Too many attempts.")
    if rec["otp"]!=body.otp.strip():
        await db.email_otps.update_one({"email":email},{"$inc":{"attempts":1}})
        raise HTTPException(400,f"Wrong OTP. {4-rec.get('attempts',0)} left.")
    tok=str(uuid.uuid4())
    await db.email_otps.update_one({"email":email},
        {"$set":{"verified":True,"verification_token":tok}})
    return {"message":"Email verified.","verification_token":tok}

@api_router.post("/register", response_model=AuthResponse)
async def register(body:RegisterRequest):
    if len(body.full_name.strip())<2: raise HTTPException(400,"Name too short.")
    if len(body.username.strip())<2:  raise HTTPException(400,"Username too short.")
    if len(body.password)<6:          raise HTTPException(400,"Password too short.")
    email=body.email.lower().strip()
    if await db.users.find_one({"email":email}): raise HTTPException(409,"Already registered.")
    rec=await db.email_otps.find_one({"email":email})
    if not rec or not rec.get("verified"):  raise HTTPException(400,"Email not verified.")
    if rec.get("verification_token")!=body.email_otp_token: raise HTTPException(400,"Bad token.")
    if datetime.now(timezone.utc).timestamp()>rec.get("expires_at",0): raise HTTPException(400,"Token expired.")
    uid=str(uuid.uuid4()); phone=body.phone.strip()
    await db.users.insert_one({"user_id":uid,"full_name":body.full_name.strip(),
        "username":body.username.strip(),"email":email,"phone":phone,
        "password_hash":hash_password(body.password),"email_verified":True,
        "auth_method":"email","created_at":datetime.now(timezone.utc).isoformat()})
    await db.email_otps.delete_one({"email":email})
    tok=str(uuid.uuid4())
    await db.sessions.insert_one({"token":tok,"user_id":uid,"username":body.username.strip(),
        "email":email,"full_name":body.full_name.strip(),"phone":phone})
    return AuthResponse(token=tok, user=UserOut(user_id=uid,username=body.username.strip(),
        email=email,full_name=body.full_name.strip(),phone=phone))

@api_router.post("/login", response_model=AuthResponse)
async def login(body:LoginRequest):
    user=await db.users.find_one({"email":body.email.lower().strip()})
    if not user or not verify_password(body.password,user["password_hash"]):
        raise HTTPException(401,"Invalid credentials.")
    tok=str(uuid.uuid4())
    await db.sessions.insert_one({"token":tok,"user_id":user["user_id"],
        "username":user["username"],"email":user["email"],
        "full_name":user.get("full_name",""),"phone":user.get("phone","")})
    return AuthResponse(token=tok, user=UserOut(user_id=user["user_id"],
        username=user["username"],email=user["email"],
        full_name=user.get("full_name",""),phone=user.get("phone","")))

@api_router.get("/me", response_model=UserOut)
async def me(u:dict=Depends(require_user)):
    return UserOut(user_id=u["user_id"],username=u["username"],email=u["email"],
                   full_name=u.get("full_name",""),phone=u.get("phone",""))

@api_router.post("/send-otp")
async def send_otp(body:SendOTPRequest):
    phone=normalize_phone(body.phone)
    if not re.match(r'^\+\d{10,15}$',phone): raise HTTPException(400,"Invalid phone.")
    otp=generate_otp(); exp=datetime.now(timezone.utc).timestamp()+300
    await db.otps.update_one({"phone":phone},
        {"$set":{"otp":otp,"expires_at":exp,"attempts":0}},upsert=True)
    sid=os.getenv("TWILIO_ACCOUNT_SID",""); stok=os.getenv("TWILIO_AUTH_TOKEN","")
    sfrom=os.getenv("TWILIO_PHONE_NUMBER","")
    if sid and stok and sfrom:
        try:
            from twilio.rest import Client
            Client(sid,stok).messages.create(
                body=f"INVISIDATA code: {otp}. Valid 5 mins.",from_=sfrom,to=phone)
        except Exception as e: logging.error(f"Twilio:{e}")
    else: logging.warning(f"[DEV] OTP {phone}: {otp}")
    r={"message":"OTP sent.","phone":phone}
    if not (sid and stok and sfrom): r["dev_otp"]=otp
    return r

@api_router.post("/verify-otp", response_model=AuthResponse)
async def verify_otp(body:VerifyOTPRequest):
    phone=normalize_phone(body.phone)
    rec=await db.otps.find_one({"phone":phone})
    if not rec: raise HTTPException(400,"No OTP sent.")
    if datetime.now(timezone.utc).timestamp()>rec["expires_at"]:
        await db.otps.delete_one({"phone":phone}); raise HTTPException(400,"Expired.")
    if rec.get("attempts",0)>=5:
        await db.otps.delete_one({"phone":phone}); raise HTTPException(400,"Too many attempts.")
    if rec["otp"]!=body.otp.strip():
        await db.otps.update_one({"phone":phone},{"$inc":{"attempts":1}})
        raise HTTPException(400,f"Wrong. {4-rec.get('attempts',0)} left.")
    await db.otps.delete_one({"phone":phone})
    ex=await db.users.find_one({"phone":phone})
    if ex:   uid=ex["user_id"]; uname=ex["username"]; email=ex.get("email","")
    else:
        uname=body.username.strip() if body.username else f"user_{phone[-4:]}"
        uid=str(uuid.uuid4()); email=""
        await db.users.insert_one({"user_id":uid,"username":uname,"phone":phone,
            "email":email,"password_hash":"","auth_method":"phone",
            "created_at":datetime.now(timezone.utc).isoformat()})
    tok=str(uuid.uuid4())
    await db.sessions.insert_one({"token":tok,"user_id":uid,
        "username":uname,"email":email,"phone":phone})
    return AuthResponse(token=tok,user=UserOut(user_id=uid,username=uname,email=email))

# ══════════════════════════════════════════════════════════════════════════════
# DOCUMENT ROUTES  (UNCHANGED)
# ══════════════════════════════════════════════════════════════════════════════
@api_router.get("/my-documents", response_model=DocumentListResponse)
async def get_my_documents(u:dict=Depends(require_user)):
    cur=db.documents.find({"user_id":u["user_id"]},{"_id":0}).sort("processed_at",-1)
    return DocumentListResponse(documents=await cur.to_list(100))

@api_router.delete("/my-documents/{file_id}")
async def delete_document(file_id:str, u:dict=Depends(require_user)):
    rec=await db.documents.find_one({"file_id":file_id,"user_id":u["user_id"]})
    if not rec: raise HTTPException(404,"Not found.")
    await db.documents.delete_one({"file_id":file_id})
    for suf in ["_blurred.png","_original.png"]:
        fp=TEMP_DIR/f"{file_id}{suf}"
        if fp.exists(): fp.unlink()
    return {"message":"Deleted."}

@api_router.get("/download/{file_id}")
async def download_blurred(file_id:str):
    fp=TEMP_DIR/f"{file_id}_blurred.png"
    if not fp.exists(): raise HTTPException(404,"File not found.")
    return FileResponse(path=fp,media_type="image/png",filename=f"blurred_{file_id}.png")

@api_router.get("/original/{file_id}")
async def view_original(file_id:str, u:dict=Depends(require_user)):
    rec=await db.documents.find_one({"file_id":file_id,"user_id":u["user_id"]})
    if not rec: raise HTTPException(404,"Not found.")
    fp=TEMP_DIR/f"{file_id}_original.png"
    if not fp.exists(): raise HTTPException(404,"File gone from disk.")
    return FileResponse(path=fp,media_type="image/png",filename=f"original_{file_id}.png")

# ══════════════════════════════════════════════════════════════════════════════
# ██████████████████  PII ENGINE  ████████████████████████████████████████████
# ══════════════════════════════════════════════════════════════════════════════

# ── OCR helper ────────────────────────────────────────────────────────────────
def _ocr(img_cv) -> Tuple[List[dict], List[dict]]:
    """
    Returns (word_boxes, line_boxes).
    word_boxes  — individual OCR tokens with pixel coords
    line_boxes  — tokens merged into full lines
    """
    data = pytesseract.image_to_data(img_cv, output_type=pytesseract.Output.DICT,
                                     config='--psm 6 --oem 3')
    words: List[dict] = []
    for i in range(len(data['text'])):
        if int(data['conf'][i]) > 15 and data['text'][i].strip():
            words.append({'text': data['text'][i].strip(),
                          'x': data['left'][i],  'y': data['top'][i],
                          'w': data['width'][i],  'h': data['height'][i]})

    # Merge into lines (same-Y ± 12px, horizontal gap < 30px)
    lines: List[dict] = []
    i = 0
    while i < len(words):
        c = words[i]; mt=c['text']; xs=c['x']; y=c['y']; xe=c['x']+c['w']; ht=c['h']
        j = i+1
        while j < len(words):
            n = words[j]
            if abs(n['y']-y) < 12 and (n['x']-xe) < 30:
                mt += ' '+n['text']; xe=n['x']+n['w']; ht=max(ht,n['h']); j+=1
            else: break
        lines.append({'text':mt,'x':xs,'y':y,'w':xe-xs,'h':ht})
        i = j
    return words, lines


# ── Char-index helpers ────────────────────────────────────────────────────────
def _index(boxes:List[dict]) -> Tuple[str, List[Tuple[int,int,int]]]:
    txt = ' '.join(b['text'] for b in boxes)
    segs: List[Tuple[int,int,int]] = []
    pos = 0
    for i,b in enumerate(boxes):
        ln=len(b['text']); segs.append((pos,pos+ln,i)); pos+=ln+1
    return txt, segs

def _hit(start:int, end:int, segs:List[Tuple[int,int,int]],
         boxes:List[dict]) -> List[dict]:
    return [boxes[i] for s,e,i in segs if s<end and e>start]


# ══════════════════════════════════════════════════════════════════════════════
# ZONE 0  —  Document type classifier
# ══════════════════════════════════════════════════════════════════════════════
def classify_doc(line_boxes:List[dict]) -> str:
    """Returns 'medical' | 'resume' | 'bank' | 'generic'."""
    full = ' '.join(b['text'] for b in line_boxes).lower()
    scores = {
        'medical': sum(1 for k in MEDICAL_KW if k in full),
        'resume':  sum(1 for k in RESUME_KW  if k in full),
        'bank':    sum(1 for k in BANK_KW    if k in full),
    }
    best, val = max(scores.items(), key=lambda x: x[1])
    return best if val >= 2 else 'generic'


# ══════════════════════════════════════════════════════════════════════════════
# ZONE 1  —  Structural zone blurring  (OpenCV bordered box detection)
# ONLY used for medical documents where the patient info box is clearly bordered.
# For all other doc types this zone is disabled to prevent over-blurring.
# ══════════════════════════════════════════════════════════════════════════════
def _zone_structural(img_cv, doc_type:str, line_boxes:List[dict]) -> List[Tuple[int,int,int,int]]:
    """
    Returns list of (x,y,w,h) rectangles to blackout.
    Restricted to medical documents only, and only when the bordered box
    contains confirmed PII keywords (name, dob, uhid, phone, etc.).
    All other document types return empty — regex/NLP zones handle them.
    """
    zones: List[Tuple[int,int,int,int]] = []

    # Only apply structural blurring to medical docs where patient info boxes
    # are a reliable signal. For resume/bank/generic this zone caused too many
    # false positives by blurring content tables, invoice grids, etc.
    if doc_type != 'medical':
        return zones

    H, W = img_cv.shape[:2]
    gray = cv2.cvtColor(img_cv, cv2.COLOR_BGR2GRAY)
    blur  = cv2.GaussianBlur(gray, (3,3), 0)
    edges = cv2.Canny(blur, 50, 150)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3,3))
    dilated = cv2.dilate(edges, kernel, iterations=2)
    contours, _ = cv2.findContours(dilated, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    # PII keywords that confirm a bordered box contains patient info
    PII_BOX_KW = re.compile(
        r'\b(?:patient|name|dob|birth|uhid|uhd|opd|ipd|age|sex|gender|'
        r'mobile|phone|address|diagnosis|doctor|consultant)\b', re.I)

    rect_boxes: List[Tuple[int,int,int,int]] = []
    for c in contours:
        peri = cv2.arcLength(c, True)
        approx = cv2.approxPolyDP(c, 0.02*peri, True)
        if len(approx) == 4:
            x,y,w,h = cv2.boundingRect(c)
            area_ratio = (w*h)/(W*H)
            if 0.04 < area_ratio < 0.55 and w > W*0.3:
                rect_boxes.append((x,y,w,h))

    rect_boxes.sort(key=lambda b: b[1])

    # Build a lookup: which line_boxes fall inside each rect_box
    def box_has_pii(rx,ry,rw,rh) -> bool:
        """True if any OCR line inside this rect matches a PII keyword."""
        for lb in line_boxes:
            lx,ly = lb['x'], lb['y']
            if rx <= lx <= rx+rw and ry <= ly <= ry+rh:
                if PII_BOX_KW.search(lb['text']):
                    return True
        return False

    # Only include the top 1-2 bordered boxes that actually contain PII keywords
    added = 0
    for bx in rect_boxes[:4]:   # check first 4 candidates only
        if bx[1] > H * 0.50:   # skip boxes in bottom half
            break
        if box_has_pii(*bx):
            zones.append(bx)
            added += 1
            if added >= 2:
                break

    return zones


# ══════════════════════════════════════════════════════════════════════════════
# ZONE 2  —  Resume contact section  (signal-based, not position-based)
# Only blur lines that actually contain a detectable PII signal, not by Y-position.
# ══════════════════════════════════════════════════════════════════════════════
def _zone_resume_header(line_boxes:List[dict], img_h:int) -> List[dict]:
    """
    For resumes: only blur lines that contain an actual PII signal
    (phone number, email, linkedin URL, github URL, +91 prefix).
    Does NOT blur lines just because they are near the top of the page.
    """
    out: List[dict] = []
    # Strict contact signals — must actually contain verifiable PII
    contact_signal = re.compile(
        r'(?:'
        r'\b\+91[\s\-]?[6-9]\d{9}\b'            # Indian phone with +91
        r'|[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}'  # email
        r'|linkedin\.com\/in\/'                    # LinkedIn profile URL
        r'|github\.com\/'                           # GitHub profile URL
        r'|\bportfolio\.\w+'                       # portfolio site
        r')', re.I)
    for lb in line_boxes[:12]:   # only check first 12 lines (header area)
        if contact_signal.search(lb['text']):
            out.append(lb)
    return out


# ══════════════════════════════════════════════════════════════════════════════
# ZONE 3  —  Comprehensive regex (char-index mapped)
# ══════════════════════════════════════════════════════════════════════════════
def _zone_regex(word_boxes:List[dict], line_boxes:List[dict]) -> List[Tuple[dict,str]]:
    """Returns list of (box, pii_type). Skips pure section heading lines."""
    hits: List[Tuple[dict,str]] = []
    # Filter out section headings from line_boxes before indexing
    filtered_lines = [lb for lb in line_boxes if not _SECTION_HEADINGS.match(lb['text'].strip())]
    w_txt, w_segs = _index(word_boxes)
    l_txt, l_segs = _index(filtered_lines)

    for ptype, pat in REGEX_PII.items():
        # word-level (precise character mapping)
        for m in re.finditer(pat, w_txt, re.I):
            for b in _hit(m.start(), m.end(), w_segs, word_boxes):
                hits.append((b, ptype))
        # line-level (catches cross-word-boundary spans)
        for m in re.finditer(pat, l_txt, re.I):
            for b in _hit(m.start(), m.end(), l_segs, filtered_lines):
                hits.append((b, ptype))
    return hits



# Words that are NEVER PII values — they are document section headings.
# If a continuation line after a label trigger consists ONLY of these words
# (possibly with a colon), skip blurring it.
_SECTION_HEADINGS = re.compile(
    r'^\s*(?:'
    # Medical section headings
    r'clinical\s*(?:history|findings?)?|findings?|impression|conclusion|'
    r'procedure|technique|assessment|diagnosis|prescription|'
    r'recommendations?|summary|report|investigation|examination|'
    r'radiology|pathology|histology|'
    # Anatomy / organ headings
    r'brain|head(?:\s*(?:&|and)\s*neck)?|thorax|chest|abdomen(?:\s*(?:&|and)\s*pelvis)?|'
    r'pelvis|spine|liver|spleen|kidney|lung|heart|bone|'
    r'soft\s*tissue|lymph\s*node|'
    r'nasopharynx|oropharynx|hypopharynx|'
    # Document section labels (standalone words / phrases)
    r'visit\s*info|patient\s*info|medical\s*(?:cal\s*)?report|'
    r'imaging\s*provided(?:\s*for\s*(?:comparison|correlation)(?:\/\s*\w+)?)?|'
    r'blood\s*glucose(?:\s*level)?|radiotracer(?:\s*(?:dose|&\s*dose))?|'
    r'fdg\s*pet(?:\s*[-–]\s*ct)?|pet\s*[-–]\s*ct|nuclear\s*(?:medicine|imaging)|'
    # Resume section headings
    r'education|experience|skills|objective|projects|certifications|'
    r'professional\s*summary|work\s*history|references?'
    r')\s*[:\-]?\s*$',
    re.I
)

# ══════════════════════════════════════════════════════════════════════════════
# ZONE 4  —  Label-trigger line blurring
# Rules:
#   1. A line must match a LABEL_TRIGGER pattern AND contain a non-empty PII
#      value after the label keyword (e.g. "Name: John Smith" → blur).
#      A bare label ("Name:") with nothing after it → only blur continuations.
#   2. Continuation lines are ONLY blurred when they look like actual PII values
#      (contain digits, email, proper-name-like tokens) — never when they are
#      section headings (Assessment, Diagnosis, Procedure, Brain, Thorax …).
#   3. A line that is itself a section heading is NEVER blurred regardless of
#      what label came before it.
# ══════════════════════════════════════════════════════════════════════════════
# Patterns that indicate a line contains an actual PII value (not just headings)
_PII_VALUE_SIGNALS = re.compile(
    r'(?:'
    r'\b[A-Z][a-z]{1,}(?:\s+[A-Z][a-z]{1,}){0,3}\b'   # Proper name (e.g. "John Smith")
    r'|\b[6-9]\d{9}\b'                                   # Indian phone
    r'|\b\+\d{1,3}[\s\-]\d{6,12}\b'                # Intl phone
    r'|[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}'  # Email
    r'|\b\d{1,2}[\s/\-]\d{1,2}[\s/\-]\d{2,4}\b'  # Date
    r'|\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+\d{4}\b'
    r'|\b[A-Z]{5}[0-9]{4}[A-Z]\b'                        # PAN
    r'|\b\d{4}[\s\-]\d{4}[\s\-]\d{4}\b'          # Aadhaar
    r'|\b[A-Z]{4}0[A-Z0-9]{6}\b'                         # IFSC
    r'|\b(?:19|20)\d{2}\b'                               # Year (DOB context)
    r'|\b(?:male|female|m|f)\b'                           # Gender value
    r'|\b\d{1,3}\s*(?:yrs?|years?)\b'                  # Age value
    r'|\bdr\.?\s+[A-Z]'                                  # Doctor name
    r')',
    re.I
)

def _zone_labels(line_boxes:List[dict]) -> List[Tuple[dict,str]]:
    """
    Blurs only lines/regions that contain actual PII data.
    Section headings (Assessment, Diagnosis, Brain, Thorax …) are never blurred
    even when they follow a label trigger.
    """
    hits: List[Tuple[dict,str]] = []
    skip_until = -1

    for idx, lb in enumerate(line_boxes):
        text = lb['text'].strip()
        if not text:
            continue

        # If this line is a pure section heading, never blur it regardless
        if _SECTION_HEADINGS.match(text):
            skip_until = -1   # reset continuation chain — headings break it
            continue

        if idx <= skip_until:
            # Only blur continuation lines that look like PII values
            if _PII_VALUE_SIGNALS.search(text):
                hits.append((lb, 'label_cont'))
            else:
                # Non-PII continuation — stop the chain here
                skip_until = -1
            continue

        for pat, cont in LABEL_TRIGGERS:
            if re.search(pat, text, re.I):
                # Remove the label keyword itself; see what remains
                remainder = re.sub(pat, '', text, flags=re.I).strip(' :-')

                if remainder and _PII_VALUE_SIGNALS.search(remainder):
                    # Label + value on same line — blur the whole line
                    hits.append((lb, 'label_trigger'))
                elif not remainder:
                    # Bare label only (e.g. "Name:") — do NOT blur the label line
                    # Only schedule continuation lines below
                    pass
                # else: remainder exists but has no PII signal → don't blur label line

                # Schedule up to cont continuation lines if they contain PII values
                scheduled = 0
                for off in range(1, cont + 3):
                    ni = idx + off
                    if ni >= len(line_boxes) or scheduled >= cont:
                        break
                    nt = line_boxes[ni]['text'].strip()
                    if not nt:
                        continue
                    # Stop chain at section headings
                    if _SECTION_HEADINGS.match(nt):
                        break
                    # Stop chain at new label triggers
                    if any(re.search(p, nt, re.I) for p, _ in LABEL_TRIGGERS):
                        break
                    # Only blur continuation if it actually has PII signal
                    if _PII_VALUE_SIGNALS.search(nt):
                        hits.append((line_boxes[ni], 'label_cont'))
                        skip_until = max(skip_until, ni)
                        scheduled += 1
                break

    return hits


# ══════════════════════════════════════════════════════════════════════════════
# ZONE 5  —  Presidio NLP  (PERSON names, LOCATION, etc.)
# ══════════════════════════════════════════════════════════════════════════════
def _zone_presidio(line_boxes:List[dict]) -> List[Tuple[dict,str]]:
    """Run Presidio NLP on filtered text — section headings excluded."""
    hits: List[Tuple[dict,str]] = []
    if not PRESIDIO: return hits
    # Exclude pure section headings before sending to NLP
    filtered_lines = [lb for lb in line_boxes if not _SECTION_HEADINGS.match(lb['text'].strip())]
    l_txt, l_segs = _index(filtered_lines)
    if not l_txt.strip(): return hits
    try:
        for r in PRESIDIO.analyze(text=l_txt, language='en',
                                   entities=PRESIDIO_ENTITIES):
            if r.score >= 0.70:
                for b in _hit(r.start, r.end, l_segs, filtered_lines):
                    hits.append((b, r.entity_type.lower()))
    except Exception as e:
        logging.warning(f"Presidio: {e}")
    return hits


# ══════════════════════════════════════════════════════════════════════════════
# ZONE 6  —  Whole-line safety net
# ══════════════════════════════════════════════════════════════════════════════
def _zone_whole_line(line_boxes:List[dict]) -> List[Tuple[dict,str]]:
    """Blur entire lines containing unambiguous PII patterns.
    Never blurs pure section headings even if they happen to match a pattern."""
    hits: List[Tuple[dict,str]] = []
    for lb in line_boxes:
        text = lb['text'].strip()
        # Never blur section headings
        if _SECTION_HEADINGS.match(text):
            continue
        for pat, label in WHOLE_LINE_TRIGGERS:
            if re.search(pat, text, re.I):
                hits.append((lb, label)); break
    return hits


# ══════════════════════════════════════════════════════════════════════════════
# MASTER DETECTION COORDINATOR
# ══════════════════════════════════════════════════════════════════════════════
def detect_and_redact(img_cv, word_boxes:List[dict], line_boxes:List[dict]) -> Tuple[np.ndarray, Dict[str,int]]:
    """
    Runs all 6 zone strategies, merges results, applies blackout + blur.
    Returns (redacted_image, pii_stats).
    """
    H, W = img_cv.shape[:2]
    result = img_cv.copy()
    stats: Dict[str,int] = {}
    seen:  Set[Tuple[int,int,int,int]] = set()

    # ── Helper: apply a pixel-level redaction ─────────────────────────────────
    def redact_box(x:int, y:int, w:int, h:int, label:str, pad:int=10):
        key=(x,y,w,h)
        if key in seen: return
        seen.add(key)
        x1=max(0,x-pad); y1=max(0,y-pad)
        x2=min(W,x+w+pad); y2=min(H,y+h+pad)
        roi=result[y1:y2, x1:x2]
        if roi.size==0: return
        # Use solid black blackout (irreversible)
        result[y1:y2, x1:x2] = 0
        stats[label] = stats.get(label, 0)+1

    def redact_dict(box:dict, label:str, pad:int=10):
        redact_box(box['x'],box['y'],box['w'],box['h'],label,pad)

    # ── ZONE 0 : Classify document ────────────────────────────────────────────
    doc_type = classify_doc(line_boxes)
    logging.info(f"Document classified as: {doc_type}")

    # ── ZONE 1 : Structural zone blackout ─────────────────────────────────────
    for (x,y,w,h) in _zone_structural(img_cv, doc_type, line_boxes):
        redact_box(x,y,w,h, f'zone_{doc_type}', pad=0)

    # ── ZONE 2 : Resume contact header (only confirmed resumes) ──────────────
    if doc_type == 'resume':
        for lb in _zone_resume_header(line_boxes, H):
            redact_dict(lb, 'resume_header')

    # ── ZONE 3 : Regex ───────────────────────────────────────────────────────
    for box, label in _zone_regex(word_boxes, line_boxes):
        redact_dict(box, label)

    # ── ZONE 4 : Label triggers ───────────────────────────────────────────────
    for box, label in _zone_labels(line_boxes):
        redact_dict(box, label)

    # ── ZONE 5 : Presidio NLP ────────────────────────────────────────────────
    for box, label in _zone_presidio(line_boxes):
        redact_dict(box, label)

    # ── ZONE 6 : Whole-line safety net ────────────────────────────────────────
    for box, label in _zone_whole_line(line_boxes):
        redact_dict(box, label)

    return result, stats


# ══════════════════════════════════════════════════════════════════════════════
# BARCODE / QR  (UNCHANGED from original)
# ══════════════════════════════════════════════════════════════════════════════
def _redact_barcodes(img_cv):
    det = cv2.QRCodeDetector()
    _, pts = det.detect(img_cv)
    if pts is not None:
        p=pts[0].astype(int); x,y,w,h=cv2.boundingRect(p)
        img_cv[y:y+h, x:x+w]=0

    gray=cv2.cvtColor(img_cv, cv2.COLOR_BGR2GRAY)
    gx=cv2.Sobel(gray,cv2.CV_32F,1,0,ksize=-1)
    gy=cv2.Sobel(gray,cv2.CV_32F,0,1,ksize=-1)
    grad=cv2.convertScaleAbs(cv2.subtract(gx,gy))
    blg=cv2.blur(grad,(9,9))
    _,thr=cv2.threshold(blg,225,255,cv2.THRESH_BINARY)
    kern=cv2.getStructuringElement(cv2.MORPH_RECT,(21,7))
    closed=cv2.morphologyEx(thr,cv2.MORPH_CLOSE,kern)
    closed=cv2.erode(closed,None,iterations=4)
    closed=cv2.dilate(closed,None,iterations=4)
    conts,_=cv2.findContours(closed.copy(),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    for c in conts:
        x,y,w,h=cv2.boundingRect(c)
        if 2.0<w/float(h)<10.0 and w>100:
            img_cv[y:y+h, x:x+w]=0
    return img_cv


# ══════════════════════════════════════════════════════════════════════════════
# IMAGE LOADER
# ══════════════════════════════════════════════════════════════════════════════
def _load_image(contents:bytes, content_type:str) -> Image.Image:
    if content_type == "application/pdf":
        poppler = os.getenv("POPPLER_PATH", None)
        kw: dict = dict(dpi=250, first_page=1, last_page=1)
        if poppler: kw["poppler_path"] = poppler
        pages = convert_from_bytes(contents, **kw)
        if not pages: raise HTTPException(400, "PDF has no renderable pages.")
        img = pages[0]
    else:
        img = Image.open(io.BytesIO(contents))
    return img.convert('RGB') if img.mode != 'RGB' else img

"""
═══════════════════════════════════════════════════════════════════════════════
INVISIDATA — SERVER ADDITIONS
═══════════════════════════════════════════════════════════════════════════════
Paste this entire block into your existing server.py
BEFORE the  @api_router.post("/process-document")  route.

New flow:
  1. POST /api/preview-pii     → scan document, return highlighted image + PII list
  2. POST /api/confirm-redact  → user sends back which items to blur → returns blurred image

Nothing else in server.py changes.
═══════════════════════════════════════════════════════════════════════════════
"""

# ── Additional Pydantic models ─────────────────────────────────────────────────
from pydantic import BaseModel          # already imported — just for reference
from typing import List, Dict, Optional # already imported

class PIIItemPreview(BaseModel):
    """A single detected PII item returned to the frontend for user review."""
    pii_id:       str   # unique id for this region (uuid)
    pii_type:     str   # e.g. "email", "person_name", "phone_in" …
    text_snippet: str   # first 60 chars of OCR text in this region
    confidence:   str   # "high" | "medium"
    label:        str   # human-friendly label shown in UI

class PreviewResult(BaseModel):
    session_id:       str
    original_filename:str
    detected_items:   List[PIIItemPreview]
    total_detected:   int
    preview_url:      str   # URL to GET /api/preview-image/{session_id}
    processed_at:     str

class ConfirmRedactRequest(BaseModel):
    session_id:   str
    selected_ids: List[str]   # pii_ids the user WANTS blurred (empty = blur nothing)


# ── Colour map for highlighted preview boxes (BGR for OpenCV) ──────────────────
_TYPE_COLOR: Dict[str, tuple] = {
    "person":   (0,   50,  220),   # red        — names
    "name":     (0,   50,  220),
    "email":    (200, 80,  0  ),   # blue
    "phone":    (200, 80,  0  ),
    "mobile":   (200, 80,  0  ),
    "pan":      (0,   140, 255),   # orange     — IDs
    "aadhaar":  (0,   140, 255),
    "passport": (0,   140, 255),
    "voter":    (0,   140, 255),
    "account":  (180, 0,   180),   # purple     — financial
    "ifsc":     (180, 0,   180),
    "micr":     (180, 0,   180),
    "txn":      (180, 0,   180),
    "date":     (0,   170, 50 ),   # green      — dates / dob
    "dob":      (0,   170, 50 ),
    "address":  (0,   160, 160),   # teal       — address / pincode
    "pin":      (0,   160, 160),
    "uhid":     (40,  40,  200),   # dark-red   — hospital IDs
    "opd":      (40,  40,  200),
    "ipd":      (40,  40,  200),
    "url":      (150, 0,   150),   # magenta    — URLs
    "ip":       (150, 0,   150),
}
_DEFAULT_COLOR = (100, 100, 100)   # grey for anything else

def _color_for(pii_type: str) -> tuple:
    t = pii_type.lower()
    for key, c in _TYPE_COLOR.items():
        if key in t:
            return c
    return _DEFAULT_COLOR

def _friendly_label(pii_type: str) -> str:
    """Convert internal type string to a readable UI label."""
    mapping = {
        "person":       "Person Name",
        "email_address":"Email Address",
        "email":        "Email Address",
        "phone_number": "Phone Number",
        "phone_in":     "Phone Number",
        "phone_intl":   "Phone Number",
        "credit_card":  "Credit Card",
        "in_pan":       "PAN Card",
        "pan":          "PAN Card",
        "in_aadhaar":   "Aadhaar Number",
        "aadhaar":      "Aadhaar Number",
        "in_voter":     "Voter ID",
        "voter_id":     "Voter ID",
        "in_pass":      "Passport Number",
        "passport":     "Passport Number",
        "in_phone":     "Indian Phone",
        "in_ifsc":      "IFSC Code",
        "ifsc":         "IFSC Code",
        "in_micr":      "MICR Code",
        "micr":         "MICR Code",
        "bank_acc":     "Bank Account",
        "account_no":   "Bank Account",
        "uhid":         "Hospital ID",
        "uhid_pat":     "Hospital ID",
        "in_dob":       "Date of Birth",
        "dob":          "Date of Birth",
        "date_dmy":     "Date",
        "date_ymd":     "Date",
        "date_text":    "Date",
        "datetime_ts":  "Time",
        "date_time":    "Date/Time",
        "txn_ref":      "Transaction Ref",
        "long_ref":     "Reference Number",
        "address_kw":   "Address",
        "in_address":   "Address",
        "pincode":      "Pin Code",
        "age_gender":   "Age / Gender",
        "vehicle_reg":  "Vehicle Number",
        "in_veh":       "Vehicle Number",
        "ip_addr":      "IP Address",
        "ip_address":   "IP Address",
        "med_reg":      "Medical Reg. No.",
        "ssn":          "SSN",
        "location":     "Location",
        "url":          "URL / Website",
    }
    t = pii_type.lower()
    if t in mapping:
        return mapping[t]
    # generic cleanup
    return pii_type.replace("_", " ").replace("in ", "").title()


# ── Preview image generator ────────────────────────────────────────────────────
def _draw_preview(img_cv, regions: List[dict]) -> "np.ndarray":
    """
    Draw coloured bounding boxes + labels on a copy of the image.
    Each box is semi-transparent fill + solid border.
    """
    import cv2, numpy as np
    overlay = img_cv.copy()
    out     = img_cv.copy()
    H, W    = img_cv.shape[:2]

    for r in regions:
        x, y, w, h = r["x"], r["y"], r["w"], r["h"]
        color = _color_for(r["pii_type"])
        pad   = 8
        x1 = max(0, x - pad);  y1 = max(0, y - pad)
        x2 = min(W, x + w + pad); y2 = min(H, y + h + pad)

        # Semi-transparent fill
        cv2.rectangle(overlay, (x1, y1), (x2, y2), color, -1)
        # Solid border (2px)
        cv2.rectangle(out,     (x1, y1), (x2, y2), color,  2)

        # Label tag above the box
        label = _friendly_label(r["pii_type"]).upper()
        font_scale = max(0.35, min(0.55, w / 250))
        thickness  = 1
        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, font_scale, thickness)
        tx = x1
        ty = max(th + 4, y1 - 4)
        # small background pill for the label
        cv2.rectangle(out, (tx, ty - th - 4), (tx + tw + 6, ty + 2), color, -1)
        cv2.putText(out, label, (tx + 3, ty - 2),
                    cv2.FONT_HERSHEY_SIMPLEX, font_scale, (255, 255, 255), thickness, cv2.LINE_AA)

    # Blend fill with 25% opacity
    cv2.addWeighted(overlay, 0.25, out, 0.75, 0, out)
    return out


# ══════════════════════════════════════════════════════════════════════════════
# ROUTE 1  — POST /api/preview-pii
# Detects PII, stores session, returns highlighted preview image + item list
# ══════════════════════════════════════════════════════════════════════════════
@api_router.post("/preview-pii", response_model=PreviewResult)
async def preview_pii(
    file: UploadFile = File(...),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    allowed = {"image/png", "image/jpeg", "image/jpg", "application/pdf"}
    if file.content_type not in allowed:
        raise HTTPException(400, "Unsupported file type.")
    contents = await file.read()
    if len(contents) > 10 * 1024 * 1024:
        raise HTTPException(400, "File too large (max 10MB).")

    session_id = str(uuid.uuid4())
    try:
        # ── Load image ────────────────────────────────────────────────────────
        image = _load_image(contents, file.content_type)
        img_cv = cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)
        H, W = img_cv.shape[:2]
        if W < 1200:
            scale  = 1200 / W
            img_cv = cv2.resize(img_cv, None, fx=scale, fy=scale,
                                interpolation=cv2.INTER_CUBIC)

        # ── OCR ───────────────────────────────────────────────────────────────
        word_boxes, line_boxes = _ocr(img_cv)

        # ── Run full detection (same engine as process-document) ──────────────
        _, pii_stats = detect_and_redact(img_cv.copy(), word_boxes, line_boxes)

        # ── Re-run detection to get individual regions with IDs ───────────────
        # (detect_and_redact returns the merged/blurred image; we need raw regions)
        raw_regions = _collect_raw_regions(img_cv, word_boxes, line_boxes)

        # ── Assign unique IDs to every region ─────────────────────────────────
        session_regions = []
        for r in raw_regions:
            session_regions.append({
                "pii_id":       str(uuid.uuid4()),
                "pii_type":     r["type"],
                "text_snippet": r.get("text", "")[:60],
                "x": r["x"], "y": r["y"], "w": r["w"], "h": r["h"],
            })

        # ── Draw highlighted preview image ────────────────────────────────────
        preview_img = _draw_preview(img_cv, session_regions)
        prev_path   = TEMP_DIR / f"{session_id}_preview.png"
        orig_path   = TEMP_DIR / f"{session_id}_original.png"
        cv2.imwrite(str(prev_path), preview_img)
        cv2.imwrite(str(orig_path), img_cv)

        # ── Persist session in MongoDB (TTL 30 min) ───────────────────────────
        expires_at = datetime.now(timezone.utc).timestamp() + 1800
        await db.pii_sessions.update_one(
            {"session_id": session_id},
            {"$set": {
                "session_id":       session_id,
                "original_filename":file.filename,
                "regions":          session_regions,
                "preview_path":     str(prev_path),
                "original_path":    str(orig_path),
                "expires_at":       expires_at,
            }},
            upsert=True,
        )

        # ── Build item list for frontend ──────────────────────────────────────
        seen_snippets: set = set()
        items: List[PIIItemPreview] = []
        for r in session_regions:
            key = (r["pii_type"], r["text_snippet"])
            if key in seen_snippets:
                continue
            seen_snippets.add(key)
            # Confidence based on pii_type
            high_conf = {"pan", "aadhaar", "email", "ifsc", "micr", "txn_ref",
                         "email_address", "phone_number", "in_pan", "in_aadhaar",
                         "in_phone", "in_ifsc", "credit_card", "us_ssn"}
            conf = "high" if r["pii_type"] in high_conf else "medium"
            items.append(PIIItemPreview(
                pii_id=r["pii_id"],
                pii_type=r["pii_type"],
                text_snippet=r["text_snippet"] or f"[{r['pii_type']}]",
                confidence=conf,
                label=_friendly_label(r["pii_type"]),
            ))

        ts = datetime.now(timezone.utc).isoformat()
        return PreviewResult(
            session_id=session_id,
            original_filename=file.filename,
            detected_items=items,
            total_detected=len(items),
            preview_url=f"/api/preview-image/{session_id}",
            processed_at=ts,
        )

    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"preview_pii error: {repr(e)}")
        raise HTTPException(500, "Internal server error during preview.")


# ── Helper: collect raw regions (returns list with 'type' + coords) ───────────
def _collect_raw_regions(img_cv, word_boxes, line_boxes) -> List[dict]:
    """
    Runs same detection zones as detect_and_redact but returns raw region list
    instead of applying redaction. Each item has: type, x, y, w, h, text.
    """
    H, W = img_cv.shape[:2]
    raw:  List[dict] = []
    seen: set = set()

    def add(box: dict, label: str):
        k = (box["x"], box["y"], box["w"], box["h"])
        if k not in seen:
            seen.add(k)
            raw.append({"type": label, "text": box.get("text",""),
                        "x": box["x"], "y": box["y"],
                        "w": box["w"], "h": box["h"]})

    doc_type = classify_doc(line_boxes)

    # Zone 1 — structural boxes
    for (x,y,w,h) in _zone_structural(img_cv, doc_type, line_boxes):
        box = {"x":x,"y":y,"w":w,"h":h,"text":f"[{doc_type} zone]"}
        add(box, f"zone_{doc_type}")

    # Zone 2 — resume header (only for confirmed resumes)
    if doc_type == "resume":
        for lb in _zone_resume_header(line_boxes, H):
            add(lb, "resume_header")

    # Zone 3 — regex
    for box, label in _zone_regex(word_boxes, line_boxes):
        add(box, label)

    # Zone 4 — label triggers
    for box, label in _zone_labels(line_boxes):
        add(box, label)

    # Zone 5 — presidio
    for box, label in _zone_presidio(line_boxes):
        add(box, label)

    # Zone 6 — whole-line
    for box, label in _zone_whole_line(line_boxes):
        add(box, label)

    return raw


# ── Serve highlighted preview image ───────────────────────────────────────────
@api_router.get("/preview-image/{session_id}")
async def get_preview_image(session_id: str):
    path = TEMP_DIR / f"{session_id}_preview.png"
    if not path.exists():
        raise HTTPException(404, "Preview not found. Please re-scan the document.")
    return FileResponse(path=path, media_type="image/png")


# ══════════════════════════════════════════════════════════════════════════════
# ROUTE 2  — POST /api/confirm-redact
# User sends back which pii_ids they want blurred → returns blurred image
# ══════════════════════════════════════════════════════════════════════════════
@api_router.post("/confirm-redact", response_model=PIIDetectionResult)
async def confirm_redact(
    body: ConfirmRedactRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    # ── Load session ──────────────────────────────────────────────────────────
    sess = await db.pii_sessions.find_one({"session_id": body.session_id})
    if not sess:
        raise HTTPException(404, "Session not found or expired. Please re-scan.")
    if datetime.now(timezone.utc).timestamp() > sess.get("expires_at", 0):
        raise HTTPException(410, "Session expired (30 min limit). Please re-scan.")

    # ── Load original image ───────────────────────────────────────────────────
    orig_path = Path(sess["original_path"])
    if not orig_path.exists():
        raise HTTPException(404, "Original image gone from disk. Please re-scan.")
    img_cv = cv2.imread(str(orig_path))

    selected_set = set(body.selected_ids)
    selected_regions = [r for r in sess["regions"] if r["pii_id"] in selected_set]

    # ── Apply blackout only to selected regions ───────────────────────────────
    result_img = img_cv.copy()
    H, W = result_img.shape[:2]
    pii_stats: Dict[str, int] = {}

    for r in selected_regions:
        pad = 12
        x1 = max(0, r["x"] - pad);  y1 = max(0, r["y"] - pad)
        x2 = min(W, r["x"] + r["w"] + pad)
        y2 = min(H, r["y"] + r["h"] + pad)
        result_img[y1:y2, x1:x2] = 0   # solid black
        pii_stats[r["pii_type"]] = pii_stats.get(r["pii_type"], 0) + 1

    # ── Barcode blackout ──────────────────────────────────────────────────────
    result_img = _redact_barcodes(result_img)

    # ── Save output ───────────────────────────────────────────────────────────
    file_id    = str(uuid.uuid4())
    b_path     = TEMP_DIR / f"{file_id}_blurred.png"
    o_path_out = TEMP_DIR / f"{file_id}_original.png"
    cv2.imwrite(str(b_path), result_img)
    cv2.imwrite(str(o_path_out), img_cv)   # keep copy of original

    total = sum(pii_stats.values())
    ts    = datetime.now(timezone.utc).isoformat()

    # ── Optionally store in documents collection if user is logged in ─────────
    user_id = None
    if credentials:
        s = await db.sessions.find_one({"token": credentials.credentials})
        if s: user_id = s["user_id"]

    if user_id:
        await db.documents.insert_one({
            "file_id": file_id, "user_id": user_id,
            "original_filename": sess["original_filename"],
            "detected_pii": pii_stats, "total_pii_found": total,
            "processed_at": ts,
            "blurred_image_path": str(b_path),
            "original_image_path": str(o_path_out),
        })

    # ── Cleanup session ───────────────────────────────────────────────────────
    await db.pii_sessions.delete_one({"session_id": body.session_id})
    # Remove preview image (no longer needed)
    prev = TEMP_DIR / f"{body.session_id}_preview.png"
    if prev.exists(): prev.unlink()

    return PIIDetectionResult(
        file_id=file_id,
        original_filename=sess["original_filename"],
        detected_pii=pii_stats,
        total_pii_found=total,
        processed_at=ts,
        blurred_image_path=str(b_path),
    )


# ═══════════════════════════════════════════════════════════════════════════
# END OF ADDITIONS — paste the block above into server.py
# BEFORE the existing  @api_router.post("/process-document")  route.
# ═══════════════════════════════════════════════════════════════════════════




# ══════════════════════════════════════════════════════════════════════════════
# ROUTE 3  — POST /api/custom-blur
# Accepts a file_id (from confirm-redact) + a list of normalised bounding boxes
# drawn by the user on the canvas.  Returns a NEW blurred image.
# ══════════════════════════════════════════════════════════════════════════════
@api_router.post("/custom-blur", response_model=PIIDetectionResult)
async def custom_blur(
    body: CustomBlurRequest,
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    # ── Load the previously blurred (or original) image ──────────────────────
    blurred_path  = TEMP_DIR / f"{body.file_id}_blurred.png"
    original_path = TEMP_DIR / f"{body.file_id}_original.png"

    src_path = blurred_path if blurred_path.exists() else original_path
    if not src_path.exists():
        raise HTTPException(404, "File not found. Please re-upload or re-process.")

    img_cv = cv2.imread(str(src_path))
    if img_cv is None:
        raise HTTPException(500, "Could not read image file.")

    H, W = img_cv.shape[:2]
    result_img = img_cv.copy()

    if not body.boxes:
        raise HTTPException(400, "No boxes provided.")

    for box in body.boxes:
        # boxes are normalised [0..1] relative to the image dimensions
        x1 = max(0, int(box.x * W))
        y1 = max(0, int(box.y * H))
        x2 = min(W, int((box.x + box.w) * W))
        y2 = min(H, int((box.y + box.h) * H))
        result_img[y1:y2, x1:x2] = 0   # solid black (matches confirm-redact style)

    new_file_id = str(uuid.uuid4())
    new_path    = TEMP_DIR / f"{new_file_id}_blurred.png"
    orig_copy   = TEMP_DIR / f"{new_file_id}_original.png"
    cv2.imwrite(str(new_path), result_img)
    # keep original unchanged for audit
    cv2.imwrite(str(orig_copy), img_cv)

    ts    = datetime.now(timezone.utc).isoformat()
    stats = {body.label: len(body.boxes)}
    total = len(body.boxes)

    # ── Persist to DB if logged in ────────────────────────────────────────────
    user_id = None
    if credentials:
        s = await db.sessions.find_one({"token": credentials.credentials})
        if s: user_id = s["user_id"]

    # Lookup original filename from previous record
    prev_doc = await db.documents.find_one({"file_id": body.file_id})
    orig_filename = prev_doc["original_filename"] if prev_doc else "document.png"

    if user_id:
        await db.documents.insert_one({
            "file_id": new_file_id, "user_id": user_id,
            "original_filename": orig_filename,
            "detected_pii": stats, "total_pii_found": total,
            "processed_at": ts,
            "blurred_image_path": str(new_path),
            "original_image_path": str(orig_copy),
        })

    return PIIDetectionResult(
        file_id=new_file_id,
        original_filename=orig_filename,
        detected_pii=stats,
        total_pii_found=total,
        processed_at=ts,
        blurred_image_path=str(new_path),
    )


# ══════════════════════════════════════════════════════════════════════════════
# PROCESS DOCUMENT ROUTE
# ══════════════════════════════════════════════════════════════════════════════
@api_router.post("/process-document", response_model=PIIDetectionResult)
async def process_document(
    file: UploadFile = File(...),
    credentials: HTTPAuthorizationCredentials = Depends(security),
):
    allowed = {'image/png','image/jpeg','image/jpg','application/pdf'}
    if file.content_type not in allowed:
        raise HTTPException(400, "Unsupported file type.")
    contents = await file.read()
    if len(contents) > 10*1024*1024:
        raise HTTPException(400, "File too large (max 10MB).")

    user_id = None
    if credentials:
        sess = await db.sessions.find_one({"token": credentials.credentials})
        if sess: user_id = sess["user_id"]

    file_id = str(uuid.uuid4())
    try:
        # 1. Load image
        image = _load_image(contents, file.content_type)

        # 2. Convert to OpenCV + upscale if small
        img_cv = cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)
        H, W   = img_cv.shape[:2]
        if W < 1200:
            scale  = 1200/W
            img_cv = cv2.resize(img_cv, None, fx=scale, fy=scale,
                                interpolation=cv2.INTER_CUBIC)

        # 3. OCR
        word_boxes, line_boxes = _ocr(img_cv)

        # 4. Run 6-zone detection + redaction pipeline
        redacted, pii_stats = detect_and_redact(img_cv, word_boxes, line_boxes)

        # 5. Barcode / QR blackout
        redacted = _redact_barcodes(redacted)

        # 6. Save
        b_path = TEMP_DIR / f"{file_id}_blurred.png"
        o_path = TEMP_DIR / f"{file_id}_original.png"
        cv2.imwrite(str(b_path), redacted)
        cv2.imwrite(str(o_path), img_cv)

        total = sum(pii_stats.values())
        ts    = datetime.now(timezone.utc).isoformat()

        if user_id:
            await db.documents.insert_one({
                "file_id": file_id, "user_id": user_id,
                "original_filename": file.filename,
                "detected_pii": pii_stats, "total_pii_found": total,
                "processed_at": ts,
                "blurred_image_path": str(b_path),
                "original_image_path": str(o_path),
            })

        return PIIDetectionResult(
            file_id=file_id, original_filename=file.filename,
            detected_pii=pii_stats, total_pii_found=total,
            processed_at=ts, blurred_image_path=str(b_path),
        )

    except HTTPException: raise
    except Exception as e:
        logging.error(f"process_document error: {repr(e)}")
        raise HTTPException(500, "Internal server error.")


@api_router.get("/")
async def root(): return {"message": "INVISIDATA PII Protection API"}

# ══════════════════════════════════════════════════════════════════════════════
# APP SETUP  (UNCHANGED)
# ══════════════════════════════════════════════════════════════════════════════
app.include_router(api_router)
app.add_middleware(CORSMiddleware, allow_credentials=True,
    allow_origins=os.environ.get("CORS_ORIGINS","*").split(","),
    allow_methods=["*"], allow_headers=["*"])

logging.basicConfig(level=logging.INFO,
    format="%(asctime)s %(name)s %(levelname)s %(message)s")
logger = logging.getLogger(__name__)

@app.on_event("shutdown")
async def shutdown():
    client.close()
    if TEMP_DIR.exists(): shutil.rmtree(TEMP_DIR, ignore_errors=True)