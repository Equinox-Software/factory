use crate::format::*;
use crate::json::Json;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn find_index_root(start: &Path) -> Option<PathBuf> {
    let mut cur = if start.is_file() {
        start.parent()?.to_path_buf()
    } else {
        start.to_path_buf()
    };
    if cur.as_os_str().is_empty() {
        cur = PathBuf::from(".");
    }
    let mut cur = cur.canonicalize().ok()?;
    loop {
        if cur.join(".code-graph").join("graph.bin").is_file() {
            return Some(cur);
        }
        if !cur.pop() {
            return None;
        }
    }
}

pub fn open_graph(path: Option<&Path>) -> Result<(PathBuf, Graph), String> {
    let start = match path {
        Some(p) => p.to_path_buf(),
        None => std::env::current_dir().map_err(|e| e.to_string())?,
    };
    let root = find_index_root(&start).ok_or_else(|| {
        format!(
            "no code-graph index found from {}; run `code-graph init` first",
            start.display()
        )
    })?;
    let gp = root.join(".code-graph").join("graph.bin");
    let g = Graph::open(&gp).map_err(|e| format!("cannot open {}: {e}", gp.display()))?;
    Ok((root, g))
}

fn eq_ci(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

fn starts_ci(a: &str, b: &str) -> bool {
    if b.is_empty() {
        return true;
    }
    a.len() >= b.len() && a.as_bytes()[..b.len()].eq_ignore_ascii_case(b.as_bytes())
}

fn contains_ci(a: &str, b: &str) -> bool {
    if b.is_empty() {
        return true;
    }
    let (ab, bb) = (a.as_bytes(), b.as_bytes());
    if ab.len() < bb.len() {
        return false;
    }
    if !bb.is_ascii() || !ab.is_ascii() {
        return a.to_lowercase().contains(&b.to_lowercase());
    }
    let mut i = 0usize;
    while i + bb.len() <= ab.len() {
        let mut ok = true;
        for j in 0..bb.len() {
            if ab[i + j].to_ascii_lowercase() != bb[j] {
                ok = false;
                break;
            }
        }
        if ok {
            return true;
        }
        i += 1;
    }
    false
}

fn qualified(g: &Graph, sid: u32) -> String {
    let q = g.sym_qual(sid);
    if q.is_empty() {
        g.sym_name(sid).to_string()
    } else {
        format!("{q}.{}", g.sym_name(sid))
    }
}

fn sym_json(g: &Graph, sid: u32) -> Json {
    let fid = g.sym_file(sid);
    Json::obj(vec![
        ("name", Json::Str(g.sym_name(sid).to_string())),
        ("qualified", Json::Str(qualified(g, sid))),
        ("kind", Json::Str(kind_name(g.sym_kind(sid)).to_string())),
        ("file", Json::Str(g.file_path(fid).to_string())),
        ("line", Json::Num(g.sym_line(sid) as f64)),
        ("end_line", Json::Num(g.sym_end_line(sid) as f64)),
        ("signature", Json::Str(g.sym_sig(sid).to_string())),
    ])
}

fn sym_text(g: &Graph, sid: u32) -> String {
    let fid = g.sym_file(sid);
    format!(
        "{} {}  {}:{}",
        kind_name(g.sym_kind(sid)),
        qualified(g, sid),
        g.file_path(fid),
        g.sym_line(sid)
    )
}

pub fn find_defs(g: &Graph, name: &str, file_filter: Option<&str>) -> Vec<u32> {
    let mut defs = g.find_symbols(name);
    if let Some(f) = file_filter {
        defs.retain(|&s| g.file_path(g.sym_file(s)).contains(f));
    }
    defs
}

fn def_locations(g: &Graph, name: &str) -> String {
    let all = g.find_symbols(name);
    if all.is_empty() {
        return String::new();
    }
    let mut files: Vec<String> = all
        .iter()
        .map(|&s| format!("{}:{}", g.file_path(g.sym_file(s)), g.sym_line(s)))
        .collect();
    files.sort();
    files.dedup();
    format!(" (defined at {})", files.join(", "))
}

pub fn search(
    g: &Graph,
    query: &str,
    kind: Option<u8>,
    limit: usize,
    json: bool,
) -> String {
    let q = query.trim().to_lowercase();
    let terms: Vec<&str> = q
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-' && c != '$')
        .filter(|t| !t.is_empty())
        .collect();
    let mut hits: Vec<(i32, u32)> = Vec::new();
    for sid in 0..g.n_symbols as u32 {
        if let Some(k) = kind {
            if g.sym_kind(sid) != k {
                continue;
            }
        }
        let name = g.sym_name(sid);
        let mut score = 0i32;
        if eq_ci(name, &q) {
            score += 120;
        } else if starts_ci(name, &q) {
            score += 70;
        } else if contains_ci(name, &q) {
            score += 45;
        }
        if !terms.is_empty() {
            let qual = g.sym_qual(sid);
            let mut all_terms = true;
            for t in &terms {
                if eq_ci(name, t) {
                    score += 30;
                } else if starts_ci(name, t) {
                    score += 16;
                } else if contains_ci(name, t) {
                    score += 10;
                } else if contains_ci(qual, t) {
                    score += 4;
                } else {
                    all_terms = false;
                }
            }
            if all_terms && !q.is_empty() {
                score += 8;
            }
        }
        let qual = g.sym_qual(sid);
        if !qual.is_empty() && contains_ci(qual, &q) {
            score += 12;
        }
        if score <= 0 {
            continue;
        }
        hits.push((score, sid));
    }
    hits.sort_unstable_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| g.sym_name(a.1).cmp(g.sym_name(b.1)))
            .then_with(|| g.file_path(g.sym_file(a.1)).cmp(g.file_path(g.sym_file(b.1))))
            .then(a.1.cmp(&b.1))
    });
    if limit > 0 && hits.len() > limit {
        hits.truncate(limit);
    }
    if json {
        let arr: Vec<Json> = hits
            .iter()
            .map(|(score, sid)| {
                Json::obj(vec![
                    ("name", Json::Str(g.sym_name(*sid).to_string())),
                    ("qualified", Json::Str(qualified(g, *sid))),
                    ("kind", Json::Str(kind_name(g.sym_kind(*sid)).to_string())),
                    ("file", Json::Str(g.file_path(g.sym_file(*sid)).to_string())),
                    ("line", Json::Num(g.sym_line(*sid) as f64)),
                    ("end_line", Json::Num(g.sym_end_line(*sid) as f64)),
                    ("signature", Json::Str(g.sym_sig(*sid).to_string())),
                    ("score", Json::Num(*score as f64)),
                ])
            })
            .collect();
        return Json::Arr(arr).stringify();
    }
    if hits.is_empty() {
        return format!("No symbols matching '{query}'");
    }
    let mut out = String::new();
    for (_, sid) in hits {
        out.push_str(&sym_text(g, sid));
        let sig = g.sym_sig(sid);
        if !sig.is_empty() {
            out.push_str("  ");
            out.push_str(sig);
        }
        out.push('\n');
    }
    out.trim_end().to_string()
}

fn collect_reverse_edges(g: &Graph, sids: &[u32]) -> Vec<u32> {
    let mut seen: HashSet<u32> = HashSet::new();
    let mut out = Vec::new();
    let mut names_seen: HashSet<&str> = HashSet::new();
    for &sid in sids {
        for e in g.reverse_edges_resolved(sid) {
            if seen.insert(e) {
                out.push(e);
            }
        }
        let n = g.sym_name(sid);
        if names_seen.insert(n) {
            for e in g.reverse_edges_by_name(n) {
                if seen.insert(e) {
                    out.push(e);
                }
            }
        }
    }
    out
}

fn caller_json(g: &Graph, eid: u32) -> Json {
    let e = g.edge(eid);
    let mut fields = vec![
        ("file", Json::Str(g.file_path(e.file_id).to_string())),
        ("call_line", Json::Num(e.line as f64)),
        ("callee", Json::Str(g.str(e.name_id).to_string())),
        (
            "resolved",
            Json::Bool(e.dst != NONE),
        ),
    ];
    if e.src != NONE && (e.src as usize) < g.n_symbols {
        fields.push(("caller", Json::Str(qualified(g, e.src))));
        fields.push(("caller_kind", Json::Str(kind_name(g.sym_kind(e.src)).to_string())));
        fields.push(("caller_file", Json::Str(g.file_path(g.sym_file(e.src)).to_string())));
        fields.push(("caller_line", Json::Num(g.sym_line(e.src) as f64)));
    }
    Json::obj(fields)
}

pub fn callers(
    g: &Graph,
    name: &str,
    file_filter: Option<&str>,
    limit: usize,
    json: bool,
) -> Result<String, String> {
    let defs = find_defs(g, name, file_filter);
    if defs.is_empty() {
        return Err(format!(
            "No definition of '{name}' found{}",
            if file_filter.is_some() {
                format!("{}", def_locations(g, name))
            } else {
                String::new()
            }
        ));
    }
    let edges = collect_reverse_edges(g, &defs);
    let mut rows: Vec<(u32, u32)> = Vec::new(); // (src, edge)
    let mut seen: HashSet<(u32, u32)> = HashSet::new();
    for eid in edges {
        let e = g.edge(eid);
        let key = (e.src, e.line);
        if seen.insert(key) {
            rows.push((e.src, eid));
        }
    }
    rows.sort_by(|a, b| {
        let ea = g.edge(a.1);
        let eb = g.edge(b.1);
        let pa = g.file_path(ea.file_id);
        let pb = g.file_path(eb.file_id);
        pa.cmp(pb).then(ea.line.cmp(&eb.line)).then(a.0.cmp(&b.0))
    });
    if limit > 0 && rows.len() > limit {
        rows.truncate(limit);
    }
    if json {
        let arr: Vec<Json> = rows.iter().map(|(_, eid)| caller_json(g, *eid)).collect();
        return Ok(Json::Arr(arr).stringify());
    }
    if rows.is_empty() {
        return Ok(format!("No callers of '{name}'"));
    }
    let mut out = String::new();
    for (src, eid) in rows {
        let e = g.edge(eid);
        if src != NONE && (src as usize) < g.n_symbols {
            out.push_str(&format!(
                "{} {}  (call at {}:{})\n",
                kind_name(g.sym_kind(src)),
                qualified(g, src),
                g.file_path(e.file_id),
                e.line
            ));
        } else {
            out.push_str(&format!(
                "<top-level>  (call at {}:{})\n",
                g.file_path(e.file_id),
                e.line
            ));
        }
    }
    Ok(out.trim_end().to_string())
}

pub fn callees(
    g: &Graph,
    name: &str,
    file_filter: Option<&str>,
    limit: usize,
    json: bool,
) -> Result<String, String> {
    let defs = find_defs(g, name, file_filter);
    if defs.is_empty() {
        return Err(format!(
            "No definition of '{name}' found{}",
            if file_filter.is_some() {
                def_locations(g, name)
            } else {
                String::new()
            }
        ));
    }
    let mut seen: HashSet<(u32, u32)> = HashSet::new();
    let mut rows: Vec<(u32, bool)> = Vec::new(); // (dst or NONE, resolved) but need name/line
    let mut detail: Vec<(u32, u32)> = Vec::new(); // (edge, ...)
    for &sid in &defs {
        for eid in g.forward_edges(sid) {
            let e = g.edge(eid);
            let key = (e.dst, e.name_id);
            if seen.insert(key) {
                rows.push((e.dst, e.dst != NONE));
                detail.push((eid, sid));
            }
        }
    }
    detail.sort_by(|a, b| {
        let ea = g.edge(a.0);
        let eb = g.edge(b.0);
        g.str(ea.name_id)
            .cmp(g.str(eb.name_id))
            .then(ea.dst.cmp(&eb.dst))
    });
    if limit > 0 && detail.len() > limit {
        detail.truncate(limit);
    }
    let _ = rows;
    if json {
        let arr: Vec<Json> = detail
            .iter()
            .map(|(eid, _)| {
                let e = g.edge(*eid);
                let mut fields = vec![
                    ("name", Json::Str(g.str(e.name_id).to_string())),
                    ("qualifier", Json::Str(g.opt_str(e.qual_id).to_string())),
                    ("resolved", Json::Bool(e.dst != NONE)),
                    ("file", Json::Str(g.file_path(e.file_id).to_string())),
                    ("line", Json::Num(e.line as f64)),
                ];
                if e.dst != NONE && (e.dst as usize) < g.n_symbols {
                    fields.push(("target", sym_json(g, e.dst)));
                }
                Json::obj(fields)
            })
            .collect();
        return Ok(Json::Arr(arr).stringify());
    }
    if detail.is_empty() {
        return Ok(format!("No callees of '{name}'"));
    }
    let mut out = String::new();
    for (eid, _) in detail {
        let e = g.edge(eid);
        if e.dst != NONE && (e.dst as usize) < g.n_symbols {
            out.push_str(&format!(
                "{}  (called at {}:{})\n",
                sym_text(g, e.dst),
                g.file_path(e.file_id),
                e.line
            ));
        } else {
            let qual = g.opt_str(e.qual_id);
            let cname = g.str(e.name_id);
            let disp = if qual.is_empty() {
                cname.to_string()
            } else {
                format!("{qual}.{cname}")
            };
            out.push_str(&format!(
                "unresolved {disp}  (called at {}:{})\n",
                g.file_path(e.file_id),
                e.line
            ));
        }
    }
    Ok(out.trim_end().to_string())
}

struct BfsNode {
    sid: u32,
    depth: usize,
}

fn reverse_bfs(
    g: &Graph,
    seeds: &[u32],
    max_depth: usize,
    block_files: &HashSet<u32>,
) -> Vec<BfsNode> {
    let mut visited: HashMap<u32, usize> = HashMap::new();
    let mut queue: VecDeque<(u32, usize)> = VecDeque::new();
    for &s in seeds {
        if visited.insert(s, 0).is_none() {
            queue.push_back((s, 0));
        }
    }
    let mut result: Vec<BfsNode> = Vec::new();
    while let Some((sid, depth)) = queue.pop_front() {
        if depth >= max_depth {
            continue;
        }
        let mut edges = g.reverse_edges_resolved(sid);
        let mut seen: HashSet<u32> = edges.iter().copied().collect();
        for e in g.reverse_edges_by_name(g.sym_name(sid)) {
            if seen.insert(e) {
                edges.push(e);
            }
        }
        for eid in edges {
            let e = g.edge(eid);
            if e.dst != NONE && e.dst != sid {
                continue;
            }
            if e.src == NONE || (e.src as usize) >= g.n_symbols {
                continue;
            }
            let caller = e.src;
            if block_files.contains(&g.sym_file(caller)) {
                continue;
            }
            if let std::collections::hash_map::Entry::Vacant(entry) = visited.entry(caller) {
                let nd = depth + 1;
                entry.insert(nd);
                result.push(BfsNode {
                    sid: caller,
                    depth: nd,
                });
                if nd < max_depth {
                    queue.push_back((caller, nd));
                }
            }
        }
    }
    result
}

pub fn impact(
    g: &Graph,
    name: &str,
    depth: usize,
    file_filter: Option<&str>,
    limit: usize,
    json: bool,
) -> Result<String, String> {
    let defs = find_defs(g, name, file_filter);
    if defs.is_empty() {
        return Err(format!(
            "No definition of '{name}' found{}",
            if file_filter.is_some() {
                def_locations(g, name)
            } else {
                String::new()
            }
        ));
    }
    let max_depth = depth.clamp(1, 50);
    let nodes = reverse_bfs(g, &defs, max_depth, &HashSet::new());
    let mut rows = nodes;
    rows.sort_by(|a, b| {
        a.depth
            .cmp(&b.depth)
            .then_with(|| g.file_path(g.sym_file(a.sid)).cmp(g.file_path(g.sym_file(b.sid))))
            .then(g.sym_line(a.sid).cmp(&g.sym_line(b.sid)))
    });
    if limit > 0 && rows.len() > limit {
        rows.truncate(limit);
    }
    if json {
        let affected: Vec<Json> = rows
            .iter()
            .map(|n| {
                let mut j = sym_json(g, n.sid);
                if let Json::Obj(pairs) = &mut j {
                    pairs.push(("depth".to_string(), Json::Num(n.depth as f64)));
                }
                j
            })
            .collect();
        return Ok(Json::obj(vec![
            ("name", Json::Str(name.to_string())),
            ("depth", Json::Num(max_depth as f64)),
            ("count", Json::Num(rows.len() as f64)),
            ("affected", Json::Arr(affected)),
        ])
        .stringify());
    }
    let mut out = String::new();
    out.push_str(&format!(
        "Impact of '{name}': {} affected symbol(s) within depth {}\n",
        rows.len(),
        max_depth
    ));
    for n in rows {
        out.push_str(&format!(
            "  depth {}: {}\n",
            n.depth,
            sym_text(g, n.sid)
        ));
    }
    Ok(out.trim_end().to_string())
}

fn normalize_changed(root: &Path, p: &str) -> String {
    let mut s = p.trim().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("./") {
        s = rest.to_string();
    }
    let root_str = root.to_string_lossy().replace('\\', "/");
    if let Some(rest) = s.strip_prefix(&root_str) {
        s = rest.trim_start_matches('/').to_string();
    }
    s
}

fn match_file(g: &Graph, root: &Path, changed: &str) -> Option<u32> {
    let norm = normalize_changed(root, changed);
    if let Some(fid) = g.find_file(&norm) {
        return Some(fid);
    }
    if let Some((_, base)) = norm.rsplit_once('/') {
        // exact suffix match across directories; prefer shortest path
        let mut found: Option<(usize, u32)> = None;
        for fid in 0..g.n_files as u32 {
            let p = g.file_path(fid);
            if p == norm || p.ends_with(&format!("/{norm}")) || norm.ends_with(&format!("/{p}")) || p.rsplit('/').next() == Some(base) {
                let score = p.len();
                if found.map(|(s, _)| score < s).unwrap_or(true) {
                    found = Some((score, fid));
                }
            }
        }
        return found.map(|(_, f)| f);
    }
    let mut found = None;
    for fid in 0..g.n_files as u32 {
        let p = g.file_path(fid);
        if p.ends_with(&format!("/{norm}")) || norm.ends_with(&format!("/{p}")) {
            found = Some(fid);
            break;
        }
    }
    found
}

pub fn affected(
    g: &Graph,
    root: &Path,
    changed: &[String],
    depth: usize,
    quiet: bool,
    json: bool,
    filter: Option<&str>,
) -> Result<String, String> {
    let mut changed_fids: HashSet<u32> = HashSet::new();
    let mut missing: Vec<String> = Vec::new();
    for c in changed {
        match match_file(g, root, c) {
            Some(fid) => {
                changed_fids.insert(fid);
            }
            None => missing.push(c.clone()),
        }
    }
    let mut seeds: Vec<u32> = Vec::new();
    for &fid in &changed_fids {
        let (start, count) = g.file_sym_range(fid);
        for i in 0..count {
            seeds.push(start + i);
        }
    }
    let max_depth = depth.clamp(1, 50);
    let nodes = reverse_bfs(g, &seeds, max_depth, &changed_fids);
    let mut tests: Vec<BfsNode> = nodes
        .into_iter()
        .filter(|n| {
            let fid = g.sym_file(n.sid);
            let path = g.file_path(fid);
            if !is_test_file(path, g.file_lang(fid)) {
                return false;
            }
            match filter {
                Some(pat) if !pat.is_empty() => {
                    crate::discover::glob_match(pat, path)
                        || crate::discover::glob_match(pat, path.rsplit('/').next().unwrap_or(path))
                }
                _ => true,
            }
        })
        .collect();
    tests.sort_by(|a, b| {
        g.file_path(g.sym_file(a.sid))
            .cmp(g.file_path(g.sym_file(b.sid)))
            .then(g.sym_line(a.sid).cmp(&g.sym_line(b.sid)))
    });
    if quiet {
        let mut paths: Vec<String> = tests
            .iter()
            .map(|n| g.file_path(g.sym_file(n.sid)).to_string())
            .collect();
        paths.sort();
        paths.dedup();
        return Ok(paths.join("\n"));
    }
    if json {
        let arr: Vec<Json> = tests
            .iter()
            .map(|n| {
                let mut j = sym_json(g, n.sid);
                if let Json::Obj(pairs) = &mut j {
                    pairs.push(("depth".to_string(), Json::Num(n.depth as f64)));
                }
                j
            })
            .collect();
        return Ok(Json::obj(vec![
            ("files", Json::Arr(changed_fids.iter().map(|&f| Json::Str(g.file_path(f).to_string())).collect())),
            ("missing", Json::Arr(missing.iter().map(|m| Json::Str(m.clone())).collect())),
            ("tests", Json::Arr(arr)),
        ])
        .stringify());
    }
    let mut out = String::new();
    if changed_fids.is_empty() {
        out.push_str("No changed files matched in the index");
        if !missing.is_empty() {
            out.push_str(&format!(" (missing: {})", missing.join(", ")));
        }
        return Ok(out);
    }
    if tests.is_empty() {
        out.push_str("No affected tests found");
    } else {
        for n in &tests {
            out.push_str(&format!(
                "{}  (depth {})\n",
                sym_text(g, n.sid),
                n.depth
            ));
        }
    }
    if !missing.is_empty() {
        out.push_str(&format!("\nnote: not in index: {}", missing.join(", ")));
    }
    Ok(out.trim_end().to_string())
}

fn read_source_lines(root: &Path, rel: &str, start: u32, end: u32, max_lines: usize) -> Option<(Vec<String>, bool)> {
    let path = root.join(rel);
    let text = fs::read_to_string(&path).ok()?;
    let lines: Vec<&str> = text.lines().collect();
    let s = start.max(1) as usize;
    let e = (end.max(start) as usize).min(lines.len());
    if s > lines.len() {
        return Some((Vec::new(), false));
    }
    let mut out = Vec::new();
    let mut truncated = false;
    for idx in s..=e {
        if out.len() >= max_lines {
            truncated = true;
            break;
        }
        out.push(lines.get(idx - 1).unwrap_or(&"").to_string());
    }
    Some((out, truncated))
}

pub fn node(
    g: &Graph,
    root: &Path,
    name: &str,
    file_filter: Option<&str>,
    json: bool,
) -> Result<String, String> {
    let defs = find_defs(g, name, file_filter);
    if defs.is_empty() {
        // fallback: line-numbered file read
        let rel = name.trim_start_matches("./");
        let p = root.join(rel);
        if p.is_file() {
            let text = fs::read_to_string(&p).map_err(|e| e.to_string())?;
            let lines: Vec<&str> = text.lines().collect();
            let cap = lines.len().min(400);
            if json {
                return Ok(Json::obj(vec![
                    ("file", Json::Str(rel.to_string())),
                    ("line_count", Json::Num(lines.len() as f64)),
                    (
                        "lines",
                        Json::Arr(lines[..cap].iter().map(|l| Json::Str(l.to_string())).collect()),
                    ),
                ])
                .stringify());
            }
            let mut out = format!("{rel} ({} lines)\n", lines.len());
            for (i, l) in lines.iter().take(cap).enumerate() {
                out.push_str(&format!("{:>5}  {}\n", i + 1, l));
            }
            if lines.len() > cap {
                out.push_str(&format!("... {} more lines\n", lines.len() - cap));
            }
            return Ok(out.trim_end().to_string());
        }
        return Err(format!(
            "No definition of '{name}' found{}",
            if file_filter.is_some() {
                def_locations(g, name)
            } else {
                String::new()
            }
        ));
    }
    let mut out_syms: Vec<Json> = Vec::new();
    let mut text = String::new();
    for (idx, &sid) in defs.iter().enumerate() {
        if idx >= 6 {
            break;
        }
        let fid = g.sym_file(sid);
        let rel = g.file_path(fid);
        let line = g.sym_line(sid);
        let end_line = g.sym_end_line(sid);
        let src = read_source_lines(root, rel, line, end_line, 160);
        let rev = g.reverse_edges_resolved(sid);
        let fwd = g.forward_edges(sid);
        if json {
            let mut fields = vec![
                ("name", Json::Str(g.sym_name(sid).to_string())),
                ("qualified", Json::Str(qualified(g, sid))),
                ("kind", Json::Str(kind_name(g.sym_kind(sid)).to_string())),
                ("file", Json::Str(rel.to_string())),
                ("line", Json::Num(line as f64)),
                ("end_line", Json::Num(end_line as f64)),
                ("signature", Json::Str(g.sym_sig(sid).to_string())),
                (
                    "callers",
                    Json::Arr(
                        rev.iter()
                            .map(|&eid| {
                                let e = g.edge(eid);
                                if e.src != NONE && (e.src as usize) < g.n_symbols {
                                    sym_json(g, e.src)
                                } else {
                                    Json::obj(vec![
                                        ("file", Json::Str(g.file_path(e.file_id).to_string())),
                                        ("line", Json::Num(e.line as f64)),
                                    ])
                                }
                            })
                            .collect(),
                    ),
                ),
                (
                    "callees",
                    Json::Arr(
                        fwd.iter()
                            .map(|&eid| {
                                let e = g.edge(eid);
                                if e.dst != NONE && (e.dst as usize) < g.n_symbols {
                                    sym_json(g, e.dst)
                                } else {
                                    Json::obj(vec![
                                        ("name", Json::Str(g.str(e.name_id).to_string())),
                                        ("resolved", Json::Bool(false)),
                                    ])
                                }
                            })
                            .collect(),
                    ),
                ),
            ];
            if let Some((lines, truncated)) = &src {
                fields.push((
                    "source",
                    Json::Str(lines.join("\n")),
                ));
                fields.push(("source_truncated", Json::Bool(*truncated)));
            }
            out_syms.push(Json::obj(fields));
        } else {
            text.push_str(&format!(
                "{} {}  {}:{}-{}\n",
                kind_name(g.sym_kind(sid)),
                qualified(g, sid),
                rel,
                line,
                end_line
            ));
            let sig = g.sym_sig(sid);
            if !sig.is_empty() {
                text.push_str(&format!("  {sig}\n"));
            }
            if let Some((lines, truncated)) = &src {
                for (i, l) in lines.iter().enumerate() {
                    text.push_str(&format!("{:>5}  {}\n", line as usize + i, l));
                }
                if *truncated {
                    text.push_str("  ... (truncated)\n");
                }
            }
            if !rev.is_empty() {
                text.push_str("  callers:\n");
                for eid in rev.iter().take(12) {
                    let e = g.edge(*eid);
                    if e.src != NONE && (e.src as usize) < g.n_symbols {
                        text.push_str(&format!("    {}\n", sym_text(g, e.src)));
                    } else {
                        text.push_str(&format!(
                            "    <top-level> {}:{}\n",
                            g.file_path(e.file_id),
                            e.line
                        ));
                    }
                }
                if rev.len() > 12 {
                    text.push_str(&format!("    ... {} more\n", rev.len() - 12));
                }
            }
            if !fwd.is_empty() {
                text.push_str("  callees:\n");
                for eid in fwd.iter().take(12) {
                    let e = g.edge(*eid);
                    if e.dst != NONE && (e.dst as usize) < g.n_symbols {
                        text.push_str(&format!("    {}\n", sym_text(g, e.dst)));
                    } else {
                        text.push_str(&format!(
                            "    unresolved {}{}\n",
                            if g.opt_str(e.qual_id).is_empty() {
                                String::new()
                            } else {
                                format!("{}.", g.opt_str(e.qual_id))
                            },
                            g.str(e.name_id)
                        ));
                    }
                }
                if fwd.len() > 12 {
                    text.push_str(&format!("    ... {} more\n", fwd.len() - 12));
                }
            }
            if idx + 1 < defs.len().min(6) {
                text.push('\n');
            }
        }
    }
    if json {
        return Ok(Json::Arr(out_syms).stringify());
    }
    Ok(text.trim_end().to_string())
}

pub fn explore(
    g: &Graph,
    root: &Path,
    query: &str,
    limit: usize,
    json: bool,
) -> String {
    let q = query.trim().to_lowercase();
    let terms: Vec<String> = q
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-' && c != '$' && c != ':')
        .filter(|t| t.len() >= 2)
        .map(|t| t.to_string())
        .collect();
    let mut scored: Vec<(i32, u32)> = Vec::new();
    for sid in 0..g.n_symbols as u32 {
        let fid = g.sym_file(sid);
        let path = g.file_path(fid);
        let name = g.sym_name(sid);
        let qual = g.sym_qual(sid);
        let mut score = 0i32;
        if !q.is_empty() {
            if eq_ci(name, &q) {
                score += 150;
            } else if starts_ci(name, &q) {
                score += 75;
            } else if contains_ci(name, &q) {
                score += 50;
            }
            if !qual.is_empty() && contains_ci(qual, &q) {
                score += 20;
            }
            if contains_ci(path, &q) {
                score += 10;
            }
        }
        let mut matched = 0usize;
        for t in &terms {
            let mut hit = false;
            if eq_ci(name, t) {
                score += 45;
                hit = true;
            } else if starts_ci(name, t) {
                score += 22;
                hit = true;
            } else if contains_ci(name, t) {
                score += 14;
                hit = true;
            } else if !qual.is_empty() && contains_ci(qual, t) {
                score += 6;
                hit = true;
            } else if contains_ci(path, t) {
                score += 3;
                hit = true;
            } else if contains_ci(g.sym_sig(sid), t) {
                score += 1;
                hit = true;
            }
            if hit {
                matched += 1;
            }
        }
        if terms.len() > 1 && matched == terms.len() {
            score += 12;
        }
        if score <= 0 {
            continue;
        }
        if is_test_file(path, g.file_lang(fid)) {
            score -= 4;
        }
        scored.push((score, sid));
    }
    scored.sort_unstable_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| g.sym_line(a.1).cmp(&g.sym_line(b.1)))
            .then_with(|| g.file_path(g.sym_file(a.1)).cmp(g.file_path(g.sym_file(b.1))))
            .then(a.1.cmp(&b.1))
    });
    let want = limit.max(1);
    let mut selected: Vec<(u32, i32)> = Vec::new();
    let mut selected_set: HashSet<u32> = HashSet::new();
    for (score, sid) in scored.iter().take(want * 2) {
        if selected.len() >= want {
            break;
        }
        if selected_set.insert(*sid) {
            selected.push((*sid, *score));
        }
    }
    // Expand with graph neighbours of top seeds to show relevant call paths.
    let seeds: Vec<(u32, i32)> = selected.clone();
    for (sid, score) in &seeds {
        if selected.len() >= want {
            break;
        }
        let neighbor_score = (score / 5).max(1);
        let mut neigh: Vec<u32> = Vec::new();
        for eid in g.forward_edges(*sid) {
            let e = g.edge(eid);
            if e.dst != NONE && (e.dst as usize) < g.n_symbols {
                neigh.push(e.dst);
            }
        }
        for eid in g.reverse_edges_resolved(*sid) {
            let e = g.edge(eid);
            if e.src != NONE && (e.src as usize) < g.n_symbols {
                neigh.push(e.src);
            }
        }
        neigh.sort();
        neigh.dedup();
        for n in neigh {
            if selected.len() >= want {
                break;
            }
            if selected_set.insert(n) {
                selected.push((n, neighbor_score));
            }
        }
    }
    if selected.is_empty() {
        if json {
            return Json::obj(vec![
                ("query", Json::Str(query.to_string())),
                ("symbols", Json::Arr(Vec::new())),
                ("edges", Json::Arr(Vec::new())),
            ])
            .stringify();
        }
        return format!("No symbols matched '{query}'");
    }
    // Relations among selected symbols.
    let mut rel_edges: Vec<(u32, u32, u32, u32)> = Vec::new(); // (src,dst,file,line)
    let mut seen_edge: HashSet<(u32, u32)> = HashSet::new();
    for (sid, _) in &selected {
        for eid in g.forward_edges(*sid) {
            let e = g.edge(eid);
            if e.dst != NONE && selected_set.contains(&e.dst) {
                if seen_edge.insert((e.src, e.dst)) {
                    rel_edges.push((e.src, e.dst, e.file_id, e.line));
                }
            }
        }
    }
    if json {
        let syms: Vec<Json> = selected
            .iter()
            .map(|(sid, score)| {
                let fid = g.sym_file(*sid);
                let rel = g.file_path(fid);
                let src = read_source_lines(
                    root,
                    rel,
                    g.sym_line(*sid),
                    g.sym_end_line(*sid),
                    120,
                );
                let mut fields = vec![
                    ("name", Json::Str(g.sym_name(*sid).to_string())),
                    ("qualified", Json::Str(qualified(g, *sid))),
                    ("kind", Json::Str(kind_name(g.sym_kind(*sid)).to_string())),
                    ("file", Json::Str(rel.to_string())),
                    ("line", Json::Num(g.sym_line(*sid) as f64)),
                    ("end_line", Json::Num(g.sym_end_line(*sid) as f64)),
                    ("signature", Json::Str(g.sym_sig(*sid).to_string())),
                    ("score", Json::Num(*score as f64)),
                ];
                if let Some((lines, truncated)) = &src {
                    fields.push(("source", Json::Str(lines.join("\n"))));
                    fields.push(("source_truncated", Json::Bool(*truncated)));
                }
                let callers: Vec<Json> = g
                    .reverse_edges_resolved(*sid)
                    .iter()
                    .filter_map(|&eid| {
                        let e = g.edge(eid);
                        if e.src != NONE && (e.src as usize) < g.n_symbols {
                            Some(Json::Str(qualified(g, e.src)))
                        } else {
                            None
                        }
                    })
                    .collect();
                let callees: Vec<Json> = g
                    .forward_edges(*sid)
                    .iter()
                    .map(|&eid| {
                        let e = g.edge(eid);
                        if e.dst != NONE && (e.dst as usize) < g.n_symbols {
                            Json::Str(qualified(g, e.dst))
                        } else {
                            Json::Str(g.str(e.name_id).to_string())
                        }
                    })
                    .collect();
                fields.push(("callers", Json::Arr(callers)));
                fields.push(("callees", Json::Arr(callees)));
                Json::obj(fields)
            })
            .collect();
        let edges: Vec<Json> = rel_edges
            .iter()
            .map(|(src, dst, file, line)| {
                Json::obj(vec![
                    ("caller", Json::Str(qualified(g, *src))),
                    ("callee", Json::Str(qualified(g, *dst))),
                    ("file", Json::Str(g.file_path(*file).to_string())),
                    ("line", Json::Num(*line as f64)),
                ])
            })
            .collect();
        return Json::obj(vec![
            ("query", Json::Str(query.to_string())),
            ("symbols", Json::Arr(syms)),
            ("edges", Json::Arr(edges)),
        ])
        .stringify();
    }
    let mut out = String::new();
    out.push_str(&format!("# Explore: {query}\n\n"));
    out.push_str(&format!(
        "{} relevant symbol(s)\n\n",
        selected.len()
    ));
    let mut budget = 80_000usize;
    for (sid, score) in &selected {
        if budget == 0 {
            out.push_str("... output truncated\n");
            break;
        }
        let fid = g.sym_file(*sid);
        let rel = g.file_path(fid);
        let line = g.sym_line(*sid);
        let end_line = g.sym_end_line(*sid);
        let header = format!(
            "## {} {} — {}:{}-{}  (score {})\n",
            kind_name(g.sym_kind(*sid)),
            qualified(g, *sid),
            rel,
            line,
            end_line,
            score
        );
        out.push_str(&header);
        budget = budget.saturating_sub(header.len());
        let sig = g.sym_sig(*sid);
        if !sig.is_empty() {
            let s = format!("`{sig}`\n");
            out.push_str(&s);
            budget = budget.saturating_sub(s.len());
        }
        if let Some((lines, truncated)) = read_source_lines(root, rel, line, end_line, 90) {
            let fence = format!("```{}\n", g.file_lang(fid).name());
            out.push_str(&fence);
            budget = budget.saturating_sub(fence.len());
            for l in &lines {
                let s = format!("{l}\n");
                out.push_str(&s);
                budget = budget.saturating_sub(s.len());
            }
            if truncated {
                out.push_str("... (truncated)\n");
            }
            out.push_str("```\n");
        } else {
            out.push_str("(source not available)\n");
        }
        let callers: Vec<String> = g
            .reverse_edges_resolved(*sid)
            .iter()
            .filter_map(|&eid| {
                let e = g.edge(eid);
                if e.src != NONE && (e.src as usize) < g.n_symbols {
                    Some(qualified(g, e.src))
                } else {
                    None
                }
            })
            .collect();
        let mut callers_u = callers;
        callers_u.sort();
        callers_u.dedup();
        let callees: Vec<String> = g
            .forward_edges(*sid)
            .iter()
            .map(|&eid| {
                let e = g.edge(eid);
                if e.dst != NONE && (e.dst as usize) < g.n_symbols {
                    qualified(g, e.dst)
                } else {
                    g.str(e.name_id).to_string()
                }
            })
            .collect();
        let mut callees_u = callees;
        callees_u.sort();
        callees_u.dedup();
        if !callers_u.is_empty() {
            let s = format!(
                "Callers: {}\n",
                callers_u.iter().take(12).cloned().collect::<Vec<_>>().join(", ")
            );
            out.push_str(&s);
        }
        if !callees_u.is_empty() {
            let s = format!(
                "Callees: {}\n",
                callees_u.iter().take(12).cloned().collect::<Vec<_>>().join(", ")
            );
            out.push_str(&s);
        }
        out.push('\n');
    }
    if !rel_edges.is_empty() {
        out.push_str("## Call paths\n");
        for (src, dst, file, line) in rel_edges.iter().take(40) {
            out.push_str(&format!(
                "- {} -> {}  ({}:{})\n",
                qualified(g, *src),
                qualified(g, *dst),
                g.file_path(*file),
                line
            ));
        }
    }
    out.trim_end().to_string()
}

pub fn files(
    g: &Graph,
    prefix: Option<&str>,
    limit: usize,
    json: bool,
) -> String {
    let pfx = prefix.map(|p| p.trim().trim_start_matches("./"));
    let mut rows: Vec<(String, u32, u32, u32, u32, bool)> = Vec::new();
    let mut total = 0usize;
    for fid in 0..g.n_files as u32 {
        let meta = g.file_meta(fid);
        let path = g.file_path(fid);
        if let Some(p) = pfx {
            if !path.starts_with(p) {
                continue;
            }
        }
        total += 1;
        let skipped = g.file_flags(fid) & 1 != 0;
        let syms = meta.sym_count;
        if rows.len() < limit || limit == 0 {
            rows.push((
                path.to_string(),
                meta.lang as u32,
                syms,
                meta.line_count,
                meta.size.min(u32::MAX as u64) as u32,
                skipped,
            ));
        }
    }
    if json {
        let arr: Vec<Json> = rows
            .iter()
            .map(|(path, lang, syms, lines, size, skipped)| {
                Json::obj(vec![
                    ("path", Json::Str(path.clone())),
                    ("language", Json::Str(Lang::from_u8(*lang as u8).name().to_string())),
                    ("symbols", Json::Num(*syms as f64)),
                    ("lines", Json::Num(*lines as f64)),
                    ("bytes", Json::Num(*size as f64)),
                    ("skipped", Json::Bool(*skipped)),
                ])
            })
            .collect();
        return Json::Arr(arr).stringify();
    }
    let mut out = String::new();
    for (path, lang, syms, lines, _size, skipped) in &rows {
        if *skipped {
            out.push_str(&format!("{path}  (skipped {})\n", Lang::from_u8(*lang as u8).name()));
        } else {
            out.push_str(&format!(
                "{path}  ({} symbols, {} lines)\n",
                syms, lines
            ));
        }
    }
    if total > rows.len() {
        out.push_str(&format!("... {} more files (use --limit 0 for all)\n", total - rows.len()));
    }
    out.trim_end().to_string()
}

pub fn status(g: &Graph, root: &Path, json: bool) -> String {
    let mut skipped = 0usize;
    let mut langs: HashMap<&'static str, usize> = HashMap::new();
    for fid in 0..g.n_files as u32 {
        if g.file_flags(fid) & 1 != 0 {
            skipped += 1;
        }
        *langs.entry(g.file_lang(fid).name()).or_default() += 1;
    }
    let gp = root.join(".code-graph").join("graph.bin");
    let bytes = fs::metadata(&gp).map(|m| m.len()).unwrap_or(0);
    let created = if g.created_unix > 0 {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("{}s ago", now.saturating_sub(g.created_unix))
    } else {
        "unknown".to_string()
    };
    let mut lang_vec: Vec<(&'static str, usize)> = langs.into_iter().collect();
    lang_vec.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    if json {
        return Json::obj(vec![
            ("root", Json::Str(root.to_string_lossy().to_string())),
            ("index", Json::Str(gp.to_string_lossy().to_string())),
            ("index_bytes", Json::Num(bytes as f64)),
            ("files", Json::Num(g.n_files as f64)),
            ("skipped", Json::Num(skipped as f64)),
            ("symbols", Json::Num(g.n_symbols as f64)),
            ("edges", Json::Num(g.n_edges as f64)),
            ("resolved_edges", Json::Num((g.n_edges - g.n_unres) as f64)),
            ("unresolved_edges", Json::Num(g.n_unres as f64)),
            ("created", Json::Str(created)),
            (
                "languages",
                Json::Obj(
                    lang_vec
                        .iter()
                        .map(|(k, v)| (k.to_string(), Json::Num(*v as f64)))
                        .collect(),
                ),
            ),
        ])
        .stringify();
    }
    let mut out = format!("code-graph status\n  root: {}\n  index: {} ({} bytes, built {})\n", root.display(), gp.display(), bytes, created);
    out.push_str(&format!(
        "  files: {} ({} skipped)\n  symbols: {}\n  edges: {} ({} resolved, {} unresolved)\n",
        g.n_files, skipped, g.n_symbols, g.n_edges, g.n_edges - g.n_unres, g.n_unres
    ));
    out.push_str("  languages: ");
    out.push_str(
        &lang_vec
            .iter()
            .map(|(k, v)| format!("{k} {v}"))
            .collect::<Vec<_>>()
            .join(", "),
    );
    out
}
