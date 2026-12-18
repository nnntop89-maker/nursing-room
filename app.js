/* Nursing Room — 암호화된 리포트 보관함. 데이터는 data.enc.json(AES-GCM)이고 비밀번호로 브라우저에서만 푼다.
   읽음·별표·메모는 이 브라우저의 localStorage 에만 저장된다(서버로 보내지 않는다). */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+[^\s<.,)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
const safeUrl = (u) => (/^https?:\/\//.test(u || "") ? u : "");

// 핵심 관심 주제(리포트 검색 주제 기준)와 PubMed 검색식. 공백 영역 추천에 쓴다.
const FOCUS = {
  "IPV·가정폭력": '("intimate partner violence"[tiab] OR "domestic violence"[tiab])',
  "교제폭력": '("dating violence"[tiab] OR "teen dating"[tiab])',
  "성폭력": '("sexual violence"[tiab] OR "sexual assault"[tiab])',
  "기술매개·IBSA": '("technology-facilitated"[tiab] OR "image-based sexual abuse"[tiab] OR "cyber dating abuse"[tiab])',
  "TIC": '"trauma-informed"[tiab]',
  "정신건강 간호": '("psychiatric nursing"[tiab] OR "mental health nursing"[tiab] OR "mental health nurses"[tiab])',
};
const FOCUS_SUFFIX = ' AND (women[tiab] OR female[tiab] OR survivor*[tiab])';
const pubmedLink = (q) => `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(q)}&sort=date`;

/* ---------------- 상태 ---------------- */
const STORE = "nr.state.v1";
const st = Object.assign({ star: {}, read: {}, notes: {} }, JSON.parse(localStorage.getItem(STORE) || "{}"));
const save = () => localStorage.setItem(STORE, JSON.stringify(st));
let DATA = null, PAPERS = [], BYKEY = {};
const ui = { tab: "reports", report: null, rKind: "all", rQuery: "", lib: { q: "", topic: "", design: "", only: "", brief: true }, inclBrief: false };

/* ---------------- 복호화 ---------------- */
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function decrypt(enc, pw) {
  const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(enc.salt), iterations: enc.iter, hash: "SHA-256" }, km, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(enc.iv) }, key, b64(enc.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
async function unlock(pw, remember) {
  const msg = $("#lockMsg"), btn = $("#unlockBtn");
  msg.textContent = ""; btn.disabled = true; btn.textContent = "여는 중…";
  try {
    const enc = await (await fetch("data.enc.json", { cache: "no-store" })).json();
    DATA = await decrypt(enc, pw);
    if (remember) localStorage.setItem("nr.pw", pw);
    sessionStorage.setItem("nr.pw", pw);
    start();
  } catch (e) {
    localStorage.removeItem("nr.pw");
    msg.textContent = e && e.name === "OperationError" ? "비밀번호가 맞지 않습니다." : "데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
  } finally { btn.disabled = false; btn.textContent = "열기"; }
}
$("#lockForm").addEventListener("submit", (e) => { e.preventDefault(); unlock($("#pw").value, $("#remember").checked); });
$("#lockBtn").addEventListener("click", () => { localStorage.removeItem("nr.pw"); sessionStorage.removeItem("nr.pw"); location.reload(); });
const saved = sessionStorage.getItem("nr.pw") || localStorage.getItem("nr.pw");
if (saved) unlock(saved, !!localStorage.getItem("nr.pw"));

/* ---------------- 데이터 정리 ---------------- */
const keyOf = (p) => (p.doi ? "doi:" + p.doi.toLowerCase() : p.url ? "url:" + p.url.replace(/\/$/, "") : "t:" + p.title.toLowerCase());
const reportName = (r) => `${r.kind === "monthly" ? "월간" : "주간"} · ${r.label || r.date}`;
function buildIndex() {
  PAPERS = []; BYKEY = {};
  const add = (p, r, tier) => {
    const k = keyOf(p);
    if (BYKEY[k]) {
      BYKEY[k].seen.push({ id: r.id, tier });
      if (tier === "main" && BYKEY[k].tier !== "main") Object.assign(BYKEY[k], p, { tier: "main", report: r.id });
      return;
    }
    const o = Object.assign({ summary: [], authors: "", doi: "" }, p, { key: k, tier, report: r.id, seen: [{ id: r.id, tier }] });
    BYKEY[k] = o; PAPERS.push(o);
  };
  for (const r of DATA.reports) {
    r.papers.forEach((p) => add(p, r, "main"));
    r.briefs.forEach((p) => add(p, r, p.kind === "related" ? "related" : "notable"));
  }
}
const reportById = (id) => DATA.reports.find((r) => r.id === id);
const STOP = new Set("with from among their after between study women review that this into among about across during".split(" "));
const words = (t) => new Set((t.toLowerCase().match(/[a-z]{5,}/g) || []).filter((w) => !STOP.has(w)));
function related(p, n = 3) {
  const w = words(p.title);
  return PAPERS.filter((q) => q.key !== p.key).map((q) => {
    const shared = q.topics.filter((t) => p.topics.includes(t));
    const sw = [...words(q.title)].filter((x) => w.has(x)).length;
    return { q, shared, score: shared.length * 2 + sw + (q.design === p.design && p.design !== "기타·미상" ? 1 : 0) + (q.tier === "main" ? 0.5 : 0) };
  }).filter((x) => x.score >= 2.5).sort((a, b) => b.score - a.score).slice(0, n);
}

/* ---------------- 공통 렌더 ---------------- */
const tierName = { main: "요약 논문", notable: "주목 논문(제목만)", related: "함께 읽을 논문" };
function paperCard(p, opts = {}) {
  const url = safeUrl(p.url);
  const rel = opts.related ? related(p) : [];
  const r = reportById(p.report);
  return `<article class="paper ${st.read[p.key] ? "read" : ""}" data-key="${esc(p.key)}">
    <div class="ptitle">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a>` : esc(p.title)}</div>
    <div class="meta">${[p.authors, p.journal, p.date, p.design !== "기타·미상" ? p.design : "", p.korea ? "한국 관련" : "", p.tier !== "main" ? tierName[p.tier] : p.verified].filter(Boolean).map(esc).join(" · ")}
      ${p.doi ? ` · DOI <a href="https://doi.org/${esc(p.doi)}" target="_blank" rel="noopener noreferrer">${esc(p.doi)}</a>` : ""}</div>
    <div>${p.topics.map((t) => `<button class="tag" data-go-topic="${esc(t)}">${esc(t)}</button>`).join("")}</div>
    ${p.summary && p.summary.length ? `<ol>${p.summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}
    ${opts.showReport && r ? `<div class="muted small">출처: <a data-go-report="${esc(r.id)}" href="#">${esc(reportName(r))}</a></div>` : ""}
    <div class="acts">
      <button class="star ${st.star[p.key] ? "on" : ""}" data-star="${esc(p.key)}">${st.star[p.key] ? "★ 관심" : "☆ 관심 표시"}</button>
      <button data-read="${esc(p.key)}">${st.read[p.key] ? "✓ 읽음" : "읽음 표시"}</button>
    </div>
    ${rel.length ? `<div class="related"><strong>함께 보면 좋은 논문</strong>${rel.map((x) => `<div>· <a data-go-paper="${esc(x.q.key)}" href="#">${esc(x.q.title)}</a> <span class="muted">(${esc(x.shared.join(", ") || "제목 유사")})</span></div>`).join("")}</div>` : ""}
  </article>`;
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-star],[data-read],[data-go-report],[data-go-topic],[data-go-paper],[data-tab]");
  if (!t) return;
  if (t.dataset.star) { st.star[t.dataset.star] = !st.star[t.dataset.star]; if (!st.star[t.dataset.star]) delete st.star[t.dataset.star]; save(); render(); }
  else if (t.dataset.read) { st.read[t.dataset.read] = !st.read[t.dataset.read]; if (!st.read[t.dataset.read]) delete st.read[t.dataset.read]; save(); render(); }
  else if (t.dataset.goReport) { e.preventDefault(); ui.report = t.dataset.goReport; go("reports"); }
  else if (t.dataset.goTopic) { ui.lib.topic = t.dataset.goTopic; ui.lib.q = ""; go("library"); }
  else if (t.dataset.goPaper) { e.preventDefault(); const p = BYKEY[t.dataset.goPaper]; ui.lib = { q: p.title, topic: "", design: "", only: "", brief: true }; go("library"); }
  else if (t.dataset.tab) go(t.dataset.tab);
});
function go(tab) {
  ui.tab = tab;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
  document.querySelectorAll(".tab").forEach((s) => (s.hidden = s.id !== "tab-" + tab));
  if (location.hash.slice(1) !== tab) history.replaceState(null, "", "#" + tab);
  render(); window.scrollTo(0, 0);
}
const TABS = ["reports", "library", "analysis", "recommend", "ideas"];
function render() {
  ({ reports: rReports, library: rLibrary, analysis: rAnalysis, recommend: rRecommend, ideas: rIdeas })[ui.tab]();
}
function start() {
  buildIndex();
  $("#lock").hidden = true; $("#app").hidden = false;
  $("#updated").textContent = `최근 갱신 ${DATA.generated.replace("T", " ").slice(0, 16)} · 리포트 ${DATA.reports.length}건`;
  ui.report = ui.report || (DATA.reports[0] && DATA.reports[0].id);
  go(TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "reports");
}

/* ---------------- 리포트 ---------------- */
function rReports() {
  const q = ui.rQuery.trim().toLowerCase();
  const list = DATA.reports.filter((r) => (ui.rKind === "all" || r.kind === ui.rKind) && (!q || (r.subject + r.body).toLowerCase().includes(q)));
  const r = reportById(ui.report) || list[0];
  const el = $("#tab-reports");
  el.innerHTML = `<div class="split">
    <aside>
      <div class="toolbar">
        <input type="search" id="rq" placeholder="리포트 검색" value="${esc(ui.rQuery)}">
        <div class="seg">${[["all", "전체"], ["weekly", "주간"], ["monthly", "월간"]].map(([k, n]) => `<button data-rk="${k}" class="${ui.rKind === k ? "on" : ""}">${n}</button>`).join("")}</div>
      </div>
      <div class="rlist">${list.map((x) => `<button class="ritem ${r && x.id === r.id ? "on" : ""}" data-go-report="${esc(x.id)}">
        <span class="badge ${x.kind}">${x.kind === "monthly" ? "월간" : "주간"}</span><span class="muted small">${esc(x.date)}</span>
        <div class="t">${esc(x.label || x.subject)}</div>
        <div class="muted small">${esc(x.papers.map((p) => p.topics[0]).filter(Boolean).slice(0, 3).join(" · "))}</div></button>`).join("") || `<div class="empty">맞는 리포트가 없습니다.</div>`}</div>
    </aside>
    <div>${r ? reportView(r) : `<div class="panel empty">아직 보관된 리포트가 없습니다.</div>`}</div>
  </div>`;
  const rq = $("#rq");
  rq.addEventListener("input", () => { ui.rQuery = rq.value; const pos = rq.selectionStart; rReports(); const n = $("#rq"); n.focus(); n.setSelectionRange(pos, pos); });
  el.querySelectorAll("[data-rk]").forEach((b) => b.addEventListener("click", () => { ui.rKind = b.dataset.rk; rReports(); }));
}
function reportView(r) {
  const topics = {};
  r.papers.forEach((p) => p.topics.forEach((t) => (topics[t] = (topics[t] || 0) + 1)));
  const sec = (title, html) => (html ? `<h3>${title}</h3>${html}` : "");
  return `<div class="panel">
    <span class="badge ${r.kind}">${r.kind === "monthly" ? "월간 리포트" : "주간 리포트"}</span>
    <span class="muted small">${esc(r.sent_at ? "발송 " + r.sent_at.replace("T", " ").slice(0, 16) : r.date)}</span>
    <h2>${esc(r.label || r.subject)}</h2>
    <div class="muted small">${esc(r.subject)}</div>
    <div style="margin-top:8px">${Object.entries(topics).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<button class="tag" data-go-topic="${esc(t)}">${esc(t)} ${n}</button>`).join("")}</div>
    ${sec(r.kind === "monthly" ? "이번 달의 새로운 관점" : "이번 주의 새로운 관점", r.perspectives.map((x) => `<div class="quote">${esc(x)}</div>`).join(""))}
    ${sec("주요 논문", r.papers.map((p) => paperCard(BYKEY[keyOf(p)] || p, { related: true })).join(""))}
    ${sec("융합 연구 추천", r.fusion.map((x) => `<div class="quote">${esc(x)}</div>`).join(""))}
    ${sec("학회·행사 소식", r.events.map((ev) => `<div class="reco"><strong>${esc(ev.text)}</strong><div class="small">${esc(ev.detail)}</div>${safeUrl(ev.url) ? `<a class="small" href="${esc(ev.url)}" target="_blank" rel="noopener noreferrer">공식 페이지</a>` : ""}</div>`).join(""))}
    ${sec("그 외 · 함께 읽을 논문", r.briefs.length ? `<ul>${r.briefs.map((b) => `<li>${safeUrl(b.url) ? `<a href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">${esc(b.title)}</a>` : esc(b.title)} <span class="muted small">${esc([b.journal, b.date].filter(Boolean).join(" · "))}</span></li>`).join("")}</ul>` : "")}
    <details class="raw"><summary>메일 원문 보기</summary><pre class="body">${linkify(r.body)}</pre></details>
  </div>`;
}

/* ---------------- 논문 라이브러리 ---------------- */
function libFiltered() {
  const f = ui.lib, q = f.q.trim().toLowerCase();
  return PAPERS.filter((p) => (f.brief || p.tier === "main")
    && (!f.topic || p.topics.includes(f.topic)) && (!f.design || p.design === f.design)
    && (f.only !== "star" || st.star[p.key]) && (f.only !== "unread" || !st.read[p.key]) && (f.only !== "korea" || p.korea)
    && (!q || [p.title, p.journal, p.authors, ...(p.summary || [])].join(" ").toLowerCase().includes(q)))
    .sort((a, b) => (b.tier === "main") - (a.tier === "main") || String(b.date).localeCompare(String(a.date)));
}
function rLibrary() {
  const f = ui.lib, list = libFiltered();
  const topics = [...new Set(PAPERS.flatMap((p) => p.topics))].sort();
  const designs = [...new Set(PAPERS.map((p) => p.design))].sort();
  const el = $("#tab-library");
  el.innerHTML = `<div class="panel">
    <h2>논문 라이브러리</h2>
    <p class="muted small" style="margin-top:0">리포트에 실린 논문을 한곳에 모았습니다. 같은 논문은 한 번만 보입니다. 관심·읽음 표시는 이 기기에만 저장됩니다.</p>
    <div class="toolbar">
      <input type="search" id="lq" placeholder="제목·저널·요약 검색" value="${esc(f.q)}">
      <select id="lt"><option value="">모든 주제</option>${topics.map((t) => `<option ${f.topic === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
      <select id="ld"><option value="">모든 연구 설계</option>${designs.map((t) => `<option ${f.design === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
      <select id="lo">${[["", "전체"], ["star", "관심 표시만"], ["unread", "안 읽은 것만"], ["korea", "한국 관련만"]].map(([k, n]) => `<option value="${k}" ${f.only === k ? "selected" : ""}>${n}</option>`).join("")}</select>
      <label class="check"><input type="checkbox" id="lb" ${f.brief ? "checked" : ""}> 제목만 소개된 논문 포함</label>
    </div>
    <div class="toolbar"><span class="muted small">${list.length}편</span>
      <button class="small" id="xris">Zotero·Mendeley용 RIS 내보내기</button>
      <button class="small" id="xbib">BibTeX 내보내기</button>
      ${f.topic || f.design || f.only || f.q ? `<button class="small ghost" id="lclear">필터 초기화</button>` : ""}
    </div>
    ${list.map((p) => paperCard(p, { showReport: true, related: p.tier === "main" })).join("") || `<div class="empty">조건에 맞는 논문이 없습니다.</div>`}
  </div>`;
  const bind = (id, k, ev = "change", v = (x) => x.value) => $(id).addEventListener(ev, (e) => { f[k] = v(e.target); rLibrary(); if (id === "#lq") { const n = $("#lq"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); } });
  bind("#lq", "q", "input"); bind("#lt", "topic"); bind("#ld", "design"); bind("#lo", "only"); bind("#lb", "brief", "change", (x) => x.checked);
  $("#xris").addEventListener("click", () => download("nursing-room.ris", toRIS(list), "application/x-research-info-systems"));
  $("#xbib").addEventListener("click", () => download("nursing-room.bib", toBib(list), "application/x-bibtex"));
  const c = $("#lclear"); if (c) c.addEventListener("click", () => { ui.lib = { q: "", topic: "", design: "", only: "", brief: true }; rLibrary(); });
}
const year = (d) => (String(d || "").match(/\d{4}/) || [""])[0];
function toRIS(list) {
  return list.map((p) => ["TY  - JOUR", `TI  - ${p.title}`, p.journal && `JO  - ${p.journal}`, p.authors && `AU  - ${p.authors}`, year(p.date) && `PY  - ${year(p.date)}`,
    p.date && `DA  - ${p.date.replace(/-/g, "/")}`, p.doi && `DO  - ${p.doi}`, p.url && `UR  - ${p.url}`, `KW  - ${p.topics.join("; ")}`, "ER  - "].filter(Boolean).join("\r\n")).join("\r\n\r\n");
}
function toBib(list) {
  const b = (s) => String(s).replace(/[{}]/g, "");
  return list.map((p, i) => `@article{nr${year(p.date) || "n.d."}_${i + 1},\n  title = {${b(p.title)}},` + (p.journal ? `\n  journal = {${b(p.journal)}},` : "") + (p.authors ? `\n  author = {${b(p.authors)}},` : "")
    + (year(p.date) ? `\n  year = {${year(p.date)}},` : "") + (p.doi ? `\n  doi = {${b(p.doi)}},` : "") + (p.url ? `\n  url = {${b(p.url)}},` : "") + `\n  keywords = {${b(p.topics.join(", "))}}\n}`).join("\n\n");
}
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------------- 분석 ---------------- */
const tip = $("#tip");
document.addEventListener("mousemove", (e) => {
  const t = e.target.closest("[data-tip]");
  if (!t) { tip.hidden = true; return; }
  tip.textContent = t.dataset.tip; tip.hidden = false;
  tip.style.left = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8) + "px";
  tip.style.top = e.clientY + 14 + "px";
});
function bars(counts, unit, order) {
  const max = Math.max(1, ...Object.values(counts));
  const keys = order || Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  return `<div class="bars">${keys.map((k) => { const v = counts[k] || 0; return `<div class="bar ${v ? "" : "zero"}" data-tip="${esc(k)}: ${v}${unit}">
    <span class="lab">${esc(k)}</span><span class="track">${v ? `<span class="fill" style="width:${(v / max) * 100}%"></span>` : ""}</span><span class="v">${v}</span></div>`; }).join("")}</div>`;
}
const count = (arr, f) => arr.reduce((m, x) => { [].concat(f(x)).forEach((k) => k && (m[k] = (m[k] || 0) + 1)); return m; }, {});
function rAnalysis() {
  const pool = PAPERS.filter((p) => ui.inclBrief || p.tier === "main");
  const main = PAPERS.filter((p) => p.tier === "main");
  const core = DATA.topics_core;
  const topicCounts = count(pool, (p) => p.topics);
  const journals = count(pool, (p) => p.journal || "(저널 미상)");
  const per = (r) => r.period || r.date.slice(0, 7);
  const months = [...new Set(DATA.reports.map(per))].sort();
  const reportMonth = Object.fromEntries(DATA.reports.map((r) => [r.id, per(r)]));
  const grid = {}; let gmax = 1;
  pool.forEach((p) => p.seen.filter((s) => ui.inclBrief || s.tier === "main").slice(0, 1).forEach((s) => p.topics.forEach((t) => {
    const k = t + "|" + reportMonth[s.id]; grid[k] = (grid[k] || 0) + 1; gmax = Math.max(gmax, grid[k]); })));
  const shade = (v) => (v ? `var(--seq-${Math.min(5, Math.ceil((v / gmax) * 5))})` : "var(--seq-0)");
  const pubmed = main.filter((p) => p.verified === "PubMed 확인").length;
  const el = $("#tab-analysis");
  el.innerHTML = `<div class="toolbar"><div class="seg">
      <button data-ib="0" class="${ui.inclBrief ? "" : "on"}">요약 논문만 (${main.length})</button>
      <button data-ib="1" class="${ui.inclBrief ? "on" : ""}">제목 소개 논문 포함 (${PAPERS.length})</button></div></div>
    <div class="kpis">
      <div class="kpi"><div class="v">${DATA.reports.length}</div><div class="l">보관된 리포트 (주간 ${DATA.reports.filter((r) => r.kind === "weekly").length} · 월간 ${DATA.reports.filter((r) => r.kind === "monthly").length})</div></div>
      <div class="kpi"><div class="v">${main.length}</div><div class="l">요약 논문 (PubMed 확인 ${pubmed})</div></div>
      <div class="kpi"><div class="v">${Object.keys(count(main, (p) => p.journal)).length}</div><div class="l">요약 논문의 저널 수</div></div>
      <div class="kpi"><div class="v">${main.filter((p) => p.korea).length}</div><div class="l">한국 관련 요약 논문</div></div>
      <div class="kpi"><div class="v">${Object.keys(st.star).length} / ${Object.keys(st.read).length}</div><div class="l">관심 표시 / 읽음 (이 기기)</div></div>
    </div>
    <div class="grid2">
      <div class="panel"><h2>주제별 논문 수</h2><p class="muted small" style="margin:0">한 논문이 여러 주제에 걸칠 수 있습니다. 주제는 제목·초록 요약의 키워드로 자동 분류했습니다.</p>${bars(topicCounts, "편", core)}</div>
      <div class="panel"><h2>연구 설계</h2>${bars(count(pool, (p) => p.design), "편")}
        <h3>자주 실린 저널</h3>${bars(Object.fromEntries(Object.entries(journals).sort((a, b) => b[1] - a[1]).slice(0, 8)), "편")}</div>
    </div>
    <div class="panel"><h2>월별 주제 흐름</h2><p class="muted small" style="margin:0">칸의 숫자는 그 달(월간 리포트는 결산 월)에 처음 실린 논문 수입니다. 진할수록 많습니다.</p>
      <div style="overflow-x:auto;margin-top:8px"><table class="heat"><thead><tr><th></th>${months.map((m) => `<th>${esc(m)}</th>`).join("")}</tr></thead>
      <tbody>${core.map((t) => `<tr><th>${esc(t)}</th>${months.map((m) => { const v = grid[t + "|" + m] || 0; return `<td style="background:${shade(v)};color:${v / gmax > 0.6 ? "#fff" : "var(--text)"}" data-tip="${esc(t)} · ${m}: ${v}편">${v || ""}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>
      <div class="legend-seq">적음 ${[1, 2, 3, 4, 5].map((i) => `<i style="background:var(--seq-${i})"></i>`).join("")} 많음</div>
    </div>
    <div class="panel"><h2>다룬 적이 적은 주제</h2>${gapList(true)}</div>`;
  el.querySelectorAll("[data-ib]").forEach((b) => b.addEventListener("click", () => { ui.inclBrief = b.dataset.ib === "1"; rAnalysis(); }));
}
function gapList(short) {
  const c = count(PAPERS.filter((p) => p.tier === "main"), (p) => p.topics);
  const gaps = Object.keys(FOCUS).map((t) => [t, c[t] || 0]).sort((a, b) => a[1] - b[1]);
  const low = gaps.filter(([, n]) => n <= 1);
  if (!low.length) return `<p class="muted">핵심 주제가 모두 2편 이상 다뤄졌습니다.</p>`;
  return low.map(([t, n]) => `<div class="reco"><strong>${esc(t)}</strong> <span class="muted small">요약 논문 ${n}편</span>
    <div class="why">리포트의 핵심 검색 주제지만 아직 ${n ? "한 편만" : "한 편도"} 다뤄지지 않았습니다.${short ? "" : " 최신 논문을 PubMed에서 바로 볼 수 있습니다."}</div>
    <a class="small" href="${pubmedLink(FOCUS[t] + FOCUS_SUFFIX)}" target="_blank" rel="noopener noreferrer">PubMed 최신 논문 보기 →</a></div>`).join("");
}

/* ---------------- 추천 ---------------- */
function rRecommend() {
  const starred = PAPERS.filter((p) => st.star[p.key]);
  const w = {};
  starred.forEach((p) => p.topics.forEach((t) => (w[t] = (w[t] || 0) + 2)));
  PAPERS.filter((p) => st.read[p.key] && !st.star[p.key]).forEach((p) => p.topics.forEach((t) => (w[t] = (w[t] || 0) + 0.5)));
  const hasProfile = Object.keys(w).length > 0;
  const cands = PAPERS.filter((p) => !st.read[p.key] && !st.star[p.key]).map((p) => {
    const hit = p.topics.filter((t) => w[t]).sort((a, b) => w[b] - w[a]);
    const score = hit.reduce((s, t) => s + w[t], 0) + (p.tier === "main" ? 1 : 0) + (p.korea ? 0.5 : 0);
    return { p, hit, score };
  }).filter((x) => !hasProfile || x.hit.length).sort((a, b) => b.score - a.score || String(b.p.date).localeCompare(String(a.p.date))).slice(0, 6);
  const topW = Object.entries(w).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t]) => t);
  const latestFusion = DATA.reports.find((r) => r.fusion.length);
  const el = $("#tab-recommend");
  el.innerHTML = `${latestFusion ? `<div class="panel"><h2>최근 융합 연구 제안</h2><div class="quote">${esc(latestFusion.fusion[0])}</div>
      <div class="muted small">${esc(reportName(latestFusion))} · 이전 제안은 ‘아이디어 노트’에 모여 있습니다.</div></div>` : ""}
    ${eventsPanel()}
    <div class="panel"><h2>더 찾아볼 주제</h2><p class="muted small" style="margin-top:0">리포트의 핵심 주제 가운데 아직 적게 다뤄진 영역입니다.</p>${gapList(false)}</div>
    <div class="panel"><h2>맞춤 추천: 다음에 읽을 논문</h2>
      <p class="muted small" style="margin-top:0">${hasProfile ? `관심 표시한 논문의 주제(${esc(topW.join(", "))})를 기준으로, 아직 읽지 않은 논문을 골랐습니다.` : "아직 관심 표시한 논문이 없어 최근에 요약된 논문부터 보여 드립니다. 논문 카드의 ‘☆ 관심 표시’를 누르면 그 주제에 맞춰 추천이 바뀝니다."}</p>
      ${cands.map((x) => `${x.hit.length ? `<div class="why">관심 주제 일치: ${esc(x.hit.join(", "))}</div>` : ""}${paperCard(x.p, { showReport: true })}`).join("") || `<div class="empty">추천할 새 논문이 없습니다. 모두 읽으셨어요.</div>`}
    </div>`;
  bindEvents();
}

/* ---------------- 아이디어 노트 ---------------- */
function rIdeas() {
  const items = DATA.reports.flatMap((r) => [
    ...r.perspectives.map((t, i) => ({ id: `${r.id}:p${i}`, kind: "새로운 관점", t, r })),
    ...r.fusion.map((t, i) => ({ id: `${r.id}:f${i}`, kind: "융합 연구 추천", t, r })),
  ]);
  const el = $("#tab-ideas");
  el.innerHTML = `<div class="panel"><h2>아이디어 노트</h2>
    <p class="muted small" style="margin-top:0">리포트의 ‘새로운 관점’과 ‘융합 연구 추천’을 모았습니다. 아래 칸에 메모를 남기면 이 기기에 저장됩니다.</p>
    <div class="toolbar"><button class="small" id="xnotes">메모 포함 내보내기(.txt)</button></div>
    ${items.map((x) => `<div class="idea"><div class="src"><span class="badge">${esc(x.kind)}</span> <a data-go-report="${esc(x.r.id)}" href="#">${esc(reportName(x.r))}</a></div>
      <div>${esc(x.t)}</div><textarea data-note="${esc(x.id)}" placeholder="내 메모: 연구 계획, 학생 과제, 수업 아이디어 등">${esc(st.notes[x.id] || "")}</textarea></div>`).join("") || `<div class="empty">아직 모인 아이디어가 없습니다.</div>`}
  </div>`;
  el.querySelectorAll("textarea[data-note]").forEach((ta) => ta.addEventListener("input", () => {
    if (ta.value.trim()) st.notes[ta.dataset.note] = ta.value; else delete st.notes[ta.dataset.note];
    save();
  }));
  $("#xnotes").addEventListener("click", () => download("아이디어노트.txt",
    items.map((x) => `[${x.kind}] ${reportName(x.r)}\n${x.t}\n${st.notes[x.id] ? "내 메모: " + st.notes[x.id] + "\n" : ""}`).join("\n"), "text/plain"));
}

/* ---------------- 학회·행사 ---------------- */
// 상태는 오늘 날짜로 계산한다. 끝난 행사는 숨긴다.
ui.ev = { st: "all", kind: "all", sort: "status" };
const todayStr = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const dday = (d) => Math.round((Date.parse(d) - Date.parse(todayStr())) / 86400000);
const ddLabel = (d) => { const n = dday(d); return n === 0 ? "D-day" : n > 0 ? `D-${n}` : `D+${-n}`; };
const EV_ST = {
  live: { label: "행사 중", rank: 0 }, cfp: { label: "발표 신청 중", rank: 1 },
  closed: { label: "신청 마감", rank: 2 }, pre: { label: "행사 전", rank: 3 }, tba: { label: "일정 미발표", rank: 4 },
};
function evStatus(e) {
  const t = todayStr();
  if (!e.start) return "tba";
  if ((e.end || e.start) < t) return "ended";
  if (e.start <= t) return "live";
  if (e.abstract_deadline && e.abstract_deadline >= t) return "cfp";
  if (e.abstract_deadline) return "closed";
  return "pre";
}
function evReg(e) {
  const t = todayStr();
  const ro = e.registration_open;
  if (ro && ro !== "open" && ro > t) return { label: `등록 시작 ${ro}`, cls: "" };
  const eb = e.early_bird && e.early_bird >= t ? e.early_bird : null;
  const rd = e.registration_deadline && e.registration_deadline >= t ? e.registration_deadline : null;
  if (eb) return { label: `조기 등록 ${ddLabel(eb)}`, cls: "on" };
  if (rd) return { label: `등록 마감 ${ddLabel(rd)}`, cls: "on" };
  if (ro) return { label: "등록 중", cls: "on" };
  return null;
}
function nextDue(e) {
  const t = todayStr();
  return [e.abstract_deadline, e.early_bird, e.registration_deadline].filter((d) => d && d >= t).sort()[0] || null;
}
function dateBlock(e) {
  if (!e.start) return `<div class="ev-date tba"><div class="m">일정</div><div class="d">미발표</div></div>`;
  const [y1, m1, d1] = e.start.split("-").map(Number), [, m2, d2] = (e.end || e.start).split("-").map(Number);
  const d = m1 === m2 ? (d1 === d2 ? `${d1}일` : `${d1}–${d2}일`) : `${m1}.${d1}–${m2}.${d2}`;
  const st = evStatus(e);
  return `<div class="ev-date"><div class="m">${y1}년 ${m1}월</div><div class="d">${d}</div><div class="dd">${st === "live" ? "진행 중" : ddLabel(e.start)}</div></div>`;
}
function timeline(e) {
  const t = todayStr();
  const steps = [
    ["발표 신청 마감", e.abstract_deadline, e.abstract_note],
    ["조기 등록 마감", e.early_bird], ["등록 마감", e.registration_deadline],
    ["행사", e.start ? (e.end && e.end !== e.start ? `${e.start} ~ ${e.end}` : e.start) : null],
  ].filter((x) => x[1]);
  if (!steps.length) return "";
  const nextIdx = steps.findIndex((x) => x[1].slice(-10) >= t);
  return `<ol class="ev-tl">${steps.map(([k, d, note], i) => {
    const past = (d.slice(-10)) < t;
    return `<li class="${past ? "past" : ""} ${i === nextIdx ? "next" : ""}" ${note ? `data-tip="${esc(note)}"` : ""}><span class="k">${k}</span><span class="v">${esc(d)}</span>${past ? `<span class="s">지남</span>` : i === nextIdx && k !== "행사" ? `<span class="s">${ddLabel(d.slice(0, 10))}</span>` : ""}</li>`;
  }).join("")}</ol>`;
}
function eventCard(e) {
  const st = evStatus(e), reg = evReg(e);
  const place = [e.venue, e.city, e.country].filter(Boolean).join(", ");
  const due = st === "cfp" ? ` · ${ddLabel(e.abstract_deadline)}` : "";
  const facts = [["장소", place || "확인하지 못함"], ["형식", e.format || "공지 없음"], e.theme && ["주제", e.theme], ["주관", e.org]].filter(Boolean);
  return `<article class="ev">
    ${dateBlock(e)}
    <div class="ev-body">
      <div class="ev-top"><span class="st st-${st}">${EV_ST[st].label}${due}</span>
        ${reg && st !== "live" ? `<span class="chip ${reg.cls}">${esc(reg.label)}</span>` : ""}
        <span class="chip">${e.kind === "nursing" ? "간호 학회" : "관련 학제"}</span>
        ${(e.topics || []).map((x) => `<span class="tag">${esc(x)}</span>`).join("")}</div>
      <div class="ev-name">${esc(e.short || e.name)}</div>
      <div class="ev-en">${esc(e.name)}</div>
      <dl class="ev-facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      ${timeline(e)}
      ${e.note ? `<div class="ev-note">${esc(e.note)}</div>` : ""}
      <div class="ev-foot">${safeUrl(e.url) ? `<a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">공식 페이지 →</a>` : ""}<span class="muted"> 공식 페이지 확인일 ${esc(e.checked || "")}</span></div>
    </div></article>`;
}
function eventsPanel() {
  const all = (DATA.events || []).map((e) => ({ e, st: evStatus(e) }));
  const live = all.filter((x) => x.st !== "ended");
  const ended = all.length - live.length;
  const f = ui.ev;
  const cnt = (k) => live.filter((x) => x.st === k && (f.kind === "all" || x.e.kind === f.kind)).length;
  let list = live.filter((x) => (f.st === "all" || x.st === f.st) && (f.kind === "all" || x.e.kind === f.kind));
  const byStart = (a, b) => String(a.e.start || "9999").localeCompare(String(b.e.start || "9999"));
  if (f.sort === "date") list.sort(byStart);
  else if (f.sort === "due") list.sort((a, b) => String(nextDue(a.e) || "9999").localeCompare(String(nextDue(b.e) || "9999")) || byStart(a, b));
  else list.sort((a, b) => EV_ST[a.st].rank - EV_ST[b.st].rank || (a.st === "cfp" ? a.e.abstract_deadline.localeCompare(b.e.abstract_deadline) : byStart(a, b)));
  const un = DATA.events_unconfirmed || [];
  return `<div class="panel" id="evPanel"><h2>학회·행사</h2>
    <p class="muted small" style="margin-top:0">리포트 주제(여성 대상 폭력·트라우마·정신건강 간호)와 관련된 학회입니다. 상태는 오늘(${todayStr()}) 기준으로 자동 계산되며, 끝난 행사는 목록에서 사라집니다.</p>
    <div class="toolbar">
      <div class="seg">${["all", "live", "cfp", "closed", "pre", "tba"].filter((k) => k === "all" || cnt(k)).map((k) => `<button data-evst="${k}" class="${f.st === k ? "on" : ""}">${k === "all" ? "전체" : EV_ST[k].label} ${k === "all" ? live.filter((x) => f.kind === "all" || x.e.kind === f.kind).length : cnt(k)}</button>`).join("")}</div>
      <div class="seg">${[["all", "모든 학회"], ["nursing", "간호 학회"], ["related", "관련 학제"]].map(([k, n]) => `<button data-evkind="${k}" class="${f.kind === k ? "on" : ""}">${n}</button>`).join("")}</div>
      <select id="evSort" aria-label="정렬">${[["status", "상태순"], ["due", "마감 임박순"], ["date", "개최일순"]].map(([k, n]) => `<option value="${k}" ${f.sort === k ? "selected" : ""}>${n}</option>`).join("")}</select>
    </div>
    ${list.map((x) => eventCard(x.e)).join("") || `<div class="empty">조건에 맞는 행사가 없습니다.</div>`}
    ${un.length ? `<details class="raw"><summary>일정을 아직 확인하지 못한 학회 ${un.length}곳</summary><ul>${un.map((u) => `<li>${safeUrl(u.url) ? `<a href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">${esc(u.name)}</a>` : esc(u.name)} <span class="muted small">${esc(u.reason)}</span></li>`).join("")}</ul></details>` : ""}
    <p class="muted small">${ended ? `종료된 행사 ${ended}건은 숨겼습니다. ` : ""}일정과 마감은 확인일 기준 공식 페이지 내용입니다. 신청·참석 전에 공식 페이지를 다시 확인해 주세요.</p>
  </div>`;
}
function bindEvents() {
  const el = $("#evPanel"); if (!el) return;
  el.querySelectorAll("[data-evst]").forEach((b) => b.addEventListener("click", () => { ui.ev.st = b.dataset.evst; rerenderEvents(); }));
  el.querySelectorAll("[data-evkind]").forEach((b) => b.addEventListener("click", () => { ui.ev.kind = b.dataset.evkind; ui.ev.st = "all"; rerenderEvents(); }));
  $("#evSort").addEventListener("change", (e) => { ui.ev.sort = e.target.value; rerenderEvents(); });
}
function rerenderEvents() { $("#evPanel").outerHTML = eventsPanel(); bindEvents(); }
