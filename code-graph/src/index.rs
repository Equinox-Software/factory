use crate::discover::{discover, DiscoveredFile};
use crate::extract;
use crate::format::*;
use crate::record::{
    self, ExtractedFile, SYM_CLASS, SYM_FUNCTION, SYM_MACRO, SYM_METHOD, SYM_STRUCT, SYM_TYPE,
};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub const INDEX_DIR: &str = ".code-graph";
pub const GRAPH_FILE: &str = "graph.bin";
pub const FILE_FLAG_SKIPPED: u32 = 1;

pub fn graph_path(root: &Path) -> PathBuf {
    root.join(INDEX_DIR).join(GRAPH_FILE)
}

pub struct IndexStats {
    pub files: usize,
    pub skipped: usize,
    pub symbols: usize,
    pub edges: usize,
    pub duration_ms: u128,
    pub bytes: u64,
    pub parsed: usize,
    pub reused: usize,
}

struct Interner {
    map: HashMap<String, u32>,
    strings: Vec<String>,
}

impl Interner {
    fn new() -> Self {
        Interner {
            map: HashMap::new(),
            strings: Vec::new(),
        }
    }
    fn intern(&mut self, s: &str) -> u32 {
        if let Some(&id) = self.map.get(s) {
            return id;
        }
        let id = self.strings.len() as u32;
        self.strings.push(s.to_string());
        self.map.insert(s.to_string(), id);
        id
    }
    fn get(&self, id: u32) -> &str {
        if id == NONE {
            ""
        } else {
            self.strings.get(id as usize).map(|s| s.as_str()).unwrap_or("")
        }
    }
}

#[derive(Clone, Copy)]
enum RecSrc {
    None,
    Old { off: u64, len: u32 },
    Worker { id: usize, off: u64, len: u32 },
}

struct Entry {
    rel: String,
    lang: u8,
    flags: u32,
    line_count: u32,
    size: u64,
    mtime: u64,
    path_id: u32,
    package_id: u32,
    sym_start: u32,
    sym_count: u32,
    rec_off: u64,
    rec_len: u32,
    src: RecSrc,
}

#[derive(Clone, Copy)]
struct SymRec {
    name_id: u32,
    qual_id: u32,
    sig_id: u32,
    file_id: u32,
    line: u32,
    end_line: u32,
    kind: u8,
}

#[derive(Clone, Copy)]
struct EdgeRec {
    src: u32,
    dst: u32,
    name_id: u32,
    qual_id: u32,
    file_id: u32,
    line: u32,
}

enum ParseMsg {
    Done {
        idx: usize,
        worker: usize,
        off: u64,
        len: u32,
        line_count: u32,
        lang: u8,
    },
    Skipped {
        idx: usize,
    },
}

fn python_module_from_rel(rel: &str) -> String {
    let mut s = rel.replace('\\', "/");
    for ext in [".py", ".pyi"] {
        if let Some(stripped) = s.strip_suffix(ext) {
            s = stripped.to_string();
            break;
        }
    }
    if let Some(stripped) = s.strip_suffix("/__init__") {
        s = stripped.to_string();
    }
    s.replace('/', ".")
}

fn make_tmp_dir(index_dir: &Path) -> io::Result<PathBuf> {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    for attempt in 0..1000 {
        let p = index_dir.join(format!(".tmp-{pid}-{nanos}-{attempt}"));
        match fs::create_dir(&p) {
            Ok(()) => return Ok(p),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not create temp dir",
    ))
}

fn build_entries(
    root: &Path,
    existing: Option<&Graph>,
    tmp_dir: &Path,
    workers: usize,
) -> io::Result<(Vec<Entry>, Vec<DiscoveredFile>, usize, usize)> {
    let files = discover(root);
    let n = files.len();
    let mut entries: Vec<Entry> = Vec::with_capacity(n);
    let mut parse_indices: Vec<usize> = Vec::new();
    let mut reused = 0usize;
    for (idx, f) in files.iter().enumerate() {
        let mut reused_entry = false;
        if let Some(old) = existing {
            if let Some(fid) = old.find_file(&f.rel) {
                let meta = old.file_meta(fid);
                let flags = old.file_flags(fid);
                if meta.size == f.size && meta.mtime == f.mtime && meta.lang as u8 == f.lang as u8 {
                    entries.push(Entry {
                        rel: f.rel.clone(),
                        lang: meta.lang as u8,
                        flags,
                        line_count: meta.line_count,
                        size: f.size,
                        mtime: f.mtime,
                        path_id: NONE,
                        package_id: NONE,
                        sym_start: 0,
                        sym_count: 0,
                        rec_off: 0,
                        rec_len: meta.rec_len,
                        src: if meta.rec_len > 0 {
                            RecSrc::Old {
                                off: meta.rec_off,
                                len: meta.rec_len,
                            }
                        } else {
                            RecSrc::None
                        },
                    });
                    reused += 1;
                    reused_entry = true;
                }
            }
        }
        if !reused_entry {
            entries.push(Entry {
                rel: f.rel.clone(),
                lang: f.lang as u8,
                flags: 0,
                line_count: 0,
                size: f.size,
                mtime: f.mtime,
                path_id: NONE,
                package_id: NONE,
                sym_start: 0,
                sym_count: 0,
                rec_off: 0,
                rec_len: 0,
                src: RecSrc::None,
            });
            parse_indices.push(idx);
        }
    }
    if parse_indices.is_empty() {
        return Ok((entries, files, reused, 0));
    }

    let worker_count = workers.max(1).min(parse_indices.len().max(1)).min(32);
    let (tx, rx) = mpsc::sync_channel::<ParseMsg>(worker_count * 4);
    let next = AtomicUsize::new(0);
    let parse_len = parse_indices.len();

    std::thread::scope(|scope| {
        for wid in 0..worker_count {
            let tx = tx.clone();
            let next = &next;
            let files_ref = &files;
            let parse_ref = &parse_indices;
            let tmp = tmp_dir;
            scope.spawn(move || {
                let spill_path = tmp.join(format!("w{wid}.spill"));
                let Ok(file) = File::create(&spill_path) else {
                    return;
                };
                let mut writer = BufWriter::with_capacity(32 * 1024, file);
                let mut off = 0u64;
                loop {
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    if k >= parse_len {
                        break;
                    }
                    let idx = parse_ref[k];
                    let d = &files_ref[idx];
                    let msg = match fs::read(&d.abs) {
                        Ok(bytes) => {
                            if bytes.is_empty()
                                || bytes.len() as u64 > crate::discover::MAX_FILE_SIZE
                                || bytes.iter().take(8192).any(|&b| b == 0)
                            {
                                ParseMsg::Skipped { idx }
                            } else {
                                match String::from_utf8(bytes) {
                                    Ok(text) => {
                                        let mut ex = extract::extract(&text, d.lang);
                                        if d.lang == Lang::Python && ex.package.is_empty() {
                                            ex.package = python_module_from_rel(&d.rel);
                                        }
                                        let line_count = text
                                            .as_bytes()
                                            .iter()
                                            .filter(|&&b| b == b'\n')
                                            .count() as u32
                                            + 1;
                                        let rec = record::encode(&ex);
                                        let len = rec.len() as u32;
                                        if writer.write_all(&rec).is_err() {
                                            ParseMsg::Skipped { idx }
                                        } else {
                                            let o = off;
                                            off += len as u64;
                                            ParseMsg::Done {
                                                idx,
                                                worker: wid,
                                                off: o,
                                                len,
                                                line_count,
                                                lang: ex.lang,
                                            }
                                        }
                                    }
                                    Err(_) => ParseMsg::Skipped { idx },
                                }
                            }
                        }
                        Err(_) => ParseMsg::Skipped { idx },
                    };
                    if tx.send(msg).is_err() {
                        break;
                    }
                }
                let _ = writer.flush();
            });
        }
        drop(tx);
        let mut parsed = 0usize;
        while let Ok(msg) = rx.recv() {
            match msg {
                ParseMsg::Done {
                    idx,
                    worker,
                    off,
                    len,
                    line_count,
                    lang,
                } => {
                    let e = &mut entries[idx];
                    e.flags = 0;
                    e.line_count = line_count;
                    e.lang = lang;
                    e.rec_len = len;
                    e.rec_off = 0;
                    e.src = RecSrc::Worker {
                        id: worker,
                        off,
                        len,
                    };
                    parsed += 1;
                }
                ParseMsg::Skipped { idx } => {
                    let e = &mut entries[idx];
                    e.flags = FILE_FLAG_SKIPPED;
                    e.line_count = 0;
                    e.rec_len = 0;
                    e.rec_off = 0;
                    e.src = RecSrc::None;
                }
            }
        }
        let _ = parsed;
    });

    // Measure parsed count as entries not reused and not skipped.
    let parsed_count = entries
        .iter()
        .filter(|e| matches!(e.src, RecSrc::Worker { .. }))
        .count();
    Ok((entries, files, reused, parsed_count))
}

fn copy_records(
    entries: &mut [Entry],
    existing: Option<&Graph>,
    tmp_dir: &Path,
    workers: usize,
) -> io::Result<(PathBuf, u64)> {
    let records_tmp = tmp_dir.join("records.tmp");
    let mut out = BufWriter::with_capacity(1 << 20, File::create(&records_tmp)?);
    let old_records: &[u8] = existing.map(|g| g.records()).unwrap_or(&[]);
    let mut worker_files: Vec<Option<BufReader<File>>> = Vec::new();
    for _ in 0..workers.max(1) {
        worker_files.push(None);
    }
    let mut buf: Vec<u8> = Vec::new();
    let mut cursor = 0u64;
    for e in entries.iter_mut() {
        match e.src {
            RecSrc::Old { off, len } => {
                let a = off as usize;
                let b = (a + len as usize).min(old_records.len());
                if a < b {
                    out.write_all(&old_records[a..b])?;
                }
            }
            RecSrc::Worker { id, off, len } => {
                if worker_files.get(id).map(|f| f.is_none()).unwrap_or(true) {
                    let p = tmp_dir.join(format!("w{id}.spill"));
                    let f = BufReader::with_capacity(32 * 1024, File::open(p)?);
                    if id < worker_files.len() {
                        worker_files[id] = Some(f);
                    }
                }
                if let Some(Some(f)) = worker_files.get_mut(id) {
                    f.seek(SeekFrom::Start(off))?;
                    buf.resize(len as usize, 0);
                    f.read_exact(&mut buf)?;
                    out.write_all(&buf)?;
                }
            }
            RecSrc::None => {}
        }
        e.rec_off = cursor;
        cursor += e.rec_len as u64;
    }
    out.flush()?;
    Ok((records_tmp, cursor))
}

fn file_matches_module(path: &str, module: &str) -> bool {
    let m = module.trim().trim_start_matches("./").trim_start_matches('/');
    if m.is_empty() {
        return false;
    }
    let stem = path.rsplit_once('.').map(|(a, _)| a).unwrap_or(path);
    let m_slash = m.replace('.', "/");
    let m_slash = m_slash.trim_end_matches('/');
    if stem == m_slash
        || stem.ends_with(&format!("/{m_slash}"))
        || stem.starts_with(&format!("{m_slash}/"))
        || stem == m
    {
        return true;
    }
    if stem.replace('/', ".") == m || stem.replace('/', ".").ends_with(&format!(".{m}")) {
        return true;
    }
    if stem.ends_with(&format!("/{m_slash}/__init__"))
        || stem == format!("{m_slash}/__init__")
        || stem.ends_with(&format!("/{m_slash}/index"))
    {
        return true;
    }
    false
}

fn resolve_calls_file(
    interner: &mut Interner,
    entries: &[Entry],
    symbols: &[SymRec],
    postings: &HashMap<u32, Vec<u32>>,
    fid: usize,
    e: &Entry,
    ex: &ExtractedFile,
    edges: &mut Vec<EdgeRec>,
) {
    let cur_package = interner.get(e.package_id).to_string();
    let cur_path = e.rel.as_str();
    for call in &ex.calls {
        // Import alias substitution and module preference.
        let mut target_name: &str = &call.name;
        let mut module_filter: Option<&str> = None;
        for im in &ex.imports {
            if im.alias == call.name && !im.symbol.is_empty() && im.symbol != "*" {
                target_name = &im.symbol;
                module_filter = Some(&im.module);
            } else if !call.qual.is_empty() && im.alias == call.qual {
                module_filter = Some(&im.module);
                if !im.symbol.is_empty() && im.symbol != "*" && call.name.is_empty() {
                    target_name = &im.symbol;
                }
            }
        }
        let edge_name_id = interner.intern(&call.name);
        let edge_qual_id = if call.qual.is_empty() {
            NONE
        } else {
            interner.intern(&call.qual)
        };
        let src_global = if call.src == NONE {
            NONE
        } else {
            e.sym_start.saturating_add(call.src)
        };
        let caller_qual = if src_global != NONE && (src_global as usize) < symbols.len() {
            interner.get(symbols[src_global as usize].qual_id).to_string()
        } else {
            String::new()
        };
        let nid_opt = interner.map.get(target_name).copied();
        let candidates: Vec<u32> = match nid_opt {
            Some(nid) => postings.get(&nid).cloned().unwrap_or_default(),
            None => Vec::new(),
        };
        if candidates.is_empty() {
            edges.push(EdgeRec {
                src: src_global,
                dst: NONE,
                name_id: edge_name_id,
                qual_id: edge_qual_id,
                file_id: fid as u32,
                line: call.line,
            });
            continue;
        }
        let mut scored: Vec<(i32, u32)> = Vec::with_capacity(candidates.len().min(64));
        for &sid in &candidates {
            let s = &symbols[sid as usize];
            let cf = s.file_id as usize;
            let ce = &entries[cf];
            let c_path = ce.rel.as_str();
            let c_pkg = interner.get(ce.package_id);
            let c_qual = interner.get(s.qual_id);
            let mut score: i32 = 10;
            let same_file = cf == fid;
            if same_file {
                score += 35;
            }
            if !cur_package.is_empty() && c_pkg == cur_package {
                score += 35;
            }
            if !call.qual.is_empty() {
                let q = call.qual.as_str();
                if c_qual == q {
                    score += 60;
                } else if matches!(q, "self" | "Self" | "this" | "super" | "cls") {
                    if same_file || (!caller_qual.is_empty() && c_qual == caller_qual) {
                        score += 25;
                    } else {
                        score -= 15;
                    }
                } else if !c_qual.is_empty() && c_qual != q {
                    score -= 5;
                } else if !c_pkg.is_empty() && (q == c_pkg || Some(q) == c_path.rsplit('/').nth(1) || q == c_path.rsplit('/').next().unwrap_or("")) {
                    score += 40;
                }
                if !c_qual.is_empty() && q == c_qual {
                    // already counted
                } else if c_qual.is_empty() {
                    let parent = c_path.rsplit_once('/').map(|(p, _)| p.rsplit('/').next().unwrap_or(p)).unwrap_or("");
                    if q == c_pkg || q == parent || q == c_path.rsplit('/').next().unwrap_or("") {
                        score += 40;
                    }
                }
            }
            if !caller_qual.is_empty() && c_qual == caller_qual {
                score += 25;
            }
            if let Some(m) = module_filter {
                if file_matches_module(c_path, m) {
                    score += 55;
                } else {
                    score -= 30;
                }
            }
            if matches!(
                s.kind,
                SYM_FUNCTION | SYM_METHOD | SYM_CLASS | SYM_STRUCT | SYM_TYPE | SYM_MACRO
            ) {
                score += 3;
            }
            scored.push((score, sid));
        }
        scored.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        let best = scored[0].0;
        if best < 8 {
            edges.push(EdgeRec {
                src: src_global,
                dst: NONE,
                name_id: edge_name_id,
                qual_id: edge_qual_id,
                file_id: fid as u32,
                line: call.line,
            });
            continue;
        }
        let mut chosen: Vec<u32> = Vec::new();
        for (score, sid) in &scored {
            if *score == best && chosen.len() < 4 {
                chosen.push(*sid);
            } else if *score < best {
                break;
            }
        }
        if chosen.is_empty() {
            edges.push(EdgeRec {
                src: src_global,
                dst: NONE,
                name_id: edge_name_id,
                qual_id: edge_qual_id,
                file_id: fid as u32,
                line: call.line,
            });
        } else {
            for sid in chosen {
                edges.push(EdgeRec {
                    src: src_global,
                    dst: sid,
                    name_id: edge_name_id,
                    qual_id: edge_qual_id,
                    file_id: fid as u32,
                    line: call.line,
                });
            }
        }
    }
    let _ = cur_path;
}

fn write_u32<W: Write>(w: &mut W, v: u32) -> io::Result<()> {
    w.write_all(&v.to_le_bytes())
}

fn write_u64<W: Write>(w: &mut W, v: u64) -> io::Result<()> {
    w.write_all(&v.to_le_bytes())
}

fn write_graph(
    tmp_dir: &Path,
    records_tmp: &Path,
    records_len: u64,
    entries: &[Entry],
    symbols: &[SymRec],
    edges: &[EdgeRec],
    interner: &Interner,
    out_path: &Path,
) -> io::Result<u64> {
    let mut tmp_path = out_path.with_extension("bin.tmp");
    let mut counter = 0;
    while tmp_path.exists() && counter < 1000 {
        tmp_path = out_path.with_extension(format!("bin.tmp{}", counter));
        counter += 1;
    }
    let file = File::create(&tmp_path)?;
    let mut w = BufWriter::with_capacity(1 << 20, file);
    let mut cursor: u64 = HEADER_SIZE as u64;
    w.write_all(&[0u8; HEADER_SIZE])?;
    let pad = |w: &mut BufWriter<File>, cursor: &mut u64| -> io::Result<()> {
        while *cursor % 8 != 0 {
            w.write_all(&[0u8])?;
            *cursor += 1;
        }
        Ok(())
    };

    let n_strings = interner.strings.len() as u64;
    let strings_offsets_off = cursor;
    let mut acc: u32 = 0;
    for s in &interner.strings {
        write_u32(&mut w, acc)?;
        acc = acc.checked_add(s.len() as u32).ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "string table too large")
        })?;
    }
    write_u32(&mut w, acc)?;
    cursor += (n_strings + 1) * 4;
    pad(&mut w, &mut cursor)?;
    let strings_bytes_off = cursor;
    let mut bytes_len: u64 = 0;
    for s in &interner.strings {
        w.write_all(s.as_bytes())?;
        bytes_len += s.len() as u64;
    }
    cursor += bytes_len;
    pad(&mut w, &mut cursor)?;

    let files_off = cursor;
    for e in entries {
        write_u32(&mut w, e.path_id)?;
        write_u32(&mut w, e.package_id)?;
        write_u32(&mut w, e.lang as u32)?;
        write_u32(&mut w, e.flags)?;
        write_u32(&mut w, e.sym_start)?;
        write_u32(&mut w, e.sym_count)?;
        write_u32(&mut w, e.line_count)?;
        write_u32(&mut w, 0)?;
        write_u64(&mut w, e.rec_off)?;
        write_u32(&mut w, e.rec_len)?;
        write_u32(&mut w, 0)?;
        write_u64(&mut w, e.size)?;
        write_u64(&mut w, e.mtime)?;
    }
    cursor += entries.len() as u64 * FILE_REC_SIZE as u64;
    pad(&mut w, &mut cursor)?;

    let symbols_off = cursor;
    for s in symbols {
        write_u32(&mut w, s.name_id)?;
        write_u32(&mut w, s.qual_id)?;
        write_u32(&mut w, s.sig_id)?;
        write_u32(&mut w, s.file_id)?;
        write_u32(&mut w, s.line)?;
        write_u32(&mut w, s.end_line)?;
        write_u32(&mut w, s.kind as u32)?;
        write_u32(&mut w, 0)?;
    }
    cursor += symbols.len() as u64 * SYM_REC_SIZE as u64;
    pad(&mut w, &mut cursor)?;

    let edges_off = cursor;
    for e in edges {
        write_u32(&mut w, e.src)?;
        write_u32(&mut w, e.dst)?;
        write_u32(&mut w, e.name_id)?;
        write_u32(&mut w, e.qual_id)?;
        write_u32(&mut w, e.file_id)?;
        write_u32(&mut w, e.line)?;
        write_u32(&mut w, 0)?;
        write_u32(&mut w, 0)?;
    }
    cursor += edges.len() as u64 * EDGE_REC_SIZE as u64;
    pad(&mut w, &mut cursor)?;

    let mut sym_index: Vec<(u32, u32)> = symbols
        .iter()
        .enumerate()
        .map(|(sid, s)| (s.name_id, sid as u32))
        .collect();
    let get_str = |id: u32| -> &str { interner.get(id) };
    sym_index.sort_unstable_by(|a, b| {
        get_str(a.0)
            .as_bytes()
            .cmp(get_str(b.0).as_bytes())
            .then(a.1.cmp(&b.1))
    });
    let sym_index_off = cursor;
    for (nid, sid) in &sym_index {
        write_u32(&mut w, *nid)?;
        write_u32(&mut w, *sid)?;
    }
    cursor += sym_index.len() as u64 * 8;
    pad(&mut w, &mut cursor)?;

    let mut fwd: Vec<u32> = (0..edges.len() as u32).collect();
    fwd.sort_unstable_by_key(|&eid| (edges[eid as usize].src, eid));
    let fwd_off = cursor;
    for eid in &fwd {
        write_u32(&mut w, *eid)?;
    }
    cursor += fwd.len() as u64 * 4;
    pad(&mut w, &mut cursor)?;

    let mut rev: Vec<u32> = (0..edges.len() as u32)
        .filter(|&i| edges[i as usize].dst != NONE)
        .collect();
    rev.sort_unstable_by_key(|&eid| (edges[eid as usize].dst, eid));
    let n_rev = rev.len() as u64;
    let rev_off = cursor;
    for eid in &rev {
        write_u32(&mut w, *eid)?;
    }
    cursor += rev.len() as u64 * 4;
    pad(&mut w, &mut cursor)?;

    let mut unres: Vec<u32> = (0..edges.len() as u32)
        .filter(|&i| edges[i as usize].dst == NONE)
        .collect();
    unres.sort_unstable_by(|&a, &b| {
        let an = get_str(edges[a as usize].name_id);
        let bn = get_str(edges[b as usize].name_id);
        an.as_bytes().cmp(bn.as_bytes()).then(a.cmp(&b))
    });
    let n_unres = unres.len() as u64;
    let unres_off = cursor;
    for eid in &unres {
        write_u32(&mut w, *eid)?;
    }
    cursor += unres.len() as u64 * 4;
    pad(&mut w, &mut cursor)?;

    let records_off = cursor;
    {
        let mut rf = BufReader::with_capacity(1 << 20, File::open(records_tmp)?);
        let mut buf = vec![0u8; 64 * 1024];
        let mut remaining = records_len;
        while remaining > 0 {
            let want = (remaining as usize).min(buf.len());
            rf.read_exact(&mut buf[..want])?;
            w.write_all(&buf[..want])?;
            remaining -= want as u64;
        }
    }
    cursor += records_len;
    pad(&mut w, &mut cursor)?;

    let created = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut header = [0u8; HEADER_SIZE];
    header[0..8].copy_from_slice(&MAGIC);
    header[8..12].copy_from_slice(&1u32.to_le_bytes());
    header[12..16].copy_from_slice(&0u32.to_le_bytes());
    let fields: [u64; 19] = [
        n_strings,
        strings_offsets_off,
        strings_bytes_off,
        bytes_len,
        entries.len() as u64,
        files_off,
        symbols.len() as u64,
        symbols_off,
        edges.len() as u64,
        edges_off,
        sym_index_off,
        fwd_off,
        n_rev,
        rev_off,
        n_unres,
        unres_off,
        records_off,
        records_len,
        created,
    ];
    for (i, v) in fields.iter().enumerate() {
        let off = 16 + i * 8;
        header[off..off + 8].copy_from_slice(&v.to_le_bytes());
    }
    w.flush()?;
    let mut f = w.into_inner().map_err(|e| e.into_error())?;
    f.seek(SeekFrom::Start(0))?;
    f.write_all(&header)?;
    f.flush()?;
    drop(f);
    if let Err(err) = fs::rename(&tmp_path, out_path) {
        let _ = fs::remove_file(out_path);
        fs::rename(&tmp_path, out_path).map_err(|_| err)?;
    }
    let _ = tmp_dir;
    Ok(cursor)
}

fn build(root: &Path, existing: Option<&Graph>, workers: usize) -> io::Result<IndexStats> {
    let start = Instant::now();
    let index_dir = root.join(INDEX_DIR);
    fs::create_dir_all(&index_dir)?;
    let tmp_dir = make_tmp_dir(&index_dir)?;
    let result = (|| -> io::Result<IndexStats> {
        let (mut entries, _files, reused, parsed) = build_entries(root, existing, &tmp_dir, workers)?;
        let (records_tmp, records_len) = copy_records(&mut entries, existing, &tmp_dir, workers)?;
        let mut interner = Interner::new();
        let mut symbols: Vec<SymRec> = Vec::new();
        {
            let mut rf = BufReader::with_capacity(1 << 20, File::open(&records_tmp)?);
            let mut buf: Vec<u8> = Vec::new();
            for (fid, e) in entries.iter_mut().enumerate() {
                if e.rec_len == 0 || e.flags & FILE_FLAG_SKIPPED != 0 {
                    e.path_id = interner.intern(&e.rel);
                    e.package_id = NONE;
                    e.sym_start = symbols.len() as u32;
                    e.sym_count = 0;
                    continue;
                }
                buf.resize(e.rec_len as usize, 0);
                rf.read_exact(&mut buf)?;
                let (_lang, package, syms) = record::decode_symbols_only(&buf);
                e.path_id = interner.intern(&e.rel);
                e.package_id = if package.is_empty() {
                    NONE
                } else {
                    interner.intern(&package)
                };
                e.sym_start = symbols.len() as u32;
                e.sym_count = syms.len() as u32;
                for s in syms {
                    let name_id = interner.intern(&s.name);
                    let qual_id = if s.qual.is_empty() {
                        NONE
                    } else {
                        interner.intern(&s.qual)
                    };
                    let sig_id = if s.signature.is_empty() {
                        NONE
                    } else {
                        interner.intern(&s.signature)
                    };
                    symbols.push(SymRec {
                        name_id,
                        qual_id,
                        sig_id,
                        file_id: fid as u32,
                        line: s.line,
                        end_line: s.end_line.max(s.line),
                        kind: s.kind,
                    });
                }
            }
        }
        let mut postings: HashMap<u32, Vec<u32>> = HashMap::with_capacity(symbols.len());
        for (sid, s) in symbols.iter().enumerate() {
            postings.entry(s.name_id).or_default().push(sid as u32);
        }
        let mut edges: Vec<EdgeRec> = Vec::with_capacity(symbols.len());
        {
            let mut rf = BufReader::with_capacity(1 << 20, File::open(&records_tmp)?);
            let mut buf: Vec<u8> = Vec::new();
            for (fid, e) in entries.iter().enumerate() {
                if e.rec_len == 0 || e.flags & FILE_FLAG_SKIPPED != 0 {
                    continue;
                }
                buf.resize(e.rec_len as usize, 0);
                rf.read_exact(&mut buf)?;
                let ex = record::decode(&buf);
                resolve_calls_file(
                    &mut interner,
                    &entries,
                    &symbols,
                    &postings,
                    fid,
                    e,
                    &ex,
                    &mut edges,
                );
            }
        }
        let out_path = graph_path(root);
        let written = write_graph(
            &tmp_dir,
            &records_tmp,
            records_len,
            &entries,
            &symbols,
            &edges,
            &interner,
            &out_path,
        )?;
        let skipped = entries.iter().filter(|e| e.flags & FILE_FLAG_SKIPPED != 0).count();
        let indexed = entries.len() - skipped;
        Ok(IndexStats {
            files: indexed,
            skipped,
            symbols: symbols.len(),
            edges: edges.len(),
            duration_ms: start.elapsed().as_millis(),
            bytes: written,
            parsed,
            reused,
        })
    })();
    let _ = fs::remove_dir_all(&tmp_dir);
    result
}

pub fn default_workers() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 16)
}

pub fn index_full(root: &Path, workers: Option<usize>) -> io::Result<IndexStats> {
    fs::create_dir_all(root.join(INDEX_DIR))?;
    let w = workers.unwrap_or_else(default_workers);
    build(root, None, w)
}

pub fn sync(root: &Path, workers: Option<usize>) -> io::Result<IndexStats> {
    let start = Instant::now();
    let gp = graph_path(root);
    if !gp.exists() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "no index found; run `code-graph init` first",
        ));
    }
    let old = Graph::open(&gp)?;
    let files = discover(root);
    let mut unchanged = files.len() == old.n_files as usize;
    if unchanged {
        for f in &files {
            match old.find_file(&f.rel) {
                Some(fid) => {
                    let meta = old.file_meta(fid);
                    if meta.size != f.size
                        || meta.mtime != f.mtime
                        || meta.lang as u8 != f.lang as u8
                    {
                        unchanged = false;
                        break;
                    }
                }
                None => {
                    unchanged = false;
                    break;
                }
            }
        }
    }
    if unchanged {
        let skipped = (0..old.n_files as u32)
            .filter(|&fid| old.file_flags(fid) & FILE_FLAG_SKIPPED != 0)
            .count();
        let bytes = fs::metadata(&gp).map(|m| m.len()).unwrap_or(0);
        return Ok(IndexStats {
            files: files.len() - skipped,
            skipped,
            symbols: old.n_symbols,
            edges: old.n_edges,
            duration_ms: start.elapsed().as_millis(),
            bytes,
            parsed: 0,
            reused: files.len(),
        });
    }
    let w = workers.unwrap_or_else(default_workers);
    build(root, Some(&old), w)
}

pub fn uninit(root: &Path) -> io::Result<bool> {
    let d = root.join(INDEX_DIR);
    if d.exists() {
        fs::remove_dir_all(&d)?;
        Ok(true)
    } else {
        Ok(false)
    }
}
