import { useState, useEffect, useRef, useCallback } from "react";
import axios from "axios";
import {
  Clock, Download, FileText, Image as ImageIcon,
  ChevronRight, User, Mail, Shield, X, LogOut,
  History, Trash2
} from "lucide-react";
import { toast } from "sonner";

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;

export default function UserProfileDropdown({ user, token, onLogout }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("history");
  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [panelPos, setPanelPos] = useState({ top: 0, right: 0 });
  const triggerRef = useRef(null);
  const panelRef = useRef(null);

  // Position panel using fixed coords from trigger button
  const updatePos = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    setPanelPos({
      top: rect.bottom + 10,
      right: window.innerWidth - rect.right,
    });
  }, []);

  // Close on outside click
  useEffect(() => {
    const handler = (e) => {
      if (
        panelRef.current && !panelRef.current.contains(e.target) &&
        triggerRef.current && !triggerRef.current.contains(e.target)
      ) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Reposition on scroll/resize
  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", updatePos, true);
    window.addEventListener("resize", updatePos);
    return () => {
      window.removeEventListener("scroll", updatePos, true);
      window.removeEventListener("resize", updatePos);
    };
  }, [open, updatePos]);

  const fetchDocs = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await axios.get(`${API}/my-documents`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setDocs(res.data.documents || []);
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, [token]);

  const handleOpen = () => {
    updatePos();
    if (!open) fetchDocs();
    setOpen((v) => !v);
  };

  const download = async (fileId, originalName) => {
    try {
      const res = await axios.get(`${API}/download/${fileId}`, {
        responseType: "blob",
        headers: { Authorization: `Bearer ${token}` },
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", `blurred_${originalName}`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      toast.success("Downloaded!");
    } catch {
      toast.error("Download failed.");
    }
  };

  const deleteDoc = async (fileId) => {
    try {
      await axios.delete(`${API}/my-documents/${fileId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setDocs((prev) => prev.filter((d) => d.file_id !== fileId));
      toast.success("Removed.");
    } catch {
      toast.error("Could not delete.");
    }
  };

  const fmt = (iso) =>
    new Date(iso).toLocaleDateString("en-IN", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });

  const initials = user.username.slice(0, 2).toUpperCase();

  return (
    <>
      {/* ── Trigger button ── */}
      <button style={s.trigger} onClick={handleOpen} ref={triggerRef}>
        <span style={s.avatar}>{initials}</span>
        <span style={s.name}>{user.username}</span>
        <ChevronRight size={13} style={{ ...s.chevron, transform: open ? "rotate(90deg)" : "rotate(0deg)" }} />
      </button>

      {/* ── Dropdown panel — rendered via fixed positioning ── */}
      {open && (
        <div
          ref={panelRef}
          style={{
            ...s.panel,
            top: panelPos.top,
            right: panelPos.right,
          }}
        >
          {/* Header */}
          <div style={s.panelHeader}>
            <div style={s.panelAvatarBig}>{initials}</div>
            <div style={s.panelMeta}>
              <p style={s.panelName}>{user.username}</p>
              <p style={s.panelEmail}>{user.email}</p>
            </div>
            <button style={s.closeBtn} onClick={() => setOpen(false)}>
              <X size={14} />
            </button>
          </div>

          {/* Tabs */}
          <div style={s.tabRow}>
            <button
              style={{ ...s.tabBtn, ...(tab === "history" ? s.tabBtnActive : {}) }}
              onClick={() => setTab("history")}
            >
              <History size={12} /> History
            </button>
            <button
              style={{ ...s.tabBtn, ...(tab === "profile" ? s.tabBtnActive : {}) }}
              onClick={() => setTab("profile")}
            >
              <User size={12} /> Profile
            </button>
          </div>

          {/* ── History tab ── */}
          {tab === "history" && (
            <div style={s.listWrap}>
              {loading ? (
                <div style={s.center}>
                  <span style={s.spinner} />
                  <span style={s.loadTxt}>Loading…</span>
                </div>
              ) : docs.length === 0 ? (
                <div style={s.center}>
                  <Shield size={28} color="#d1d5db" />
                  <span style={s.emptyTxt}>No documents yet</span>
                </div>
              ) : (
                docs.map((doc) => (
                  <div key={doc.file_id} style={s.docRow}>
                    <div style={s.docIcon}>
                      {/\.(png|jpg|jpeg)$/i.test(doc.original_filename)
                        ? <ImageIcon size={14} color="#8b5cf6" />
                        : <FileText size={14} color="#8b5cf6" />}
                    </div>
                    <div style={s.docInfo}>
                      <p style={s.docName}>{doc.original_filename}</p>
                      <div style={s.docMeta}>
                        <Clock size={10} color="#9ca3af" />
                        <span style={s.docDate}>{fmt(doc.processed_at)}</span>
                        <span style={s.piiBadge}>{doc.total_pii_found} PII</span>
                      </div>
                    </div>
                    <div style={s.docActions}>
                      <button
                        style={s.actionBtn}
                        title="Download blurred"
                        onClick={() => download(doc.file_id, doc.original_filename)}
                      >
                        <Download size={13} color="#6b7280" />
                      </button>
                      <button
                        style={{ ...s.actionBtn, ...s.deleteBtnStyle }}
                        title="Delete"
                        onClick={() => deleteDoc(doc.file_id)}
                      >
                        <Trash2 size={13} color="#ef4444" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* ── Profile tab ── */}
          {tab === "profile" && (
            <div style={s.profileWrap}>
              <div style={s.profileRow}>
                <User size={15} color="#8b5cf6" />
                <div>
                  <p style={s.profileLabel}>Username</p>
                  <p style={s.profileValue}>{user.username}</p>
                </div>
              </div>
              <div style={s.profileRow}>
                <Mail size={15} color="#8b5cf6" />
                <div>
                  <p style={s.profileLabel}>Email</p>
                  <p style={s.profileValue}>{user.email}</p>
                </div>
              </div>
              <div style={s.profileRow}>
                <Shield size={15} color="#8b5cf6" />
                <div>
                  <p style={s.profileLabel}>Password</p>
                  <p style={s.profileValue}>••••••••</p>
                </div>
              </div>
              <div style={{ ...s.profileRow, borderBottom: "none" }}>
                <History size={15} color="#8b5cf6" />
                <div>
                  <p style={s.profileLabel}>Documents Processed</p>
                  <p style={s.profileValue}>{docs.length} file{docs.length !== 1 ? "s" : ""}</p>
                </div>
              </div>
            </div>
          )}

          {/* ── Footer — always visible ── */}
          <div style={s.panelFooter}>
            <button style={s.logoutBtn} onClick={() => { setOpen(false); onLogout(); }}>
              <LogOut size={13} /> Sign out
            </button>
          </div>
        </div>
      )}
    </>
  );
}

const s = {
  // Trigger
  trigger: {
    display: "flex", alignItems: "center", gap: 8,
    padding: "5px 12px 5px 5px",
    background: "rgba(255,255,255,0.12)",
    border: "1px solid rgba(255,255,255,0.25)",
    borderRadius: 999, cursor: "pointer",
    backdropFilter: "blur(10px)",
    transition: "background 0.2s",
  },
  avatar: {
    width: 28, height: 28, borderRadius: "50%",
    background: "linear-gradient(135deg,#a78bfa,#818cf8)",
    display: "flex", alignItems: "center", justifyContent: "center",
    fontSize: "0.7rem", fontWeight: 700, color: "white", flexShrink: 0,
  },
  name: { fontSize: "0.82rem", fontWeight: 600, color: "white" },
  chevron: { color: "rgba(255,255,255,0.7)", transition: "transform 0.2s" },

  // Panel — fixed so it escapes overflow:hidden on hero
  panel: {
    position: "fixed",
    width: 320,
    background: "var(--bg-card)",
    borderRadius: 16,
    boxShadow: "0 20px 60px rgba(0,0,0,0.2)",
    border: "1px solid var(--border-card)",
    zIndex: 9999,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    maxHeight: "calc(100vh - 80px)",
  },

  panelHeader: {
    display: "flex", alignItems: "center", gap: 10,
    padding: "14px 16px", flexShrink: 0,
    background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
  },
  panelAvatarBig: {
    width: 40, height: 40, borderRadius: "50%",
    background: "rgba(255,255,255,0.25)",
    display: "flex", alignItems: "center", justifyContent: "center",
    fontSize: "0.9rem", fontWeight: 700, color: "white", flexShrink: 0,
    border: "2px solid rgba(255,255,255,0.4)",
  },
  panelMeta: { flex: 1, minWidth: 0 },
  panelName: { fontSize: "0.9rem", fontWeight: 700, color: "white", margin: 0 },
  panelEmail: { fontSize: "0.72rem", color: "rgba(255,255,255,0.8)", margin: 0, marginTop: 2 },
  closeBtn: {
    background: "rgba(255,255,255,0.15)", border: "none", borderRadius: 6,
    width: 26, height: 26, cursor: "pointer", color: "white",
    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
  },

  tabRow: {
    display: "flex", gap: 4, padding: "8px 12px",
    borderBottom: "1px solid var(--border-stat-small)", background: "var(--bg-dropzone)", flexShrink: 0,
  },
  tabBtn: {
    flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
    padding: "5px 0", borderRadius: 8, border: "none",
    background: "transparent", color: "var(--text-muted)",
    fontSize: "0.75rem", fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
  },
  tabBtnActive: {
    background: "var(--bg-card)", color: "#7c3aed",
    boxShadow: "0 1px 4px rgba(0,0,0,0.08)", border: "1px solid var(--border-card)",
  },

  listWrap: { flex: 1, overflowY: "auto", padding: "6px 0", minHeight: 0 },
  center: {
    display: "flex", flexDirection: "column", alignItems: "center",
    gap: 8, padding: "24px 0", color: "var(--text-muted)",
  },
  spinner: {
    width: 20, height: 20, border: "2px solid #e5e7eb",
    borderTopColor: "#8b5cf6", borderRadius: "50%",
    animation: "spin 0.7s linear infinite", display: "inline-block",
  },
  loadTxt: { fontSize: "0.78rem", color: "var(--text-muted)" },
  emptyTxt: { fontSize: "0.8rem", color: "var(--text-muted)" },

  docRow: {
    display: "flex", alignItems: "center", gap: 10,
    padding: "8px 14px", borderBottom: "1px solid var(--border-stat-small)",
  },
  docIcon: {
    width: 30, height: 30, borderRadius: 8, background: "#f3f0ff",
    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
  },
  docInfo: { flex: 1, minWidth: 0 },
  docName: {
    fontSize: "0.78rem", fontWeight: 600, color: "var(--text-primary)",
    whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", margin: 0,
  },
  docMeta: { display: "flex", alignItems: "center", gap: 5, marginTop: 3 },
  docDate: { fontSize: "0.67rem", color: "var(--text-muted)" },
  piiBadge: {
    fontSize: "0.62rem", fontWeight: 700,
    background: "#ede9fe", color: "#7c3aed", borderRadius: 4, padding: "1px 5px",
  },
  docActions: { display: "flex", gap: 4, flexShrink: 0 },
  actionBtn: {
    width: 26, height: 26, borderRadius: 6, border: "1px solid var(--border-card)",
    background: "var(--bg-dropzone)", cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "center",
  },
  deleteBtnStyle: { background: "#fff5f5", border: "1px solid #fecaca" },

  profileWrap: { flex: 1, padding: "10px 16px 6px", overflowY: "auto", minHeight: 0 },
  profileRow: {
    display: "flex", alignItems: "flex-start", gap: 12,
    padding: "10px 0", borderBottom: "1px solid var(--border-stat-small)",
  },
  profileLabel: {
    fontSize: "0.68rem", color: "var(--text-muted)", fontWeight: 600,
    margin: 0, textTransform: "uppercase", letterSpacing: "0.04em",
  },
  profileValue: { fontSize: "0.85rem", color: "var(--text-primary)", fontWeight: 500, margin: 0, marginTop: 2 },

  panelFooter: {
    padding: "10px 14px", borderTop: "2px solid var(--border-stat-small)",
    background: "var(--bg-card)", flexShrink: 0,
  },
  logoutBtn: {
    width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
    padding: "8px", borderRadius: 8,
    background: "#fff5f5", border: "1px solid #fecaca",
    color: "#ef4444", cursor: "pointer", fontSize: "0.82rem", fontWeight: 600,
    fontFamily: "inherit",
  },
};