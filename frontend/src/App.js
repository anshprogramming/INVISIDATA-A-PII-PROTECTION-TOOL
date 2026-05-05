import { useState, useEffect, useRef, useCallback } from "react";
import "@/App.css";
import axios from "axios";
import {
  Upload, Shield, Download, AlertCircle, CheckCircle,
  FileText, Eye, RefreshCw,
  ToggleLeft, ToggleRight, LayoutDashboard, FolderOpen,
  Pencil, Trash2, MousePointer, PlusCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import LoginPage from "@/components/ui/LoginPage";
import UserDashboard from "@/components/ui/UserDashboard";
import UserProfileDropdown from "@/components/ui/UserProfileDropdown";

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;

function getTabFromHash() {
  const hash = window.location.hash.replace("#", "");
  return hash === "dashboard" ? "dashboard" : "upload";
}

/* ─── colour badges per PII type ─────────────────────────────────────────── */
const TYPE_COLOR = {
  person:  "#e53e3e", name:    "#e53e3e",
  email:   "#3182ce", phone:   "#3182ce", mobile:  "#3182ce",
  pan:     "#dd6b20", aadhaar: "#dd6b20", passport:"#dd6b20", voter:"#dd6b20",
  account: "#805ad5", ifsc:    "#805ad5", micr:    "#805ad5", txn:  "#805ad5",
  date:    "#2f855a", dob:     "#2f855a",
  address: "#00897b", pin:     "#00897b",
  uhid:    "#c53030", opd:     "#c53030",
  url:     "#b7791f", ip:      "#b7791f",
  custom:  "#6b46c1",
};
const badgeColor = (type = "") => {
  const t = type.toLowerCase();
  for (const [k, c] of Object.entries(TYPE_COLOR)) if (t.includes(k)) return c;
  return "#718096";
};

/* ─── step indicator ─────────────────────────────────────────────────────── */
function StepBar({ step }) {
  const steps = ["Upload", "Review PII", "Result & Draw"];
  return (
    <div style={{ display:"flex", justifyContent:"center", gap:0,
                  marginBottom:"1.5rem", userSelect:"none" }}>
      {steps.map((s, i) => {
        const active = i === step, done = i < step;
        return (
          <div key={s} style={{ display:"flex", alignItems:"center" }}>
            <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:4, width:100 }}>
              <div style={{
                width:32, height:32, borderRadius:"50%",
                background: done ? "#667eea" : active ? "#764ba2" : "#e2e8f0",
                color: (done||active) ? "#fff" : "#a0aec0",
                display:"flex", alignItems:"center", justifyContent:"center",
                fontWeight:700, fontSize:14,
                boxShadow: active ? "0 0 0 4px rgba(102,126,234,0.25)" : "none",
                transition:"all 0.3s",
              }}>
                {done ? <CheckCircle size={16}/> : i+1}
              </div>
              <span style={{ fontSize:11, fontWeight:active?700:400,
                             color:active?"#4a5568":"#a0aec0", textAlign:"center" }}>{s}</span>
            </div>
            {i < steps.length-1 && (
              <div style={{ width:40, height:2, marginBottom:18,
                            background:done?"#667eea":"#e2e8f0", transition:"background 0.3s" }}/>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ─── PII item row ────────────────────────────────────────────────────────── */
function PIIItem({ item, checked, onToggle }) {
  const color = badgeColor(item.pii_type);
  return (
    <div onClick={() => onToggle(item.pii_id)} style={{
      display:"flex", alignItems:"center", gap:12,
      padding:"10px 14px", borderRadius:10, cursor:"pointer",
      border:`2px solid ${checked ? color : "#e2e8f0"}`,
      background: checked ? `${color}10` : "#fafafa",
      transition:"all 0.2s", marginBottom:8,
    }}>
      <div style={{
        width:20, height:20, borderRadius:6, flexShrink:0,
        border:`2px solid ${checked ? color : "#cbd5e0"}`,
        background: checked ? color : "transparent",
        display:"flex", alignItems:"center", justifyContent:"center", transition:"all 0.2s",
      }}>
        {checked && <CheckCircle size={12} color="#fff" strokeWidth={3}/>}
      </div>
      <span style={{ fontSize:10, fontWeight:700, padding:"2px 8px", borderRadius:20,
        background:`${color}20`, color, border:`1px solid ${color}40`,
        whiteSpace:"nowrap", flexShrink:0 }}>{item.label}</span>
      <span style={{ fontSize:13, color:"#4a5568", overflow:"hidden",
        textOverflow:"ellipsis", whiteSpace:"nowrap", flex:1 }}>{item.text_snippet||"—"}</span>
      <span style={{
        fontSize:10, padding:"2px 7px", borderRadius:20, flexShrink:0,
        background: item.confidence==="high" ? "#c6f6d5" : "#fefcbf",
        color:      item.confidence==="high" ? "#276749" : "#744210", fontWeight:600,
      }}>{item.confidence==="high" ? "High" : "Medium"}</span>
    </div>
  );
}

/* ─── Draw-to-Blur Canvas ─────────────────────────────────────────────────── */
function DrawCanvas({ imgSrc, drawnBoxes, setDrawnBoxes }) {
  const canvasRef = useRef(null);
  const imgRef    = useRef(null);
  const drawing   = useRef(false);
  const startPt   = useRef({ x:0, y:0 });
  const [mode, setMode] = useState("draw");

  const paint = useCallback(() => {
    const canvas = canvasRef.current, img = imgRef.current;
    if (!canvas || !img || !img.complete) return;
    const ctx = canvas.getContext("2d");
    canvas.width  = img.naturalWidth  || img.width;
    canvas.height = img.naturalHeight || img.height;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawnBoxes.forEach((b, idx) => {
      const x=b.x*canvas.width, y=b.y*canvas.height, w=b.w*canvas.width, h=b.h*canvas.height;
      ctx.fillStyle="#rgba(107,70,193,0.25)"; ctx.strokeStyle="#6b46c1"; ctx.lineWidth=2;
      ctx.setLineDash([6,3]);
      ctx.fillStyle="rgba(107,70,193,0.25)";
      ctx.fillRect(x,y,w,h); ctx.strokeRect(x,y,w,h); ctx.setLineDash([]);
      ctx.fillStyle="#6b46c1"; ctx.font="bold 11px sans-serif";
      ctx.fillText(`Custom #${idx+1}`, x+4, y+14);
      ctx.fillStyle="#e53e3e"; ctx.beginPath();
      ctx.arc(x+w-8, y+8, 8, 0, Math.PI*2); ctx.fill();
      ctx.fillStyle="#fff"; ctx.font="bold 11px sans-serif";
      ctx.fillText("✕", x+w-13, y+12);
    });
  }, [drawnBoxes]);

  useEffect(() => { paint(); }, [paint]);

  const getPos = (e) => {
    const canvas=canvasRef.current, rect=canvas.getBoundingClientRect();
    const scaleX=canvas.width/rect.width, scaleY=canvas.height/rect.height;
    const cx=e.touches?e.touches[0].clientX:e.clientX;
    const cy=e.touches?e.touches[0].clientY:e.clientY;
    return { x:((cx-rect.left)*scaleX)/canvas.width, y:((cy-rect.top)*scaleY)/canvas.height };
  };

  const onDown = (e) => {
    e.preventDefault();
    const pos=getPos(e);
    if (mode==="erase") {
      const canvas=canvasRef.current, px=pos.x*canvas.width, py=pos.y*canvas.height;
      const idx=drawnBoxes.findIndex(b => {
        const bx=b.x*canvas.width+b.w*canvas.width-8, by=b.y*canvas.height+8;
        return Math.hypot(px-bx,py-by)<12 ||
               (pos.x>=b.x&&pos.x<=b.x+b.w&&pos.y>=b.y&&pos.y<=b.y+b.h);
      });
      if (idx!==-1) setDrawnBoxes(prev=>prev.filter((_,i)=>i!==idx));
      return;
    }
    drawing.current=true; startPt.current=pos;
  };

  const onMove = (e) => {
    if (!drawing.current||mode!=="draw") return;
    e.preventDefault();
    const pos=getPos(e), canvas=canvasRef.current, ctx=canvas.getContext("2d");
    paint();
    const x=Math.min(startPt.current.x,pos.x)*canvas.width;
    const y=Math.min(startPt.current.y,pos.y)*canvas.height;
    const w=Math.abs(pos.x-startPt.current.x)*canvas.width;
    const h=Math.abs(pos.y-startPt.current.y)*canvas.height;
    ctx.fillStyle="rgba(107,70,193,0.15)"; ctx.strokeStyle="#6b46c1";
    ctx.lineWidth=2; ctx.setLineDash([6,3]);
    ctx.fillRect(x,y,w,h); ctx.strokeRect(x,y,w,h); ctx.setLineDash([]);
  };

  const onUp = (e) => {
    if (!drawing.current||mode!=="draw") return;
    drawing.current=false;
    const src=e.changedTouches?{clientX:e.changedTouches[0].clientX,clientY:e.changedTouches[0].clientY}:e;
    const pos=getPos(src);
    const b={
      x:Math.min(startPt.current.x,pos.x), y:Math.min(startPt.current.y,pos.y),
      w:Math.abs(pos.x-startPt.current.x), h:Math.abs(pos.y-startPt.current.y),
    };
    if (b.w>0.01&&b.h>0.005) setDrawnBoxes(prev=>[...prev,b]);
  };

  return (
    <div>
      <div style={{ display:"flex", gap:8, marginBottom:"0.75rem", alignItems:"center", flexWrap:"wrap" }}>
        <Button variant={mode==="draw"?"default":"outline"} onClick={()=>setMode("draw")}
          style={{ fontSize:12, padding:"6px 14px", borderRadius:10,
                   background:mode==="draw"?"linear-gradient(135deg,#667eea,#764ba2)":undefined,
                   color:mode==="draw"?"#fff":undefined }}>
          <Pencil size={13} style={{marginRight:5}}/> Draw Region
        </Button>
        <Button variant={mode==="erase"?"default":"outline"} onClick={()=>setMode("erase")}
          style={{ fontSize:12, padding:"6px 14px", borderRadius:10,
                   background:mode==="erase"?"#fed7d7":undefined,
                   color:mode==="erase"?"#c53030":undefined }}>
          <Trash2 size={13} style={{marginRight:5}}/> Erase Region
        </Button>
        {drawnBoxes.length>0 && (
          <Button variant="outline" onClick={()=>setDrawnBoxes([])}
            style={{ fontSize:12, padding:"6px 14px", borderRadius:10,
                     color:"#c53030", borderColor:"#fed7d7" }}>
            Clear All ({drawnBoxes.length})
          </Button>
        )}
        <span style={{ fontSize:11, color:"#a0aec0", marginLeft:"auto" }}>
          {mode==="draw"?"Click & drag to mark an area":"Click a region to remove it"}
        </span>
      </div>

      <div style={{ position:"relative", display:"inline-block", width:"100%" }}>
        <img ref={imgRef} src={imgSrc} alt="Document" onLoad={paint}
          style={{ width:"100%", borderRadius:12, display:"block",
                   boxShadow:"0 4px 20px rgba(0,0,0,0.1)" }}/>
        <canvas ref={canvasRef}
          onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp}
          onMouseLeave={()=>{drawing.current=false;}}
          onTouchStart={onDown} onTouchMove={onMove} onTouchEnd={onUp}
          style={{ position:"absolute", top:0, left:0, width:"100%", height:"100%",
                   cursor:mode==="draw"?"crosshair":"pointer", borderRadius:12 }}/>
      </div>

      {drawnBoxes.length>0 && (
        <div style={{ marginTop:"0.75rem", padding:"10px 14px", borderRadius:10,
                      background:"#faf5ff", border:"1px solid #d6bcfa",
                      fontSize:12, color:"#553c9a" }}>
          <strong>{drawnBoxes.length} custom region{drawnBoxes.length!==1?"s":""}</strong> marked —
          click <em>"Apply Custom Blur"</em> below to black them out.
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════ MAIN APP ═══════════════════════════════════ */
function App() {
  /* auth (ORIGINAL) */
  const [user, setUser]                   = useState(null);
  const [token, setToken]                 = useState(null);
  const [authChecking, setAuthChecking]   = useState(true);

  /* navigation (ORIGINAL) */
  const [activeTab, setActiveTab]         = useState(getTabFromHash);
  const [theme, setTheme]                 = useState(()=>localStorage.getItem("theme")||"light");

  /* upload */
  const [selectedFile, setSelectedFile]   = useState(null);
  const [filePreview, setFilePreview]     = useState(null);
  const [isDragging, setIsDragging]       = useState(false);

  /* 3-step flow */
  const [step, setStep]                   = useState(0);
  const [scanning, setScanning]           = useState(false);
  const [applying, setApplying]           = useState(false);
  const [customApplying, setCustomApplying] = useState(false);

  /* PII preview */
  const [previewData, setPreviewData]     = useState(null);
  const [previewImgUrl, setPreviewImgUrl] = useState(null);
  const [selectedIds, setSelectedIds]     = useState(new Set());

  /* result */
  const [result, setResult]               = useState(null);
  const [resultImgUrl, setResultImgUrl]   = useState(null);

  /* draw-to-blur */
  const [drawnBoxes, setDrawnBoxes]       = useState([]);
  const [showDrawPanel, setShowDrawPanel] = useState(false);

  /* theme (ORIGINAL) */
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("theme", theme);
  }, [theme]);
  const toggleTheme = () => setTheme(t=>t==="light"?"dark":"light");

  /* hash nav (ORIGINAL) */
  const navigateTo = useCallback((tab) => {
    window.location.hash=tab; setActiveTab(tab);
  }, []);
  useEffect(() => {
    const onChange=()=>setActiveTab(getTabFromHash());
    window.addEventListener("hashchange",onChange);
    return ()=>window.removeEventListener("hashchange",onChange);
  }, []);

  /* token verify (ORIGINAL) */
  useEffect(() => {
    const verify=async()=>{
      const savedToken=localStorage.getItem("token");
      if (!savedToken){setAuthChecking(false);return;}
      try {
        const res=await axios.get(`${API}/me`,{headers:{Authorization:`Bearer ${savedToken}`}});
        setUser(res.data); setToken(savedToken);
      } catch { localStorage.removeItem("token"); localStorage.removeItem("user"); }
      finally { setAuthChecking(false); }
    };
    verify();
  }, []);

  /* auth handlers (ORIGINAL) */
  const handleAuthSuccess=(u,t)=>{ setUser(u); setToken(t); window.location.hash="upload"; };
  const handleLogout=()=>{
    localStorage.removeItem("token"); localStorage.removeItem("user");
    setUser(null); setToken(null); reset(); window.location.hash="";
  };

  /* file select */
  const handleFileSelect=(file)=>{
    if (!file) return;
    const ok=["image/png","image/jpeg","image/jpg","application/pdf"];
    if (!ok.includes(file.type)){toast.error("Only PNG, JPG, PDF allowed.");return;}
    if (file.size>10*1024*1024){toast.error("File must be < 10 MB.");return;}
    setSelectedFile(file);
    setResult(null);setPreviewData(null);setPreviewImgUrl(null);
    setDrawnBoxes([]);setShowDrawPanel(false);
    if (file.type.startsWith("image/")){
      const r=new FileReader(); r.onloadend=()=>setFilePreview(r.result); r.readAsDataURL(file);
    } else setFilePreview(null);
  };

  /* scan */
  const scanForPII=async()=>{
    if (!selectedFile){toast.error("Please select a file first.");return;}
    setScanning(true);
    try {
      const fd=new FormData(); fd.append("file",selectedFile);
      const {data}=await axios.post(`${API}/preview-pii`,fd,{
        headers:{"Content-Type":"multipart/form-data",...(token?{Authorization:`Bearer ${token}`}:{})},
      });
      setPreviewData(data);
      setPreviewImgUrl(`${BACKEND_URL}${data.preview_url}?t=${Date.now()}`);
      setSelectedIds(new Set(data.detected_items.map(i=>i.pii_id)));
      setStep(1);
      toast.success(`Found ${data.total_detected} PII item(s). Review and confirm.`);
    } catch(err){ toast.error(err.response?.data?.detail||"Scan failed. Please try again."); }
    finally { setScanning(false); }
  };

  /* apply PII blur */
  const applyRedaction=async()=>{
    if (!previewData) return;
    if (selectedIds.size===0) toast("No items selected.",{icon:"⚠️"});
    setApplying(true);
    try {
      const {data}=await axios.post(`${API}/confirm-redact`,
        {session_id:previewData.session_id,selected_ids:[...selectedIds]},
        {headers:token?{Authorization:`Bearer ${token}`}:{}});
      setResult(data);
      setResultImgUrl(`${BACKEND_URL}/api/download/${data.file_id}?t=${Date.now()}`);
      setDrawnBoxes([]); setShowDrawPanel(false); setStep(2);
      toast.success(`Blurred ${data.total_pii_found} PII item(s) successfully!`);
    } catch(err){ toast.error(err.response?.data?.detail||"Redaction failed."); }
    finally { setApplying(false); }
  };

  /* apply custom drawn boxes */
  const applyCustomBlur=async()=>{
    if (!result) return;
    if (drawnBoxes.length===0){toast("Draw at least one region first.",{icon:"⚠️"});return;}
    setCustomApplying(true);
    try {
      const {data}=await axios.post(`${API}/custom-blur`,
        {file_id:result.file_id,boxes:drawnBoxes,label:"custom"},
        {headers:token?{Authorization:`Bearer ${token}`}:{}});
      setResult(data);
      setResultImgUrl(`${BACKEND_URL}/api/download/${data.file_id}?t=${Date.now()}`);
      setDrawnBoxes([]);
      toast.success(`${drawnBoxes.length} custom region(s) blurred!`);
    } catch(err){ toast.error(err.response?.data?.detail||"Custom blur failed."); }
    finally { setCustomApplying(false); }
  };

  /* download */
  const downloadBlurred=async()=>{
    if (!result) return;
    try {
      const {data}=await axios.get(`${API}/download/${result.file_id}`,
        {responseType:"blob",headers:token?{Authorization:`Bearer ${token}`}:{}});
      const url=window.URL.createObjectURL(new Blob([data]));
      const link=document.createElement("a");
      link.href=url; link.setAttribute("download",`blurred_${result.original_filename}`);
      document.body.appendChild(link); link.click(); link.remove();
      window.URL.revokeObjectURL(url); toast.success("Downloaded!");
    } catch { toast.error("Download failed."); }
  };

  /* reset */
  const reset=()=>{
    setSelectedFile(null);setFilePreview(null);setIsDragging(false);
    setPreviewData(null);setPreviewImgUrl(null);setSelectedIds(new Set());
    setResult(null);setResultImgUrl(null);setStep(0);
    setDrawnBoxes([]);setShowDrawPanel(false);
  };

  const selectAll=()=>setSelectedIds(new Set(previewData.detected_items.map(i=>i.pii_id)));
  const selectNone=()=>setSelectedIds(new Set());
  const toggleItem=(id)=>setSelectedIds(prev=>{const n=new Set(prev);n.has(id)?n.delete(id):n.add(id);return n;});

  /* ─── loading (ORIGINAL) ─────────────────────────────────────────────── */
  if (authChecking) return (
    <div style={st.loadScreen}>
      <div style={st.loadLogo}><Shield size={26} color="#a78bfa"/></div>
      <div style={st.loadSpinner}/>
      <p style={st.loadText}>Verifying session…</p>
    </div>
  );

  /* ─── login (ORIGINAL) ───────────────────────────────────────────────── */
  if (!user) return <LoginPage onAuthSuccess={handleAuthSuccess}/>;

  /* ─── main render ────────────────────────────────────────────────────── */
  return (
    <div className="App">

      {/* HERO + user bar top-right (ORIGINAL) */}
      <div className="hero-section">
        <div className="hero-background"/>
        <div className="hero-content">
          <div className="logo-container"><Shield className="logo-icon"/></div>
          <h1 className="hero-title">INVISIDATA</h1>
          <p className="hero-subtitle">Automated PII Detection & Protection</p>
          <p className="hero-description">
            Review every detected item before anything is blurred — you stay in control.
          </p>
        </div>

        {/* ── top-right user bar (ORIGINAL — profile button lives here) ── */}
        <div style={st.userBar}>
          <button className="theme-toggle" onClick={toggleTheme} title="Toggle theme">
            <div className={`theme-toggle-track ${theme==="dark"?"dark":""}`}>
              <div className="theme-toggle-thumb">{theme==="dark"?"🌙":"☀️"}</div>
            </div>
            {theme==="dark"?"Dark":"Light"}
          </button>
          <UserProfileDropdown user={user} token={token} onLogout={handleLogout}/>
        </div>
      </div>

      {/* Tab bar (ORIGINAL) */}
      <div style={st.tabBar}>
        <button style={{...st.tabBtn,...(activeTab==="upload"?st.tabBtnActive:{})}}
          onClick={()=>{navigateTo("upload");reset();}}>
          <Upload size={15}/> Upload
        </button>
        <button style={{...st.tabBtn,...(activeTab==="dashboard"?st.tabBtnActive:{})}}
          onClick={()=>navigateTo("dashboard")}>
          <FolderOpen size={15}/> My Documents
        </button>
      </div>

      <div className="main-container">

        {/* DASHBOARD TAB (ORIGINAL) */}
        {activeTab==="dashboard" && (
          <Card className="upload-card"><UserDashboard token={token}/></Card>
        )}

        {/* UPLOAD TAB — 3-step flow */}
        {activeTab==="upload" && (
          <>
            <StepBar step={step}/>

            {/* STEP 0 — Upload */}
            {step===0 && (
              <Card className="upload-card">
                <div className="card-header">
                  <Upload className="header-icon"/>
                  <h2 className="card-title">Upload Document</h2>
                  <p className="card-subtitle">PNG, JPG, JPEG or PDF — max 10 MB</p>
                </div>
                <div
                  className={`drop-zone ${isDragging?"dragging":""} ${selectedFile?"has-file":""}`}
                  onDrop={e=>{e.preventDefault();setIsDragging(false);handleFileSelect(e.dataTransfer.files[0]);}}
                  onDragOver={e=>{e.preventDefault();setIsDragging(true);}}
                  onDragLeave={()=>setIsDragging(false)}
                >
                  {selectedFile?(
                    <div className="file-preview">
                      {filePreview
                        ?<img src={filePreview} alt="preview" className="preview-image"/>
                        :<div className="pdf-preview"><FileText className="pdf-icon"/><span>{selectedFile.name}</span></div>}
                      <Button variant="outline" onClick={reset} className="change-file-btn">Change File</Button>
                    </div>
                  ):(
                    <>
                      <div className="upload-icon-container"><Upload className="upload-icon"/></div>
                      <p className="drop-text">Drag & drop your file here</p>
                      <p className="or-text">or</p>
                      <input type="file" id="file-input" className="file-input" accept=".png,.jpg,.jpeg,.pdf"
                        onChange={e=>handleFileSelect(e.target.files[0])}/>
                      <label htmlFor="file-input" className="file-label">Browse Files</label>
                      <p className="file-info">PNG, JPG, JPEG, PDF (Max 10MB)</p>
                    </>
                  )}
                </div>
                {selectedFile && (
                  <Button onClick={scanForPII} disabled={scanning} className="process-btn">
                    {scanning?<><div className="spinner"/> Scanning for PII…</>
                             :<><Eye className="btn-icon"/> Scan for PII</>}
                  </Button>
                )}
                {scanning && (
                  <div className="progress-container">
                    <Progress value={55} className="progress-bar"/>
                    <p className="progress-text">Detecting PII — this takes a few seconds…</p>
                  </div>
                )}
              </Card>
            )}

            {/* STEP 1 — Review PII */}
            {step===1 && previewData && (
              <div style={{display:"flex",gap:"1.5rem",flexWrap:"wrap"}}>

                {/* left: highlighted image */}
                <Card style={{flex:"1 1 380px",padding:"1.5rem",borderRadius:24,boxShadow:"0 20px 60px rgba(0,0,0,0.08)"}}>
                  <h3 style={{fontFamily:"Space Grotesk,sans-serif",fontSize:"1.1rem",fontWeight:600,color:"#1a202c",marginBottom:"1rem"}}>
                    Detected PII — highlighted
                  </h3>
                  {previewImgUrl
                    ?<img src={previewImgUrl} alt="PII highlighted preview"
                        style={{width:"100%",borderRadius:12,boxShadow:"0 4px 20px rgba(0,0,0,0.1)"}}/>
                    :<div style={{height:200,display:"flex",alignItems:"center",justifyContent:"center",color:"#a0aec0"}}>No preview available</div>
                  }
                  <div style={{marginTop:"1rem",display:"flex",flexWrap:"wrap",gap:6}}>
                    {[["#e53e3e","Names"],["#3182ce","Contact"],["#dd6b20","IDs"],
                      ["#805ad5","Financial"],["#2f855a","Dates"],["#00897b","Address"]].map(([c,l])=>(
                      <span key={l} style={{fontSize:10,padding:"2px 8px",borderRadius:20,
                        background:`${c}20`,color:c,border:`1px solid ${c}40`,fontWeight:600}}>● {l}</span>
                    ))}
                  </div>
                </Card>

                {/* right: list + confirm */}
                <Card style={{flex:"1 1 320px",padding:"1.5rem",borderRadius:24,
                              boxShadow:"0 20px 60px rgba(0,0,0,0.08)",
                              display:"flex",flexDirection:"column",gap:"1rem"}}>
                  <div style={{background:"linear-gradient(135deg,#667eea,#764ba2)",borderRadius:14,padding:"1rem 1.25rem",color:"#fff"}}>
                    <div style={{fontSize:"2rem",fontWeight:700}}>{previewData.total_detected}</div>
                    <div style={{fontSize:"0.85rem",opacity:0.9}}>PII items detected</div>
                    <div style={{fontSize:"0.8rem",opacity:0.7,marginTop:4}}>{selectedIds.size} selected for blurring</div>
                  </div>
                  <div style={{display:"flex",gap:8}}>
                    <Button variant="outline" onClick={selectAll} style={{flex:1,fontSize:12,padding:"6px"}}>
                      <ToggleRight size={14} style={{marginRight:4}}/> Select All
                    </Button>
                    <Button variant="outline" onClick={selectNone} style={{flex:1,fontSize:12,padding:"6px"}}>
                      <ToggleLeft size={14} style={{marginRight:4}}/> Select None
                    </Button>
                  </div>
                  <div style={{background:"#eef2ff",borderRadius:10,padding:"10px 14px",
                               borderLeft:"4px solid #667eea",display:"flex",gap:8,alignItems:"flex-start"}}>
                    <AlertCircle size={16} color="#667eea" style={{marginTop:2,flexShrink:0}}/>
                    <p style={{fontSize:12,color:"#4a5568",lineHeight:1.5,margin:0}}>
                      <strong>You are in control.</strong> Tick items to blur. Unticked items stay visible.
                    </p>
                  </div>
                  <div style={{overflowY:"auto",maxHeight:340,paddingRight:4}}>
                    {previewData.detected_items.length===0
                      ?<p style={{color:"#a0aec0",textAlign:"center",padding:"2rem 0"}}>No PII detected.</p>
                      :previewData.detected_items.map(item=>(
                        <PIIItem key={item.pii_id} item={item}
                          checked={selectedIds.has(item.pii_id)} onToggle={toggleItem}/>
                      ))
                    }
                  </div>
                  <Button onClick={applyRedaction} disabled={applying} className="process-btn" style={{marginTop:"auto"}}>
                    {applying?<><div className="spinner"/> Applying blur…</>
                              :<><Shield className="btn-icon"/> Blur {selectedIds.size} item{selectedIds.size!==1?"s":""}</>}
                  </Button>
                  <Button variant="outline" onClick={()=>setStep(0)} style={{width:"100%",borderRadius:12}}>
                    ← Back to Upload
                  </Button>
                </Card>
              </div>
            )}

            {/* STEP 2 — Result + Draw-to-Blur */}
            {step===2 && result && (
              <>
                <Card className="result-card" style={{marginBottom:"1.5rem"}}>
                  <div className="result-header">
                    <CheckCircle className="success-icon"/>
                    <h2 className="result-title">Redaction Complete!</h2>
                  </div>
                  <div className="stats-grid">
                    <div className="stat-item">
                      <div className="stat-value">{result.total_pii_found}</div>
                      <div className="stat-label">PII Items Blurred</div>
                    </div>
                    {Object.entries(result.detected_pii).map(([type,count])=>
                      count>0?(
                        <div key={type} className="stat-item-small">
                          <div className="stat-badge" style={{background:badgeColor(type)}}>{count}</div>
                          <div className="stat-label-small">{type.replace(/_/g," ").toUpperCase()}</div>
                        </div>
                      ):null
                    )}
                  </div>
                  <div className="result-info">
                    <AlertCircle className="info-icon"/>
                    <p className="info-text">
                      Only items <strong>you selected</strong> have been blurred. Download, or
                      draw custom regions to blur additional areas.
                    </p>
                  </div>
                  <Button onClick={downloadBlurred} className="download-btn">
                    <Download className="btn-icon"/> Download Blurred Document
                  </Button>

                  {/* Draw-to-Blur toggle button */}
                  <Button variant="outline" onClick={()=>setShowDrawPanel(p=>!p)}
                    style={{marginTop:"0.75rem",width:"100%",borderRadius:12,
                            borderColor:"#d6bcfa",color:"#6b46c1",
                            background:showDrawPanel?"#faf5ff":"transparent"}}>
                    <Pencil size={15} style={{marginRight:6}}/>
                    {showDrawPanel?"Hide":"Show"} Draw-to-Blur Panel
                    <span style={{marginLeft:8,fontSize:11,background:"#e9d8fd",color:"#6b46c1",
                                  padding:"1px 7px",borderRadius:20,fontWeight:700}}>NEW</span>
                  </Button>

                  <Button variant="outline" onClick={()=>navigateTo("dashboard")}
                    style={{marginTop:"0.75rem",width:"100%",borderRadius:12}}>
                    <LayoutDashboard size={16} style={{marginRight:6}}/> View in My Documents
                  </Button>
                  <Button variant="outline" onClick={reset} className="process-another-btn" style={{marginTop:"0.5rem"}}>
                    <RefreshCw size={16} style={{marginRight:6}}/> Process Another Document
                  </Button>
                </Card>

                {/* Draw-to-Blur panel */}
                {showDrawPanel && resultImgUrl && (
                  <Card style={{padding:"1.5rem",borderRadius:24,
                                boxShadow:"0 20px 60px rgba(0,0,0,0.08)",border:"2px solid #d6bcfa"}}>
                    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:"1rem"}}>
                      <div style={{width:36,height:36,borderRadius:10,
                                   background:"linear-gradient(135deg,#805ad5,#6b46c1)",
                                   display:"flex",alignItems:"center",justifyContent:"center"}}>
                        <MousePointer size={18} color="#fff"/>
                      </div>
                      <div>
                        <h3 style={{fontFamily:"Space Grotesk,sans-serif",fontSize:"1.05rem",fontWeight:700,color:"#1a202c",margin:0}}>
                          Draw Custom Blur Regions
                        </h3>
                        <p style={{fontSize:12,color:"#718096",margin:0}}>
                          Manually mark any area the AI missed — you know best.
                        </p>
                      </div>
                    </div>

                    <div style={{display:"flex",gap:8,marginBottom:"1rem",flexWrap:"wrap"}}>
                      {[["1","Select Draw mode","#667eea"],["2","Click & drag on document","#764ba2"],["3","Click Apply to blur","#6b46c1"]].map(([n,txt,c])=>(
                        <div key={n} style={{display:"flex",alignItems:"center",gap:6,fontSize:12,color:"#4a5568",
                                            background:"#f7fafc",padding:"6px 12px",borderRadius:8,border:"1px solid #e2e8f0"}}>
                          <span style={{width:20,height:20,borderRadius:"50%",background:c,color:"#fff",
                                        display:"flex",alignItems:"center",justifyContent:"center",
                                        fontSize:11,fontWeight:700,flexShrink:0}}>{n}</span>
                          {txt}
                        </div>
                      ))}
                    </div>

                    <DrawCanvas imgSrc={resultImgUrl} drawnBoxes={drawnBoxes} setDrawnBoxes={setDrawnBoxes}/>

                    {drawnBoxes.length>0 && (
                      <Button onClick={applyCustomBlur} disabled={customApplying}
                        style={{marginTop:"1rem",width:"100%",borderRadius:14,
                                background:"linear-gradient(135deg,#805ad5,#6b46c1)",
                                color:"#fff",fontWeight:700,fontSize:"1rem",padding:"0.875rem",border:"none"}}>
                        {customApplying
                          ?<><div className="spinner"/> Applying custom blur…</>
                          :<><PlusCircle size={17} style={{marginRight:7}}/>
                              Apply Custom Blur ({drawnBoxes.length} region{drawnBoxes.length!==1?"s":""})
                            </>}
                      </Button>
                    )}
                  </Card>
                )}
              </>
            )}
          </>
        )}
      </div>

      <footer className="footer">
        <p>INVISIDATA — Ensuring GDPR &amp; HIPAA Compliance</p>
      </footer>
    </div>
  );
}

/* ─── styles (ORIGINAL) ─────────────────────────────────────────────────── */
const st = {
  loadScreen: { minHeight:"100vh", display:"flex", flexDirection:"column",
    alignItems:"center", justifyContent:"center", background:"#09090b", gap:"1.25rem" },
  loadLogo: { width:52, height:52, borderRadius:14,
    background:"rgba(139,92,246,0.15)", border:"1px solid rgba(139,92,246,0.3)",
    display:"flex", alignItems:"center", justifyContent:"center" },
  loadSpinner: { width:32, height:32, border:"3px solid rgba(139,92,246,0.2)",
    borderTopColor:"#a78bfa", borderRadius:"50%", animation:"spin 0.8s linear infinite" },
  loadText: { color:"#52525b", fontSize:"0.85rem", margin:0 },

  /* profile button + theme toggle live here */
  userBar: { position:"absolute", top:"1rem", right:"1.5rem", zIndex:50,
    display:"flex", alignItems:"center", gap:"0.6rem" },

  tabBar: { display:"flex", justifyContent:"center", gap:"0.5rem",
    padding:"1.5rem 1rem",
    background:"linear-gradient(180deg, #e8eef5 0%, #f5f7fa 100%)" },
  tabBtn: { display:"flex", alignItems:"center", gap:6,
    padding:"0.55rem 1.4rem", borderRadius:10,
    background:"white", border:"1px solid #e2e8f0",
    color:"#718096", cursor:"pointer", fontSize:"0.875rem", fontWeight:500,
    transition:"all 0.2s ease", fontFamily:"inherit",
    boxShadow:"0 1px 3px rgba(0,0,0,0.06)" },
  tabBtnActive: { background:"linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
    border:"1px solid transparent", color:"white",
    boxShadow:"0 4px 14px rgba(102,126,234,0.35)" },
};

export default App;