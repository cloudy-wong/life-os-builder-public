// 全局搜索服务：跨任务、习惯、笔记、项目（含里程碑）以及已配置根目录下的文件。
// 纯内存线性扫描；1 万条任务量级下远低于 1 秒目标。查询由空格分词，所有词都必须出现（AND）。
import fs from 'node:fs';
import { searchFiles, listRoots, resolveSafePath, decodeTextBuffer, formatBytes, listDirectory } from './files.mjs';
import { detectLanguage } from './code.mjs';

export const SEARCH_TYPE_LABELS = { task: '任务', habit: '习惯', note: '笔记', project: '项目', file: '文件' };
export const SEARCH_VIEWS = { task: 'tasks', habit: 'habits', note: 'notes', project: 'projects', file: 'files' };
const TYPE_ORDER = { task: 0, habit: 1, note: 2, project: 3, file: 4 };

export function searchTokens(query) {
  const q = String(query === null || query === undefined ? '' : query).trim().toLowerCase();
  if (!q) return [];
  return [...new Set(q.split(/\s+/).filter(Boolean))];
}

export function highlightSegments(text, tokens) {
  const str = String(text === null || text === undefined ? '' : text);
  const toks = (tokens || []).filter(Boolean).map((t) => String(t).toLowerCase()).sort((a, b) => b.length - a.length);
  if (!str || toks.length === 0) return [{ text: str, mark: false }];
  const lower = str.toLowerCase();
  const ranges = [];
  for (const t of toks) {
    let from = 0;
    while (from <= lower.length - t.length) {
      const idx = lower.indexOf(t, from);
      if (idx === -1) break;
      ranges.push([idx, idx + t.length]);
      from = idx + Math.max(1, t.length);
    }
  }
  if (ranges.length === 0) return [{ text: str, mark: false }];
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [s, e] of ranges) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else merged.push([s, e]);
  }
  const out = [];
  let pos = 0;
  for (const [s, e] of merged) {
    if (s > pos) out.push({ text: str.slice(pos, s), mark: false });
    out.push({ text: str.slice(s, e), mark: true });
    pos = e;
  }
  if (pos < str.length) out.push({ text: str.slice(pos), mark: false });
  return out;
}

function makeSnippet(text, tokens, maxLen = 72) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  let idx = -1;
  for (const t of tokens) { const i = lower.indexOf(t); if (i !== -1 && (idx === -1 || i < idx)) idx = i; }
  if (idx === -1) return `${clean.slice(0, maxLen - 1)}…`;
  const start = Math.max(0, Math.min(idx - 20, clean.length - maxLen));
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

function titleScore(titleLower, tokens) {
  const q = tokens.join(' ');
  let score = titleLower === q ? 100 : titleLower.startsWith(q) ? 60 : titleLower.includes(q) ? 40 : 0;
  if (tokens.every((t) => titleLower.includes(t))) score += 30;
  return score;
}

/**
 * 全局搜索。返回 {query, tokens, items, total, truncated, counts}。
 * items: [{type, typeLabel, id, title, subtitle, snippet, view, score, rootId?, rel?}]
 */
export function searchAll(store, query, { limit = 200, types = null, fileContents = true, roots = null } = {}) {
  const raw = String(query === null || query === undefined ? '' : query);
  const tokens = searchTokens(raw);
  const empty = { query: raw, tokens, items: [], total: 0, truncated: false, counts: {} };
  if (!tokens.length) return empty;
  const want = (type) => !types || types.includes(type);
  const matches = [];
  const add = (type, id, title, subtitle, body, extra = {}) => {
    const titleStr = String(title || '');
    const titleLower = titleStr.toLowerCase();
    const hay = `${titleLower}\n${String(subtitle || '').toLowerCase()}\n${String(body || '').toLowerCase()}`;
    if (!tokens.every((t) => hay.includes(t))) return;
    const score = titleScore(titleLower, tokens) + (extra.bonus || 0);
    const snippet = makeSnippet(body && tokens.some((t) => String(body).toLowerCase().includes(t)) ? body : (titleLower.includes(tokens[0]) && body ? body : body), tokens);
    matches.push({ type, typeLabel: extra.typeLabel || SEARCH_TYPE_LABELS[type], id, title: titleStr || '（无标题）', subtitle: subtitle || '', snippet, view: SEARCH_VIEWS[type], score, ...extra.public || {} });
  };

  if (want('task')) {
    for (const t of store.list('tasks')) {
      if (!t || t.deletedAt) continue;
      const sub = [t.status === 'done' ? '已完成' : t.status === 'cancelled' ? '已取消' : '待办', t.dueDate ? `截止 ${t.dueDate}` : '', (t.tags || []).length ? `#${t.tags.join(' #')}` : ''].filter(Boolean).join(' · ');
      const subTasks = (t.subtasks || []).map((s) => s.title).join(' ');
      add('task', t.id, t.title, sub, `${t.notes || ''} ${(t.tags || []).join(' ')} ${subTasks}`.trim(), { public: {} });
    }
  }
  if (want('habit')) {
    for (const h of store.list('habits')) {
      if (!h || h.deletedAt) continue;
      add('habit', h.id, h.name, h.active === false ? '习惯 · 已停用' : '习惯', h.description || '');
    }
  }
  if (want('note')) {
    for (const n of store.list('notes')) {
      if (!n || n.deletedAt) continue;
      const sub = [n.type === 'journal' ? '日记' : n.type === 'quick' ? '速记' : '笔记', n.date || '', (n.tags || []).length ? `#${n.tags.join(' #')}` : ''].filter(Boolean).join(' · ');
      add('note', n.id, n.title || '（无标题笔记）', sub, `${n.content || ''} ${(n.tags || []).join(' ')}`.trim());
    }
  }
  if (want('project')) {
    const projectNames = new Map();
    for (const p of store.list('projects')) {
      if (!p || p.deletedAt) continue;
      projectNames.set(p.id, p.name);
      add('project', p.id, p.name, `项目 · ${p.status || 'active'}`, p.description || '');
    }
    for (const m of store.list('milestones')) {
      if (!m || m.deletedAt) continue;
      const pname = projectNames.get(m.projectId) || '';
      add('project', m.id, m.title, `里程碑${pname ? ` · ${pname}` : ''}${m.done ? ' · 已完成' : ''}`, '', { typeLabel: '里程碑' });
    }
  }

  const fileHits = [];
  if (want('file')) {
    const fileRoots = roots || listRoots(store);
    if (fileRoots.length) {
      let nameHits = [];
      try { nameHits = searchFiles(store, tokens.join(' '), { limit: 120 }); } catch { nameHits = []; }
      const seen = new Set();
      for (const h of nameHits) {
        seen.add(`${h.rootId}:${h.rel}`);
        const isDir = h.kind === 'dir';
        fileHits.push({ type: 'file', typeLabel: isDir ? '文件夹' : '文件', id: h.rootId, title: h.name, subtitle: `${h.rootName} · ${isDir ? '文件夹' : h.type.label}${isDir ? '' : ` · ${formatBytes(h.size)}`}`, snippet: h.rel, view: 'files', score: 25 + titleScore(h.name.toLowerCase(), tokens), rootId: h.rootId, rel: h.rel, fileKind: isDir ? 'dir' : 'file' });
      }
      if (fileContents) {
        let budget = 8 * 1024 * 1024; let scanned = 0; const MAX_FILES = 400;
        for (const root of fileRoots) {
          if (scanned >= MAX_FILES || budget <= 0) break;
          // 只扫描浅层（最多 6 层），避免用户配置大目录时搜索过慢
          const stack = [{ rel: '', depth: 0 }];
          while (stack.length && scanned < MAX_FILES && budget > 0) {
            const { rel, depth } = stack.shift();
            let entries;
            try {
              entries = listDirectory(store, root.id, rel).entries;
            } catch { continue; }
            for (const e of entries) {
              if (scanned >= MAX_FILES || budget <= 0) break;
              if (e.kind === 'dir') { if (depth < 6 && !['.git', 'node_modules', 'dist', 'build', 'coverage'].includes(e.name)) stack.push({ rel: e.rel, depth: depth + 1 }); continue; }
              if (e.kind !== 'file') continue;
              if (seen.has(`${root.id}:${e.rel}`)) continue;
              scanned += 1;
              let info;
              try { info = resolveSafePath(store, root.id, e.rel); } catch { continue; }
              if (!info.stat.isFile() || info.stat.size > 128 * 1024 || info.stat.size === 0 || info.stat.size > budget) continue;
              let buf;
              try { buf = fs.readFileSync(info.abs); } catch { continue; }
              budget -= buf.length;
              if (buf.length > 0 && buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) continue;
              let text;
              try {
                const dec = decodeTextBuffer(buf);
                if (dec.binary) continue;
                text = dec.text;
              } catch { continue; }
              const lines = text.split(/\r?\n/);
              for (let i = 0; i < lines.length; i += 1) {
                const low = lines[i].toLowerCase();
                if (tokens.every((t) => low.includes(t))) {
                  const lang = detectLanguage(e.rel);
                  fileHits.push({ type: 'file', typeLabel: '文件', id: root.id, title: e.name, subtitle: `${root.name} · ${lang.label} · 第 ${i + 1} 行`, snippet: makeSnippet(lines[i].trim(), tokens, 72), view: 'files', score: 20 + titleScore(e.name.toLowerCase(), tokens), rootId: root.id, rel: e.rel, line: i + 1 });
                  break;
                }
              }
            }
          }
        }
      }
    }
  }

  const cleaned = [...matches, ...fileHits].filter((it) => it && it.type);
  cleaned.sort((a, b) => (b.score || 0) - (a.score || 0) || (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || String(a.title).localeCompare(String(b.title), 'zh-CN'));
  const counts = {};
  for (const it of cleaned) counts[it.type] = (counts[it.type] || 0) + 1;
  const total = cleaned.length;
  return { query: raw, tokens, items: cleaned.slice(0, limit), total, truncated: total > limit, counts };
}

/** 按类型分组（用于界面展示）：[[typeLabel, items], ...]。 */
export function groupSearchResults(items) {
  const groups = new Map();
  for (const it of items) {
    const key = it.typeLabel || it.type;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  return [...groups.entries()];
}
