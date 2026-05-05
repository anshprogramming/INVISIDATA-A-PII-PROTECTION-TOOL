import { useState, useEffect, useRef } from "react";
import axios from "axios";
import { toast } from "sonner";
import {
  Shield, Eye, EyeOff, ArrowRight, Lock,
  Mail, User, Phone, KeyRound, RefreshCw,
  CheckCircle, ChevronRight,
} from "lucide-react";

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;

// ── 6-box OTP input ────────────────────────────────────────────────────────────
function OTPInput({ value, onChange, autoFocus }) {
  const inputs = useRef([]);
  const digits = (value + "      ").slice(0, 6).split("");

  useEffect(() => {
    if (autoFocus) setTimeout(() => inputs.current[0]?.focus(), 100);
  }, [autoFocus]);

  const handleKey = (i, e) => {
    if (e.key === "Backspace") {
      const next = value.slice(0, i) + value.slice(i + 1);
      onChange(next);
      if (i > 0) inputs.current[i - 1]?.focus();
      return;
    }
    if (!/^\d$/.test(e.key)) return;
    const next = (value.slice(0, i) + e.key + value.slice(i + 1)).slice(0, 6);
    onChange(next);
    if (i < 5) inputs.current[i + 1]?.focus();
  };

  const handlePaste = (e) => {
    const text = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    onChange(text);
    inputs.current[Math.min(text.length, 5)]?.focus();
    e.preventDefault();
  };

  return (
    <div style={ot.row}>
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => (inputs.current[i] = el)}
          type="text" inputMode="numeric" maxLength={1}
          value={d.trim()} onChange={() => {}}
          onKeyDown={(e) => handleKey(i, e)}
          onPaste={handlePaste}
          onFocus={(e) => e.target.select()}
          style={{
            ...ot.box,
            borderColor: d.trim() ? "#7c3aed" : "rgba(255,255,255,0.12)",
            background: d.trim() ? "rgba(124,58,237,0.18)" : "rgba(255,255,255,0.04)",
            color: d.trim() ? "#e4e4f0" : "#4a4a6a",
          }}
        />
      ))}
    </div>
  );
}
const ot = {
  row: { display: "flex", gap: "0.5rem", justifyContent: "center" },
  box: {
    width: 44, height: 52, borderRadius: 10, border: "1.5px solid",
    textAlign: "center", fontSize: "1.4rem", fontWeight: 700,
    outline: "none", transition: "all 0.15s",
    fontFamily: "'Space Grotesk',sans-serif", caretColor: "transparent",
  },
};

// ── Countdown ──────────────────────────────────────────────────────────────────
function Countdown({ seconds, onExpire }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    setLeft(seconds);
    if (!seconds) return;
    const id = setInterval(() => {
      setLeft((v) => { if (v <= 1) { clearInterval(id); onExpire(); return 0; } return v - 1; });
    }, 1000);
    return () => clearInterval(id);
  }, [seconds]);
  const m = String(Math.floor(left / 60)).padStart(2, "0");
  const sc = String(left % 60).padStart(2, "0");
  return <span style={{ color: left < 30 ? "#f87171" : "#a78bfa", fontWeight: 700 }}>{m}:{sc}</span>;
}

// ── Step indicator ─────────────────────────────────────────────────────────────
function Steps({ current, labels }) {
  return (
    <div style={sp.row}>
      {labels.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <div key={i} style={sp.item}>
            <div style={{
              ...sp.circle,
              background: done ? "#7c3aed" : active ? "rgba(124,58,237,0.2)" : "rgba(255,255,255,0.05)",
              border: `1.5px solid ${done || active ? "#7c3aed" : "rgba(255,255,255,0.1)"}`,
              color: done || active ? (done ? "white" : "#a78bfa") : "#4a4a6a",
            }}>
              {done ? <CheckCircle size={13} /> : <span style={{ fontSize: "0.72rem", fontWeight: 700 }}>{i + 1}</span>}
            </div>
            <span style={{ ...sp.label, color: active ? "#e4e4f0" : done ? "#a78bfa" : "#4a4a6a" }}>
              {label}
            </span>
            {i < labels.length - 1 && (
              <div style={{ ...sp.line, background: done ? "#7c3aed" : "rgba(255,255,255,0.08)" }} />
            )}
          </div>
        );
      })}
    </div>
  );
}
const sp = {
  row: { display: "flex", alignItems: "center", gap: 0, marginBottom: "1.5rem", justifyContent: "center" },
  item: { display: "flex", alignItems: "center", gap: 6 },
  circle: {
    width: 28, height: 28, borderRadius: "50%",
    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
  },
  label: { fontSize: "0.7rem", fontWeight: 600, letterSpacing: "0.02em", whiteSpace: "nowrap" },
  line: { width: 28, height: 1.5, marginLeft: 6, marginRight: 6, flexShrink: 0 },
};

// ── Input field helper ─────────────────────────────────────────────────────────
function Field({ label, icon: Icon, children }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
      <label style={s.label}>{label}</label>
      <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
        {Icon && <Icon size={15} color="#5a5a7a" style={{ position: "absolute", left: "0.85rem", pointerEvents: "none" }} />}
        {children}
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────
export default function LoginPage({ onAuthSuccess }) {
  const [tab, setTab] = useState("login"); // "login" | "signup"

  // Login state
  const [loginForm, setLoginForm] = useState({ email: "", password: "" });
  const [showPwd, setShowPwd] = useState(false);

  // Signup — 3 steps: 0=details, 1=verify email OTP, 2=done
  const [step, setStep] = useState(0);
  const [signupForm, setSignupForm] = useState({
    full_name: "", username: "", email: "", phone: "", password: "", confirm_password: "",
  });
  const [showSignupPwd, setShowSignupPwd] = useState(false);
  const [emailOtp, setEmailOtp] = useState("");
  const [otpCountdown, setOtpCountdown] = useState(0);
  const [verificationToken, setVerificationToken] = useState("");
  const [devOtp, setDevOtp] = useState("");
  const [loading, setLoading] = useState(false);

  const sf = signupForm;
  const setSF = (k, v) => setSignupForm((p) => ({ ...p, [k]: v }));

  // ── LOGIN ──────────────────────────────────────────────────────────────────
  const handleLogin = async (e) => {
    e.preventDefault();
    if (!loginForm.email || !loginForm.password) { toast.error("All fields are required."); return; }
    setLoading(true);
    try {
      const res = await axios.post(`${API}/login`, loginForm);
      localStorage.setItem("token", res.data.token);
      localStorage.setItem("user", JSON.stringify(res.data.user));
      toast.success(`Welcome back, ${res.data.user.username}! 👋`);
      onAuthSuccess(res.data.user, res.data.token);
    } catch (err) {
      toast.error(err.response?.data?.detail || "Invalid email or password.");
    } finally { setLoading(false); }
  };

  // ── SIGNUP STEP 0 → send OTP ───────────────────────────────────────────────
  const handleSendOtp = async (e) => {
    e.preventDefault();
    const { full_name, username, email, phone, password, confirm_password } = sf;
    if (!full_name.trim()) { toast.error("Full name is required."); return; }
    if (username.trim().length < 2) { toast.error("Username must be at least 2 characters."); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast.error("Enter a valid email address."); return; }
    if (phone && !/^\+?[\d\s\-]{10,15}$/.test(phone)) { toast.error("Enter a valid phone number."); return; }
    if (password.length < 6) { toast.error("Password must be at least 6 characters."); return; }
    if (password !== confirm_password) { toast.error("Passwords do not match."); return; }

    setLoading(true);
    try {
      const res = await axios.post(`${API}/send-email-otp`, { email });
      toast.success(`Verification code sent to ${email}!`);
      setOtpCountdown(600);
      setStep(1);
      setEmailOtp("");
      if (res.data.dev_otp) {
        setDevOtp(res.data.dev_otp);
        toast(`DEV: OTP is ${res.data.dev_otp}`, { duration: 60000 });
      }
    } catch (err) {
      toast.error(err.response?.data?.detail || "Failed to send OTP.");
    } finally { setLoading(false); }
  };

  // ── SIGNUP STEP 1 → verify OTP → register ─────────────────────────────────
  const handleVerifyAndRegister = async () => {
    if (emailOtp.length !== 6) { toast.error("Enter the complete 6-digit code."); return; }
    setLoading(true);
    try {
      // Step 1: verify OTP
      const verRes = await axios.post(`${API}/verify-email-otp`, { email: sf.email, otp: emailOtp });
      const token_v = verRes.data.verification_token;
      setVerificationToken(token_v);

      // Step 2: register with all details
      const regRes = await axios.post(`${API}/register`, {
        full_name: sf.full_name.trim(),
        username: sf.username.trim(),
        email: sf.email.trim(),
        phone: sf.phone.trim(),
        password: sf.password,
        email_otp_token: token_v,
      });
      localStorage.setItem("token", regRes.data.token);
      localStorage.setItem("user", JSON.stringify(regRes.data.user));
      setStep(2);
      setTimeout(() => {
        toast.success(`Welcome to INVISIDATA, ${regRes.data.user.username}! 🎉`);
        onAuthSuccess(regRes.data.user, regRes.data.token);
      }, 1200);
    } catch (err) {
      toast.error(err.response?.data?.detail || "Verification failed.");
    } finally { setLoading(false); }
  };

  const resendOtp = async () => {
    setLoading(true);
    try {
      const res = await axios.post(`${API}/send-email-otp`, { email: sf.email });
      toast.success("New OTP sent!");
      setOtpCountdown(600);
      setEmailOtp("");
      if (res.data.dev_otp) setDevOtp(res.data.dev_otp);
    } catch (err) {
      toast.error(err.response?.data?.detail || "Failed to resend.");
    } finally { setLoading(false); }
  };

  const goBack = () => { setStep(0); setEmailOtp(""); setDevOtp(""); };

  // ── RENDER ─────────────────────────────────────────────────────────────────
  return (
    <div style={s.root}>
      <div style={s.bgGrid} />
      <div style={s.glow1} />
      <div style={s.glow2} />

      <div style={s.card}>
        {/* Logo */}
        <div style={s.logoWrap}><Shield size={26} color="#a78bfa" /></div>
        <h1 style={s.brand}>INVISIDATA</h1>
        <p style={s.tagline}>PII Protection, Privatised.</p>

        {/* Tabs */}
        <div style={s.tabs}>
          <button style={{ ...s.tab, ...(tab === "login" ? s.tabOn : {}) }}
            onClick={() => { setTab("login"); setStep(0); }}>Sign In</button>
          <button style={{ ...s.tab, ...(tab === "signup" ? s.tabOn : {}) }}
            onClick={() => { setTab("signup"); setStep(0); }}>Create Account</button>
        </div>

        {/* ══════════ LOGIN ══════════ */}
        {tab === "login" && (
          <form onSubmit={handleLogin} style={s.form}>
            <Field label="Email Address" icon={Mail}>
              <input type="email" value={loginForm.email}
                onChange={(e) => setLoginForm((p) => ({ ...p, email: e.target.value }))}
                placeholder="you@example.com" style={s.inp} autoComplete="email" />
            </Field>
            <Field label="Password" icon={Lock}>
              <input type={showPwd ? "text" : "password"} value={loginForm.password}
                onChange={(e) => setLoginForm((p) => ({ ...p, password: e.target.value }))}
                placeholder="••••••••" style={{ ...s.inp, paddingRight: "2.75rem" }}
                autoComplete="current-password" />
              <button type="button" onClick={() => setShowPwd((v) => !v)} style={s.eyeBtn}>
                {showPwd ? <EyeOff size={15} color="#5a5a7a" /> : <Eye size={15} color="#5a5a7a" />}
              </button>
            </Field>
            <button type="submit" disabled={loading} style={s.btn}>
              {loading ? <span style={s.spin} /> : <><span>Sign In</span><ArrowRight size={16} /></>}
            </button>
          </form>
        )}

        {/* ══════════ SIGNUP ══════════ */}
        {tab === "signup" && (
          <>
            {/* Step 2 — success screen */}
            {step === 2 ? (
              <div style={s.successWrap}>
                <div style={s.successIcon}><CheckCircle size={40} color="#22c55e" /></div>
                <h3 style={s.successTitle}>Account Created!</h3>
                <p style={s.successSub}>Redirecting you to INVISIDATA…</p>
              </div>
            ) : (
              <>
                <Steps current={step} labels={["Your Details", "Verify Email"]} />

                {/* STEP 0 — Details form */}
                {step === 0 && (
                  <form onSubmit={handleSendOtp} style={s.form}>
                    {/* Full name */}
                    <Field label="Full Name *" icon={User}>
                      <input value={sf.full_name}
                        onChange={(e) => setSF("full_name", e.target.value)}
                        placeholder="Ansh Kumar Vashishtha" style={s.inp} />
                    </Field>

                    {/* Username */}
                    <Field label="Username *" icon={User}>
                      <input value={sf.username}
                        onChange={(e) => setSF("username", e.target.value.replace(/\s/g, "_"))}
                        placeholder="ansh_kumar" style={s.inp} />
                    </Field>

                    {/* Email */}
                    <Field label="Email Address *" icon={Mail}>
                      <input type="email" value={sf.email}
                        onChange={(e) => setSF("email", e.target.value)}
                        placeholder="ansh@example.com" style={s.inp} autoComplete="email" />
                    </Field>

                    {/* Phone */}
                    <Field label="Phone Number (optional)" icon={Phone}>
                      <span style={s.phonePrefix}>+91</span>
                      <input type="tel" value={sf.phone}
                        onChange={(e) => setSF("phone", e.target.value.replace(/\D/g, "").slice(0, 10))}
                        placeholder="98765 43210"
                        style={{ ...s.inp, paddingLeft: "3.5rem", letterSpacing: "0.08em" }} />
                    </Field>

                    {/* Password */}
                    <Field label="Password *" icon={Lock}>
                      <input type={showSignupPwd ? "text" : "password"} value={sf.password}
                        onChange={(e) => setSF("password", e.target.value)}
                        placeholder="Min. 6 characters"
                        style={{ ...s.inp, paddingRight: "2.75rem" }}
                        autoComplete="new-password" />
                      <button type="button" onClick={() => setShowSignupPwd((v) => !v)} style={s.eyeBtn}>
                        {showSignupPwd ? <EyeOff size={15} color="#5a5a7a" /> : <Eye size={15} color="#5a5a7a" />}
                      </button>
                    </Field>

                    {/* Confirm Password */}
                    <Field label="Confirm Password *" icon={Lock}>
                      <input type="password" value={sf.confirm_password}
                        onChange={(e) => setSF("confirm_password", e.target.value)}
                        placeholder="Re-enter password"
                        style={{
                          ...s.inp,
                          borderColor: sf.confirm_password && sf.password !== sf.confirm_password
                            ? "#f87171" : undefined,
                        }}
                        autoComplete="new-password" />
                    </Field>

                    {/* Password match indicator */}
                    {sf.confirm_password.length > 0 && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: -4 }}>
                        <CheckCircle size={13} color={sf.password === sf.confirm_password ? "#22c55e" : "#f87171"} />
                        <span style={{ fontSize: "0.72rem", color: sf.password === sf.confirm_password ? "#22c55e" : "#f87171" }}>
                          {sf.password === sf.confirm_password ? "Passwords match" : "Passwords do not match"}
                        </span>
                      </div>
                    )}

                    <button type="submit" disabled={loading} style={s.btn}>
                      {loading
                        ? <span style={s.spin} />
                        : <><Mail size={15} /><span>Send Verification Code</span><ChevronRight size={15} /></>
                      }
                    </button>
                  </form>
                )}

                {/* STEP 1 — Email OTP */}
                {step === 1 && (
                  <div style={s.form}>
                    <div style={s.otpHeader}>
                      <div style={s.otpIconWrap}><KeyRound size={22} color="#a78bfa" /></div>
                      <h3 style={s.otpTitle}>Check your email</h3>
                      <p style={s.otpSub}>
                        We sent a 6-digit code to<br />
                        <strong style={{ color: "#a78bfa" }}>{sf.email}</strong>
                      </p>
                    </div>

                    {devOtp && (
                      <div style={s.devBanner}>
                        🛠 DEV MODE — Code: <strong style={{ letterSpacing: "0.15em" }}>{devOtp}</strong>
                      </div>
                    )}

                    <OTPInput value={emailOtp} onChange={setEmailOtp} autoFocus />

                    <div style={s.otpMeta}>
                      {otpCountdown > 0
                        ? <span style={{ color: "#5a5a7a", fontSize: "0.78rem" }}>
                            Expires in <Countdown seconds={otpCountdown} onExpire={() => setOtpCountdown(0)} />
                          </span>
                        : <span style={{ color: "#f87171", fontSize: "0.78rem" }}>Code expired</span>
                      }
                      <button style={s.resendBtn} onClick={resendOtp}
                        disabled={loading || otpCountdown > 540}>
                        <RefreshCw size={12} /> Resend
                      </button>
                    </div>

                    <button
                      onClick={handleVerifyAndRegister}
                      disabled={loading || emailOtp.length !== 6}
                      style={s.btn}
                    >
                      {loading
                        ? <span style={s.spin} />
                        : <><CheckCircle size={15} /><span>Verify & Create Account</span></>
                      }
                    </button>

                    <button style={s.backBtn} onClick={goBack}>← Back to details</button>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {/* Footer note */}
        {tab === "login" && (
          <p style={s.footerNote}>
            Don't have an account?{" "}
            <button style={s.switchLink} onClick={() => setTab("signup")}>Create one</button>
          </p>
        )}
        {tab === "signup" && step === 0 && (
          <p style={s.footerNote}>
            Already have an account?{" "}
            <button style={s.switchLink} onClick={() => setTab("login")}>Sign in</button>
          </p>
        )}
      </div>
    </div>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────
const s = {
  root: {
    minHeight: "100vh", background: "#09090b",
    display: "flex", alignItems: "center", justifyContent: "center",
    position: "relative", overflow: "hidden",
    fontFamily: "'DM Sans','Helvetica Neue',sans-serif",
  },
  bgGrid: {
    position: "absolute", inset: 0, pointerEvents: "none",
    backgroundImage: `linear-gradient(rgba(139,92,246,0.06) 1px,transparent 1px),
      linear-gradient(90deg,rgba(139,92,246,0.06) 1px,transparent 1px)`,
    backgroundSize: "48px 48px",
  },
  glow1: {
    position: "absolute", top: "-20%", left: "-10%", width: 500, height: 500,
    borderRadius: "50%", pointerEvents: "none",
    background: "radial-gradient(circle,rgba(124,58,237,0.18) 0%,transparent 70%)",
  },
  glow2: {
    position: "absolute", bottom: "-20%", right: "-10%", width: 500, height: 500,
    borderRadius: "50%", pointerEvents: "none",
    background: "radial-gradient(circle,rgba(59,130,246,0.12) 0%,transparent 70%)",
  },
  card: {
    position: "relative", zIndex: 1, width: "100%", maxWidth: 440,
    background: "rgba(18,18,22,0.93)", border: "1px solid rgba(139,92,246,0.2)",
    borderRadius: 20, padding: "2.25rem 2.5rem",
    backdropFilter: "blur(20px)",
    boxShadow: "0 0 60px rgba(124,58,237,0.12),0 24px 64px rgba(0,0,0,0.6)",
  },
  logoWrap: {
    width: 50, height: 50, borderRadius: 13,
    background: "rgba(139,92,246,0.12)", border: "1px solid rgba(139,92,246,0.3)",
    display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 0.875rem",
  },
  brand: {
    fontFamily: "'Syne','Helvetica Neue',sans-serif",
    fontSize: "1.4rem", fontWeight: 800, color: "#f4f4f5",
    textAlign: "center", letterSpacing: "0.1em", margin: 0,
  },
  tagline: { textAlign: "center", color: "#71717a", fontSize: "0.75rem", marginTop: 3, marginBottom: "1.25rem" },

  tabs: {
    display: "flex", gap: 4,
    background: "rgba(255,255,255,0.03)", borderRadius: 10,
    padding: 4, marginBottom: "1.5rem",
  },
  tab: {
    flex: 1, padding: "0.5rem", borderRadius: 8, border: "none",
    background: "transparent", color: "#71717a",
    fontFamily: "inherit", fontSize: "0.875rem", fontWeight: 500, cursor: "pointer", transition: "all 0.2s",
  },
  tabOn: { background: "rgba(139,92,246,0.2)", color: "#a78bfa", border: "1px solid rgba(139,92,246,0.3)" },

  form: { display: "flex", flexDirection: "column", gap: "0.9rem" },
  label: { fontSize: "0.72rem", fontWeight: 600, color: "#a1a1aa", letterSpacing: "0.04em", textTransform: "uppercase" },
  inp: {
    width: "100%", padding: "0.65rem 0.85rem 0.65rem 2.4rem",
    background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)",
    borderRadius: 10, color: "#f4f4f5", fontSize: "0.875rem", fontFamily: "inherit",
    outline: "none", boxSizing: "border-box", transition: "border-color 0.2s",
  },
  phonePrefix: {
    position: "absolute", left: "0.85rem",
    color: "#a78bfa", fontWeight: 700, fontSize: "0.875rem", pointerEvents: "none",
  },
  eyeBtn: {
    position: "absolute", right: "0.75rem",
    background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", padding: 0,
  },
  btn: {
    marginTop: "0.35rem", width: "100%", padding: "0.85rem",
    background: "linear-gradient(135deg,#7c3aed 0%,#4f46e5 100%)",
    color: "#fff", border: "none", borderRadius: 10,
    fontFamily: "inherit", fontSize: "0.9rem", fontWeight: 600, cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "center", gap: 8,
    boxShadow: "0 4px 20px rgba(124,58,237,0.35)", transition: "opacity 0.2s",
  },
  spin: {
    width: 18, height: 18, border: "2px solid rgba(255,255,255,0.3)",
    borderTopColor: "#fff", borderRadius: "50%",
    animation: "spin 0.7s linear infinite", display: "inline-block",
  },
  footerNote: { textAlign: "center", color: "#52525b", fontSize: "0.78rem", marginTop: "1.1rem" },
  switchLink: {
    background: "none", border: "none", color: "#a78bfa", cursor: "pointer",
    fontFamily: "inherit", fontSize: "0.78rem", fontWeight: 700, padding: 0,
  },

  // OTP step
  otpHeader: { display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", marginBottom: "1rem" },
  otpIconWrap: {
    width: 50, height: 50, borderRadius: "50%",
    background: "rgba(139,92,246,0.12)", border: "1px solid rgba(139,92,246,0.3)",
    display: "flex", alignItems: "center", justifyContent: "center", marginBottom: "0.6rem",
  },
  otpTitle: { fontSize: "1rem", fontWeight: 700, color: "#f4f4f5", margin: 0 },
  otpSub: { fontSize: "0.78rem", color: "#71717a", marginTop: 4, margin: 0, lineHeight: 1.6 },
  devBanner: {
    padding: "0.45rem 0.875rem",
    background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.25)",
    borderRadius: 8, color: "#fbbf24", fontSize: "0.75rem", fontWeight: 500, textAlign: "center",
  },
  otpMeta: { display: "flex", alignItems: "center", justifyContent: "space-between" },
  resendBtn: {
    display: "flex", alignItems: "center", gap: 4,
    background: "none", border: "none", color: "#a78bfa", cursor: "pointer",
    fontFamily: "inherit", fontSize: "0.75rem", fontWeight: 600, padding: 0,
  },
  backBtn: {
    background: "none", border: "none", color: "#52525b", cursor: "pointer",
    fontFamily: "inherit", fontSize: "0.75rem", padding: "0.3rem 0",
    textAlign: "center", width: "100%",
  },

  // Success
  successWrap: { display: "flex", flexDirection: "column", alignItems: "center", padding: "1.5rem 0" },
  successIcon: {
    width: 72, height: 72, borderRadius: "50%",
    background: "rgba(34,197,94,0.1)", border: "2px solid rgba(34,197,94,0.3)",
    display: "flex", alignItems: "center", justifyContent: "center", marginBottom: "1rem",
  },
  successTitle: { fontSize: "1.2rem", fontWeight: 700, color: "#f4f4f5", margin: 0 },
  successSub: { fontSize: "0.8rem", color: "#71717a", marginTop: 6 },
};