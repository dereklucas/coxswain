#!/usr/bin/env python3
"""Side-by-side HTML viewer for two Pi sessions that share a prefix (a fork).

    session-compare.py LEFT.jsonl RIGHT.jsonl [--summary prefix.md] [--left-until ID] [-o out.html]

The shared prefix (entries present in both files, by id) is shown only as the
summary; everything after it is rendered at full resolution on each side.
Rerun it to refresh while a session is still growing.
"""
import argparse, html, json, pathlib, sys


def load(path):
    entries = [json.loads(l) for l in open(path) if l.strip()]
    return entries[0], entries[1:]


def tail_after_shared(entries, shared):
    last = max((i for i, e in enumerate(entries) if e.get("id") in shared), default=-1)
    return entries[last + 1 :]


def until(entries, stop):
    ids = [e.get("id") for e in entries]
    if stop and stop not in ids:
        sys.exit(f"entry {stop} is not after the fork")
    return entries[: ids.index(stop)] if stop else entries


def stats(header, entries):
    models, cost, tokens, tools = {}, 0.0, 0, 0
    for e in entries:
        m = e.get("message") or {}
        if m.get("role") == "assistant":
            key = f"{m.get('provider')}/{m.get('model')}"
            models[key] = models.get(key, 0) + 1
            u = m.get("usage") or {}
            cost += (u.get("cost") or {}).get("total", 0) or 0
            tokens += sum(u.get(k, 0) or 0 for k in ("input", "output", "cacheRead", "cacheWrite"))
            tools += sum(1 for b in m.get("content") or [] if b.get("type") == "toolCall")
    ts = [e["timestamp"] for e in entries if e.get("timestamp")]
    return {"id": header.get("id"), "models": models, "cost": cost, "tokens": tokens, "toolCalls": tools, "entries": len(entries), "start": ts[0] if ts else None, "end": ts[-1] if ts else None}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("left")
    ap.add_argument("right")
    ap.add_argument("--summary", help="markdown summarizing the shared prefix")
    ap.add_argument("--left-title", default="This session")
    ap.add_argument("--right-title", default="Fork")
    ap.add_argument("--left-until", help="entry id where the left side stops (excluded)")
    ap.add_argument("--right-until", help="entry id where the right side stops (excluded)")
    ap.add_argument("-o", "--out", default="session-compare.html")
    a = ap.parse_args()

    lh, le = load(a.left)
    rh, re_ = load(a.right)
    shared = {e.get("id") for e in le} & {e.get("id") for e in re_}
    lt, rt = until(tail_after_shared(le, shared), a.left_until), until(tail_after_shared(re_, shared), a.right_until)
    data = {
        "summary": pathlib.Path(a.summary).read_text() if a.summary else "",
        "sharedCount": len(shared),
        "left": {"title": a.left_title, "stats": stats(lh, lt), "entries": lt},
        "right": {"title": a.right_title, "stats": stats(rh, rt), "entries": rt},
    }
    blob = json.dumps(data).replace("</", "<\\/")
    pathlib.Path(a.out).write_text(PAGE.replace(CDN_TAG, f"<script>{marked_js()}</script>").replace("__DATA__", blob))
    print(f"{a.out}: shared {len(shared)} entries; left +{len(lt)}, right +{len(rt)}", file=sys.stderr)


MARKED_URL = "https://cdn.jsdelivr.net/npm/marked@12/marked.min.js"
CDN_TAG = f'<script src="{MARKED_URL}"></script>'


def marked_js():
    """Inline marked: hosts like the devbox /share route allow inline scripts only. Cached next to this script."""
    cache = pathlib.Path(__file__).with_name("marked.min.js")
    if not cache.exists():
        import urllib.request
        cache.write_bytes(urllib.request.urlopen(MARKED_URL, timeout=20).read())
    return cache.read_text().replace("</script", "<\\/script")


PAGE = r"""<!doctype html>
<html><head><meta charset="utf-8"><title>Session comparison</title>
<script src="https://cdn.jsdelivr.net/npm/marked@12/marked.min.js"></script>
<style>
:root{--bg:#0f1115;--panel:#161922;--line:#262b38;--fg:#dde1ea;--mute:#8b93a7;--user:#1d2a44;--note:#2a2414;--noteb:#6b5a22;--tool:#141820;--err:#3a1717;--acc:#7aa2f7}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
header.top{position:sticky;top:0;z-index:3;background:var(--bg);padding:10px 16px;border-bottom:1px solid var(--line);display:flex;gap:16px;align-items:center}
#summary{max-width:1100px;margin:6px auto 4px;padding:0 16px}
header.top h1{font-size:15px;margin:0}header.top label{color:var(--mute);font-size:12px;display:flex;gap:4px;align-items:center}
main{display:grid;grid-template-columns:1fr 1fr;border-top:1px solid var(--line)}
.col{min-width:0;border-right:1px solid var(--line);padding:0 14px 40px}
.col h2{position:sticky;top:45px;background:var(--bg);margin:0 -14px;padding:10px 14px;font-size:14px;border-bottom:1px solid var(--line);z-index:2}
.col h2 small{display:block;color:var(--mute);font-weight:400;font-size:12px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin:10px 0}
.summary{border-color:#3b4a6b}.summary .lbl{color:var(--acc);font-size:12px;text-transform:uppercase;letter-spacing:.05em}
.user{background:var(--user)}.note{background:var(--note);border-color:var(--noteb)}
.who{font-size:12px;color:var(--mute);margin-bottom:4px;display:flex;justify-content:space-between;gap:8px}
.who b{color:var(--fg)}
details{margin:6px 0}summary{cursor:pointer;color:var(--mute);font-size:12px}
.steps{margin:2px 0 2px 6px;font-size:12px;color:var(--mute);opacity:.75}.steps:hover,.steps[open]{opacity:1}
.steps>summary{list-style:none}.steps>summary::before{content:"▸ ";}.steps[open]>summary::before{content:"▾ ";}
.step{border-left:2px solid var(--line);padding:2px 0 2px 8px;margin:4px 0}.step.err{border-color:#8a3333}
.step code{font:11px ui-monospace,Menlo,monospace;color:var(--fg)}.step pre{font-size:11px;max-height:300px;background:#0b0d12;padding:6px;border-radius:4px}
.step .thinking{font-size:12px}
pre{white-space:pre-wrap;word-break:break-word;margin:6px 0;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;max-height:520px;overflow:auto}
.md :first-child{margin-top:0}.md :last-child{margin-bottom:0}.md pre{background:#0b0d12;padding:8px;border-radius:6px}
.md code{font:12px ui-monospace,Menlo,monospace;background:#0b0d12;padding:1px 4px;border-radius:4px}.md table{border-collapse:collapse}.md td,.md th{border:1px solid var(--line);padding:3px 6px}
.chip{display:inline-block;font-size:11px;color:var(--mute);border:1px solid var(--line);border-radius:10px;padding:1px 8px;margin:4px 0}
.thinking{color:var(--mute);font-style:italic}
body.nothink .thinkwrap,body.notools .steps{display:none}
</style></head><body>
<header class="top"><h1>Session comparison</h1>
<label><input type="checkbox" id="think" checked> thinking</label>
<label><input type="checkbox" id="tools" checked> tool steps</label>
<label><input type="checkbox" id="open"> expand tool steps</label></header>
<div id="summary"></div>
<main><section class="col" id="left"></section><section class="col" id="right"></section></main>
<script type="application/json" id="data">__DATA__</script>
<script>
const D = JSON.parse(document.getElementById("data").textContent);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
if (window.marked) marked.use({ renderer: { html(t) { return esc(typeof t === "string" ? t : t.text); } } });
const md = s => window.marked ? `<div class="md">${marked.parse(String(s ?? ""))}</div>` : `<pre>${esc(s)}</pre>`;
const txt = c => typeof c === "string" ? c : (c || []).map(b => b.type === "text" ? b.text : b.type === "image" ? "[image]" : "").join("\n");
const time = t => t ? new Date(t).toLocaleTimeString() : "";
const money = n => `$${n.toFixed(4)}`;

const short = (s, n = 90) => { s = String(s ?? "").split("\n")[0]; return s.length > n ? s.slice(0, n) + "…" : s; };

/** Readable entries render as cards; tool calls, results, and thinking-only steps fold into one quiet "steps" line. */
function render(entries) {
  const results = {};
  for (const e of entries) if (e.message?.role === "toolResult") results[e.message.toolCallId] = e.message;
  const out = [];
  let group = [], names = [], kinds = [];
  const flush = () => {
    if (!group.length) return;
    const tally = Object.entries(names.reduce((a, n) => ((a[n] = (a[n] || 0) + 1), a), {})).map(([k, v]) => v > 1 ? `${k}×${v}` : k).join(", ");
    const label = names.length ? `⚙ ${names.length} tool call${names.length === 1 ? "" : "s"} · ${esc(tally)}` : `· ${esc([...new Set(kinds)].join(", "))}`;
    out.push(`<details class="steps"><summary>${label}</summary>${group.join("")}</details>`);
    group = []; names = []; kinds = [];
  };
  const step = (b) => {
    const a = b.arguments || {}, r = results[b.id];
    const main = a.command ?? a.code ?? a.path ?? a.pattern ?? a.query ?? (a.tool ? `${a.tool}` : JSON.stringify(a));
    names.push(b.name);
    const rt = r ? txt(r.content) : "";
    group.push(`<div class="step ${r?.isError ? "err" : ""}"><code>${esc(b.name)}</code> ${esc(short(main))}
      <details><summary>details${r ? ` · ${rt.length.toLocaleString()} chars out${r.isError ? " · error" : ""}` : ""}</summary><pre>${esc(typeof main === "string" ? main : "")}${Object.keys(a).length > 1 ? "\n\n" + esc(JSON.stringify(a, null, 2)) : ""}</pre>${r ? `<pre>${esc(rt)}</pre>` : ""}</details></div>`);
  };
  for (const e of entries) {
    const m = e.message;
    if (m?.role === "toolResult") continue;
    if (m?.role === "assistant") {
      const blocks = m.content || [];
      const texts = blocks.filter(b => b.type === "text" && b.text.trim());
      const thinking = blocks.filter(b => b.type === "thinking" && b.thinking).map(b => b.thinking).join("\n\n");
      const calls = blocks.filter(b => b.type === "toolCall");
      if (!texts.length) {
        if (thinking) kinds.push("thinking"), group.push(`<div class="step thinkwrap"><details><summary>💭 thinking</summary><div class="thinking">${md(thinking)}</div></details></div>`);
        calls.forEach(step);
        if (m.stopReason === "error") { flush(); out.push(`<div class="card note"><pre>${esc(m.errorMessage)}</pre></div>`); }
        continue;
      }
      flush();
      const u = m.usage || {};
      const tok = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
      const cache = tok ? ` (${Math.round(100 * (u.cacheRead || 0) / tok)}% cached)` : "";
      out.push(`<div class="card"><div class="who"><b>${esc(m.model)}</b><span>${tok ? `${tok.toLocaleString()} in${cache} · ${(u.output || 0).toLocaleString()} out · ` : ""}${u.cost ? money(u.cost.total || 0) + " · " : ""}${time(e.timestamp)}</span></div>${thinking ? `<details class="thinkwrap"><summary>thinking</summary><div class="thinking">${md(thinking)}</div></details>` : ""}${texts.map(b => md(b.text)).join("")}</div>`);
      calls.forEach(step);
      continue;
    }
    if (m?.role === "user") {
      flush();
      const t = txt(m.content), note = t.startsWith("[System One]");
      out.push(`<div class="card ${note ? "note" : "user"}"><div class="who"><b>${note ? "System One" : "Derek"}</b><span>${time(e.timestamp)}</span></div>${md(t)}</div>`);
      continue;
    }
    if (m?.role === "system") { kinds.push("system prompt"); group.push(`<div class="step"><details><summary>system prompt updated${m.toolsAdded ? ": tools " + esc(m.toolsAdded.map(t => t.name).join(", ")) : ""}</summary><pre>${esc(Object.values(m.sections || {}).join("\n\n") || txt(m.content))}</pre></details></div>`); continue; }
    if (m) { flush(); out.push(`<div class="card note"><div class="who"><b>${esc(m.customType || m.role)}</b><span>${time(e.timestamp)}</span></div>${md(txt(m.content))}</div>`); continue; }
    if (e.type === "custom_message") { flush(); out.push(`<div class="card note"><div class="who"><b>${esc(e.customType)}</b><span>${time(e.timestamp)}</span></div>${md(txt(e.content))}</div>`); continue; }
    if (e.type === "model_change") { kinds.push("model change"); group.push(`<div class="step">model → ${esc(e.provider)}/${esc(e.modelId)}</div>`); continue; }
    if (e.type === "thinking_level_change") { kinds.push("thinking level"); group.push(`<div class="step">thinking → ${esc(e.thinkingLevel)}</div>`); continue; }
    if (e.type === "custom" && e.customType === "system-one-memory") { kinds.push("elided output"); group.push(`<div class="step">🧠 elided a tool output (needed ${Math.round((e.data?.needed || 0) * 100)}%)</div>`); continue; }
    kinds.push(e.customType || e.type);
    group.push(`<div class="step"><details><summary>${esc(e.type)}${e.customType ? " · " + esc(e.customType) : ""}</summary><pre>${esc(JSON.stringify(e, null, 2))}</pre></details></div>`);
  }
  flush();
  return out.join("");
}

function col(id, side) {
  const s = side.stats;
  const models = Object.entries(s.models).map(([k, v]) => `${k}×${v}`).join(", ") || "none";
  const mins = s.start && s.end ? Math.round((new Date(s.end) - new Date(s.start)) / 60000) : 0;
  document.getElementById(id).innerHTML =
    `<h2>${esc(side.title)} <small>${esc(s.id)} · ${models} · ${s.toolCalls} tool calls · ${money(s.cost)} · ${s.tokens.toLocaleString()} tokens · ${mins} min</small></h2>` + render(side.entries);
}
if (D.summary) document.getElementById("summary").innerHTML = `<div class="card summary"><div class="lbl">Before the fork · ${D.sharedCount} shared entries, summarized</div>${md(D.summary)}</div>`;
col("left", D.left);
col("right", D.right);
const tog = (id, cls, inv) => { const el = document.getElementById(id); const f = () => document.body.classList.toggle(cls, inv ? !el.checked : el.checked); el.onchange = f; f(); };
tog("think", "nothink", true); tog("tools", "notools", true);
document.getElementById("open").onchange = e => document.querySelectorAll("details.steps").forEach(d => d.open = e.target.checked);
</script></body></html>
"""

if __name__ == "__main__":
    main()
