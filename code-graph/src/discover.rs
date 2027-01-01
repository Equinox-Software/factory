use crate::format::Lang;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const MAX_FILE_SIZE: u64 = 2_000_000;

#[derive(Clone, Debug)]
pub struct DiscoveredFile {
    pub rel: String,
    pub abs: PathBuf,
    pub size: u64,
    pub mtime: u64,
    pub lang: Lang,
}

struct IgRule {
    base: String,
    negate: bool,
    dir_only: bool,
    anchored: bool,
    pattern: String,
}

fn skip_dir_name(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    matches!(
        name,
        "node_modules"
            | "target"
            | "vendor"
            | "dist"
            | "build"
            | "out"
            | "coverage"
            | "venv"
            | "__pycache__"
            | "bower_components"
            | "Pods"
            | ".git"
    )
}

fn skip_file_name(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".min.js")
        || lower.ends_with(".min.css")
        || lower.ends_with(".map")
        || lower.ends_with(".lock")
        || lower == "package-lock.json"
        || lower == "yarn.lock"
        || lower == "pnpm-lock.yaml"
        || lower == "cargo.lock"
}

pub fn glob_match(pat: &str, s: &str) -> bool {
    fn go(p: &[u8], s: &[u8]) -> bool {
        if p.is_empty() {
            return s.is_empty();
        }
        if p.len() >= 2 && p[0] == b'*' && p[1] == b'*' {
            let mut rest = &p[2..];
            if !rest.is_empty() && rest[0] == b'/' {
                if go(&rest[1..], s) {
                    return true;
                }
                rest = &rest[1..];
            }
            for i in 0..=s.len() {
                if go(rest, &s[i..]) {
                    return true;
                }
            }
            return false;
        }
        if p[0] == b'*' {
            let rest = &p[1..];
            for i in 0..=s.len() {
                if i > 0 && s[i - 1] == b'/' {
                    break;
                }
                if go(rest, &s[i..]) {
                    return true;
                }
            }
            return false;
        }
        if p[0] == b'?' {
            return !s.is_empty() && s[0] != b'/' && go(&p[1..], &s[1..]);
        }
        if p[0] == b'[' {
            if s.is_empty() || s[0] == b'/' {
                return false;
            }
            if let Some(end) = p.iter().position(|&c| c == b']') {
                let class = &p[1..end];
                let mut neg = false;
                let mut cidx = 0;
                if !class.is_empty() && (class[0] == b'!' || class[0] == b'^') {
                    neg = true;
                    cidx = 1;
                }
                let mut matched = false;
                let sc = s[0];
                while cidx < class.len() {
                    if cidx + 2 < class.len() && class[cidx + 1] == b'-' {
                        if sc >= class[cidx] && sc <= class[cidx + 2] {
                            matched = true;
                        }
                        cidx += 3;
                    } else {
                        if sc == class[cidx] {
                            matched = true;
                        }
                        cidx += 1;
                    }
                }
                if matched != neg {
                    return go(&p[end + 1..], &s[1..]);
                }
            }
            return false;
        }
        !s.is_empty() && p[0] == s[0] && go(&p[1..], &s[1..])
    }
    go(pat.as_bytes(), s.as_bytes())
}

fn load_ignore_rules(dir: &Path, base: &str) -> Vec<IgRule> {
    let mut rules = Vec::new();
    let path = dir.join(".gitignore");
    let Ok(content) = fs::read_to_string(path) else {
        return rules;
    };
    for raw in content.lines() {
        let mut line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut negate = false;
        if let Some(rest) = line.strip_prefix('!') {
            negate = true;
            line = rest;
        }
        if line.is_empty() {
            continue;
        }
        let dir_only = line.ends_with('/');
        if dir_only {
            line = &line[..line.len() - 1];
        }
        let mut anchored = line.starts_with('/');
        if anchored {
            line = &line[1..];
        }
        if line.contains('/') {
            anchored = true;
        }
        if line.is_empty() {
            continue;
        }
        rules.push(IgRule {
            base: base.to_string(),
            negate,
            dir_only,
            anchored,
            pattern: line.trim_start_matches("./").to_string(),
        });
    }
    rules
}

fn rule_matches(rule: &IgRule, rel: &str, name: &str, is_dir: bool) -> bool {
    if rule.dir_only && !is_dir {
        return false;
    }
    let under_base = if rule.base.is_empty() {
        rel
    } else if let Some(rest) = rel.strip_prefix(&rule.base) {
        if !rest.starts_with('/') && !rest.is_empty() {
            return false;
        }
        rest.trim_start_matches('/')
    } else {
        return false;
    };
    if rule.anchored || rule.pattern.contains('/') {
        glob_match(&rule.pattern, under_base)
    } else {
        glob_match(&rule.pattern, name)
    }
}

fn is_ignored(rules: &[IgRule], rel: &str, name: &str, is_dir: bool) -> bool {
    let mut ignored = false;
    for r in rules {
        if rule_matches(r, rel, name, is_dir) {
            ignored = !r.negate;
        }
    }
    ignored
}

pub fn discover(root: &Path) -> Vec<DiscoveredFile> {
    let mut out = Vec::new();
    let mut rules = Vec::new();
    walk(root, root, &mut rules, &mut out);
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

fn walk(root: &Path, dir: &Path, rules: &mut Vec<IgRule>, out: &mut Vec<DiscoveredFile>) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    let rel_dir = dir
        .strip_prefix(root)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();
    let old_len = rules.len();
    if dir.join(".gitignore").is_file() {
        rules.extend(load_ignore_rules(dir, &rel_dir));
    }
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for ent in entries {
        let name_os = ent.file_name();
        let name = name_os.to_string_lossy().to_string();
        let path = ent.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        let ft = meta.file_type();
        if ft.is_symlink() {
            continue;
        }
        let rel = if rel_dir.is_empty() {
            name.clone()
        } else {
            format!("{rel_dir}/{name}")
        };
        if ft.is_dir() {
            if skip_dir_name(&name) || is_ignored(rules, &rel, &name, true) {
                continue;
            }
            walk(root, &path, rules, out);
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        if skip_file_name(&name) || is_ignored(rules, &rel, &name, false) {
            continue;
        }
        let Some(lang) = Lang::from_path(&name) else {
            continue;
        };
        if name.starts_with('_') && lang == Lang::Go {
            // Go ignores files whose names start with underscore or dot.
            continue;
        }
        let size = meta.len();
        if size > MAX_FILE_SIZE {
            continue;
        }
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        out.push(DiscoveredFile {
            rel,
            abs: path,
            size,
            mtime,
            lang,
        });
    }
    rules.truncate(old_len);
}
