import { useState, useEffect, useCallback, useRef } from "react";
import axios from "axios";
import { toast } from "sonner";
import {
  Clock, Download, FileText, Image as ImageIcon,
  ChevronRight, Trash2, RefreshCw, Shield,
  Eye, EyeOff, AlertTriangle, Loader, X
} from "lucide-react";

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;

// ─────────────────────────────────────────────────────────────────────────────
// Image Panel — loads & displays one image (blurred or original)
// ─────────────────────────────────────────────────────────────────────────────
function ImagePanel({ fileId, type, token, label, badge, isOriginal }) {
  const [url, setUrl]         = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);
  const urlRef                = useRef(null);

  useEffect(() => {
    setUrl(null); setLoading(true); setError(null);
    let cancelled = false;
    const endpoint = type === "original"
      ? `${API}/original/${fileId}`
      : `${API}/download/${fileId}`;

    axios.get(endpoint, {
      responseType: "blob",
      headers: { Authorization: `Bearer ${token}` },
    }).then((res) => {
      if (cancelled) return;
      const blob = window.URL.createObjectURL(res.data);
      urlRef.current = blob;
      setUrl(blob);
    }).catch((err) => {
      if (cancelled) return;
      setError(err.response?.status === 404 ? "File no longer on disk" : "Could not load image");
    }).finally(() => { if (!cancelled) setLoading(false); });

    return () => {
      cancelled = true;
      if (urlRef.current) window.URL.revokeObjectURL(urlRef.current);
    };
  }, [fileId, type, token]);

  const download = () => {
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `${type}_${fileId}.png`);
    document.body.appendChild(link); link.click(); link.remove();
    toast.success(`${isOriginal ? "Original" : "Blurred"} downloaded!`);
  };

  return (
    <div style={ip.wrap}>
      {/* Header */}
      <div style={{ ...ip.header, ...(isOriginal ? ip.headerOriginal : ip.headerBlurred) }}>
        <span style={{ ...ip.badge, ...(isOriginal ? ip.badgeOriginal : ip.badgeBlurred) }}>
          {isOriginal ? <Eye size={11} /> : <EyeOff size={11} />}
          {badge}
        </span>
        <button style={ip.dlBtn} onClick={download} disabled={!url} title="Download">
          <Download size={13} />
        </button>
      </div>

      {/* Image area */}
      <div style={ip.imgArea}>
        {loading && (
          <div style={ip.center}>
            <Loader size={22} color="#667eea" style={{ animation: "spin 1s linear infinite" }} />
            <span style={ip.hint}>Loading {label}…</span>
          </div>
        )}
        {!loading && error && (
          <div style={ip.center}>
            <AlertTriangle size={22} color="#f59e0b" />
            <span style={ip.hint}>{error}</span>
          </div>
        )}
        {!loading && url && (
          <img src={url} alt={label} style={ip.img} />
        )}
      </div>
    </div>
  );
}

const ip = {
  wrap: {
    flex: 1, minWidth: 220, display: "flex", flexDirection: "column",
    border: "1px solid var(--border-stat-small)", borderRadius: 12, overflow: "hidden",
    background: "var(--bg-dropzone)",
  },
  header: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    padding: "8px 12px",
  },
  headerBlurred: { background: "#f0fdf4", borderBottom: "2px solid #86efac" },
  headerOriginal: { background: "#fff7ed", borderBottom: "2px solid #fdba74" },
  badge: {
    display: "inline-flex", alignItems: "center", gap: 4,
    fontSize: "0.68rem", fontWeight: 700, borderRadius: 6, padding: "3px 8px",
  },
  badgeBlurred: { background: "#dcfce7", color: "#15803d", border: "1px solid #86efac" },
  badgeOriginal: { background: "#ffedd5", color: "#c2410c", border: "1px solid #fdba74" },
  dlBtn: {
    width: 26, height: 26, borderRadius: 6, cursor: "pointer",
    background: "var(--bg-card)", border: "1px solid var(--border-stat-small)", color: "var(--accent)",
    display: "flex", alignItems: "center", justifyContent: "center",
  },
  imgArea: {
    flex: 1, minHeight: 180, display: "flex", alignItems: "center",
    justifyContent: "center", padding: "0.75rem", background: "var(--bg-card)",
  },
  center: { display: "flex", flexDirection: "column", alignItems: "center", gap: 8 },
  hint: { fontSize: "0.73rem", color: "var(--text-muted)", textAlign: "center" },
  img: { maxWidth: "100%", maxHeight: 320, objectFit: "contain", borderRadius: 8 },
};

// ─────────────────────────────────────────────────────────────────────────────
// Warning dialog before showing original
// ─────────────────────────────────────────────────────────────────────────────
function WarnConfirm({ doc, onConfirm, onCancel }) {
  const piiTypes = Object.entries(doc.detected_pii || {})
    .filter(([, v]) => v > 0).map(([k]) => k.replace(/_/g, " ")).join(", ");

  return (
    <div style={wc.overlay}>
      <div style={wc.box}>
        <div style={wc.iconWrap}><AlertTriangle size={26} color="#f59e0b" /></div>
        <h3 style={wc.title}>Sensitive Data Warning</h3>
        <p style={wc.body}>
          The original document contains <strong>unmasked PII</strong>:{" "}
          <span style={wc.types}>{piiTypes || "personal information"}</span>.
          Only view this in a private, secure setting.
        </p>
        <div style={wc.actions}>
          <button style={wc.cancelBtn} onClick={onCancel}>
            <X size={13} /> Cancel
          </button>
          <button style={wc.confirmBtn} onClick={onConfirm}>
            <Eye size={13} /> Show original
          </button>
        </div>
      </div>
    </div>
  );
}

const wc = {
  overlay: {
    position: "absolute", inset: 0, zIndex: 20,
    background: "rgba(15,23,42,0.65)", backdropFilter: "blur(4px)",
    display: "flex", alignItems: "center", justifyContent: "center",
    borderRadius: 14, padding: "1rem",
  },
  box: {
    background: "var(--bg-card)", border: "1px solid #fde68a",
    borderRadius: 14, padding: "1.5rem", maxWidth: 320, textAlign: "center",
    boxShadow: "0 20px 60px rgba(0,0,0,0.25)",
  },
  iconWrap: {
    width: 50, height: 50, borderRadius: "50%",
    background: "#fff7ed", border: "2px solid #fde68a",
    display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 1rem",
  },
  title: { fontSize: "1rem", fontWeight: 700, color: "var(--text-primary)", margin: "0 0 0.5rem" },
  body: { fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.6, margin: "0 0 1.25rem" },
  types: { color: "#d97706", fontWeight: 600 },
  actions: { display: "flex", gap: "0.6rem" },
  cancelBtn: {
    flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
    padding: "0.6rem", borderRadius: 8, border: "1px solid var(--border-stat-small)",
    background: "var(--bg-card)", color: "var(--text-secondary)", cursor: "pointer",
    fontSize: "0.8rem", fontFamily: "inherit", fontWeight: 500,
  },
  confirmBtn: {
    flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
    padding: "0.6rem", borderRadius: 8, border: "none",
    background: "#fff7ed", color: "#c2410c", cursor: "pointer",
    fontSize: "0.8rem", fontWeight: 700, fontFamily: "inherit",
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Main Dashboard
// ─────────────────────────────────────────────────────────────────────────────
export default function UserDashboard({ token }) {
  const [docs, setDocs]                 = useState([]);
  const [loading, setLoading]           = useState(true);
  const [selected, setSelected]         = useState(null);
  const [showOriginalFor, setShowOriginalFor] = useState(null);
  const [warnDoc, setWarnDoc]           = useState(null);

  const fetchDocs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${API}/my-documents`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setDocs(res.data.documents || []);
    } catch {
      toast.error("Could not load your documents.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { fetchDocs(); }, [fetchDocs]);

  const selectDoc = (doc) => {
    setSelected(doc);
    setShowOriginalFor(null);
    setWarnDoc(null);
  };

  const deleteDoc = async (fileId) => {
    try {
      await axios.delete(`${API}/my-documents/${fileId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setDocs((prev) => prev.filter((d) => d.file_id !== fileId));
      if (selected?.file_id === fileId) { setSelected(null); setShowOriginalFor(null); }
      toast.success("Document removed.");
    } catch {
      toast.error("Could not delete document.");
    }
  };

  const handleViewOriginal = (doc) => {
    if (showOriginalFor === doc.file_id) { setShowOriginalFor(null); return; }
    setWarnDoc(doc);
  };

  const confirmOriginal = () => {
    setShowOriginalFor(warnDoc.file_id);
    setWarnDoc(null);
  };

  const fmt = (iso) => new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });

  // ── Loading ──────────────────────────────────────────────────────────────
  if (loading) return (
    <div style={s.center}>
      <div style={s.spinner} />
      <p style={s.hint}>Loading your documents…</p>
    </div>
  );

  // ── Empty ────────────────────────────────────────────────────────────────
  if (docs.length === 0) return (
    <div style={s.center}>
      <Shield size={40} color="#cbd5e0" />
      <p style={s.emptyTitle}>No documents yet</p>
      <p style={s.hint}>Process a file to see it appear here.</p>
    </div>
  );

  const isShowingOriginal = selected && showOriginalFor === selected.file_id;

  return (
    <div style={s.root}>

      {/* ── Header ── */}
      <div style={s.header}>
        <h2 style={s.title}>Your Protected Documents</h2>
        <button style={s.refreshBtn} onClick={fetchDocs} title="Refresh">
          <RefreshCw size={15} color="#667eea" />
        </button>
      </div>

      <div style={s.layout}>

        {/* ── LEFT: document list ── */}
        <div style={s.list}>
          {docs.map((doc) => (
            <div
              key={doc.file_id}
              style={{ ...s.docCard, ...(selected?.file_id === doc.file_id ? s.docCardActive : {}) }}
              onClick={() => selectDoc(doc)}
            >
              <div style={s.docIcon}>
                {doc.original_filename?.match(/\.(png|jpg|jpeg)$/i)
                  ? <ImageIcon size={16} color="#667eea" />
                  : <FileText size={16} color="#667eea" />}
              </div>
              <div style={s.docInfo}>
                <p style={s.docName}>{doc.original_filename}</p>
                <div style={s.docMeta}>
                  <Clock size={10} color="var(--text-muted)" />
                  <span style={s.docDate}>{fmt(doc.processed_at)}</span>
                </div>
                <span style={s.piiBadge}>{doc.total_pii_found} PII found</span>
              </div>
              <ChevronRight size={14} color="var(--text-muted)" />
            </div>
          ))}
        </div>

        {/* ── RIGHT: detail panel ── */}
        <div style={s.detail}>
          {selected ? (
            <div style={{ position: "relative" }}>

              {/* Warning overlay */}
              {warnDoc && (
                <WarnConfirm
                  doc={warnDoc}
                  onConfirm={confirmOriginal}
                  onCancel={() => setWarnDoc(null)}
                />
              )}

              {/* Title + delete */}
              <div style={s.detailTop}>
                <div>
                  <h3 style={s.detailTitle}>{selected.original_filename}</h3>
                  <div style={s.detailDate}>
                    <Clock size={11} color="var(--text-muted)" />
                    <span>{fmt(selected.processed_at)}</span>
                  </div>
                </div>
                <button style={s.deleteBtn} onClick={() => deleteDoc(selected.file_id)}>
                  <Trash2 size={14} />
                </button>
              </div>

              {/* PII breakdown */}
              <div style={s.piiRow}>
                {Object.entries(selected.detected_pii || {}).map(([k, v]) =>
                  v > 0 ? (
                    <div key={k} style={s.piiChip}>
                      <span style={s.piiCount}>{v}</span>
                      <span style={s.piiType}>{k.replace(/_/g, " ")}</span>
                    </div>
                  ) : null
                )}
                <div style={s.totalChip}>
                  <span style={s.totalNum}>{selected.total_pii_found}</span>
                  <span style={s.totalLbl}>total</span>
                </div>
              </div>

              {/* View original toggle */}
              <button
                style={{ ...s.viewOrigBtn, ...(isShowingOriginal ? s.viewOrigBtnOn : {}) }}
                onClick={() => handleViewOriginal(selected)}
              >
                {isShowingOriginal
                  ? <><EyeOff size={14} /> Hide Original</>
                  : <><Eye size={14} /> View Original Document</>
                }
              </button>

              {/* Image panels */}
              <div style={s.imagePanels}>
                <ImagePanel
                  key={`blurred-${selected.file_id}`}
                  fileId={selected.file_id}
                  type="blurred"
                  token={token}
                  label="blurred"
                  badge="🔒 Blurred — Protected"
                  isOriginal={false}
                />
                {isShowingOriginal && (
                  <ImagePanel
                    key={`original-${selected.file_id}`}
                    fileId={selected.file_id}
                    type="original"
                    token={token}
                    label="original"
                    badge="⚠ Original — PII Visible"
                    isOriginal={true}
                  />
                )}
              </div>

            </div>
          ) : (
            <div style={s.detailEmpty}>
              <Shield size={36} color="#e2e8f0" />
              <p style={s.emptyTitle}>Select a document</p>
              <p style={s.hint}>Click any document on the left to view details</p>
            </div>
          )}
        </div>

      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Styles — light theme to match white upload-card background
// ─────────────────────────────────────────────────────────────────────────────
const s = {
  root: { width: "100%" },

  center: {
    display: "flex", flexDirection: "column", alignItems: "center",
    gap: "0.75rem", padding: "3rem 0",
  },
  spinner: {
    width: 36, height: 36, border: "3px solid var(--border-stat-small)",
    borderTopColor: "var(--accent)", borderRadius: "50%",
    animation: "spin 0.8s linear infinite",
  },
  hint: { fontSize: "0.82rem", color: "var(--text-muted)", margin: 0, textAlign: "center" },
  emptyTitle: { fontSize: "1rem", fontWeight: 600, color: "var(--text-secondary)", margin: 0 },

  header: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    marginBottom: "1.25rem",
  },
  title: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: "1.15rem", fontWeight: 700, color: "var(--text-primary)", margin: 0,
  },
  refreshBtn: {
    width: 34, height: 34, background: "var(--bg-dropzone)", border: "1px solid var(--border-stat-small)",
    borderRadius: 8, cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "center",
  },

  layout: {
    display: "grid", gridTemplateColumns: "260px 1fr",
    gap: "1.25rem", alignItems: "start",
  },

  // Left list
  list: { display: "flex", flexDirection: "column", gap: "0.5rem" },
  docCard: {
    display: "flex", alignItems: "center", gap: "0.65rem",
    padding: "0.75rem 0.875rem",
    background: "var(--bg-dropzone)", border: "1px solid var(--border-stat-small)",
    borderRadius: 10, cursor: "pointer", transition: "all 0.15s ease",
  },
  docCardActive: {
    background: "var(--accent-bg)", border: "1px solid var(--accent)",
    boxShadow: "0 0 0 3px rgba(102,126,234,0.1)",
  },
  docIcon: {
    width: 32, height: 32, borderRadius: 8, background: "var(--accent-bg)",
    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
  },
  docInfo: { flex: 1, minWidth: 0 },
  docName: {
    fontSize: "0.78rem", fontWeight: 600, color: "var(--text-primary)",
    whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", margin: 0,
  },
  docMeta: { display: "flex", alignItems: "center", gap: 4, marginTop: 3 },
  docDate: { fontSize: "0.67rem", color: "var(--text-muted)" },
  piiBadge: {
    display: "inline-block", marginTop: 4,
    fontSize: "0.62rem", fontWeight: 700, letterSpacing: "0.03em",
    background: "var(--accent-bg)", color: "var(--accent)",
    border: "1px solid var(--accent-border)", borderRadius: 5, padding: "1px 6px",
  },

  // Right detail
  detail: {
    background: "var(--bg-dropzone)", border: "1px solid var(--border-stat-small)",
    borderRadius: 14, padding: "1.25rem", minHeight: 300, position: "relative",
  },
  detailTop: {
    display: "flex", alignItems: "flex-start", justifyContent: "space-between",
    marginBottom: "0.875rem",
  },
  detailTitle: {
    fontSize: "0.9rem", fontWeight: 700, color: "var(--text-primary)",
    margin: 0, wordBreak: "break-all",
  },
  detailDate: {
    display: "flex", alignItems: "center", gap: 4,
    fontSize: "0.7rem", color: "var(--text-muted)", marginTop: 4,
  },
  deleteBtn: {
    padding: "0.45rem 0.6rem", background: "#fff5f5",
    border: "1px solid #fecaca", color: "#ef4444",
    borderRadius: 8, cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
  },

  piiRow: { display: "flex", flexWrap: "wrap", gap: "0.35rem", marginBottom: "1rem" },
  piiChip: {
    display: "flex", alignItems: "center", gap: 4,
    background: "var(--bg-card)", border: "1px solid var(--border-stat-small)",
    borderRadius: 7, padding: "3px 8px",
  },
  piiCount: { fontSize: "0.8rem", fontWeight: 700, color: "var(--accent)" },
  piiType: { fontSize: "0.68rem", color: "var(--text-secondary)", textTransform: "capitalize" },
  totalChip: {
    display: "flex", alignItems: "center", gap: 4,
    background: "linear-gradient(135deg,#667eea,#764ba2)",
    border: "none", borderRadius: 7, padding: "3px 10px",
  },
  totalNum: { fontSize: "0.9rem", fontWeight: 800, color: "white" },
  totalLbl: { fontSize: "0.65rem", color: "rgba(255,255,255,0.8)", fontWeight: 600 },

  viewOrigBtn: {
    width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
    padding: "0.6rem", borderRadius: 10, marginBottom: "1rem",
    background: "var(--accent-bg)", border: "1px solid var(--accent-border)",
    color: "var(--accent)", cursor: "pointer", fontSize: "0.82rem", fontWeight: 600,
    fontFamily: "inherit", transition: "all 0.2s",
  },
  viewOrigBtnOn: {
    background: "#fff7ed", border: "1px solid #fdba74", color: "#c2410c",
  },

  imagePanels: { display: "flex", gap: "0.75rem", flexWrap: "wrap" },

  detailEmpty: {
    display: "flex", flexDirection: "column", alignItems: "center",
    justifyContent: "center", gap: "0.6rem", padding: "3rem 0",
  },
};