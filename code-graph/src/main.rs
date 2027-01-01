mod discover;
mod extract;
mod extract_clike;
mod format;
mod index;
mod json;
mod lexer;
mod mcp;
mod query;
mod record;

use format::{kind_from_name, Lang};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::exit;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn help() -> String {
    format!(
        "code-graph {VERSION}\nPre-indexed code knowledge graph for coding agents - fast, compact, low-memory\n\n\
USAGE:\n  code-graph <command> [options]\n\n\
QUERY:\n  explore <query...>        Relevant symbols, verbatim source and call paths\n  search <query...>         Search symbol names and qualified names\n  node <name|file>          Symbol source, callers, callees (or numbered file read)\n  callers <name>            Reverse callers of a symbol\n  callees <name>            Forward call targets of a symbol\n  impact <name>             Depth-bounded reverse blast radius\n  affected <files...>       Test symbols impacted by changed files\n  files [prefix]            Browse indexed files\n  status                    Index health and counts\n\n\
BUILD:\n  init [path]               Create .code-graph/ and build the full index\n  index [path]              Rebuild the index deterministically from scratch\n  sync [path]               Incrementally update the index from changed files\n  uninit [path]             Remove .code-graph/\n\n\
SERVE:\n  serve --mcp               Run the MCP server over stdio\n  version                   Print version\n  telemetry                 Print telemetry/network statement\n\n\
OPTIONS:\n  -p, --path <path>         Repository path (default: walk up from cwd)\n  -f, --file <text>         Filter symbol definitions by file path substring\n  -l, --limit <n>           Cap results (0 = unlimited where supported)\n  -d, --depth <n>           BFS depth (default 3 for impact, 5 for affected)\n  -k, --kind <kind>         Symbol kind filter for search\n  -j, --json                Emit JSON\n  -q, --quiet               Quiet output (affected: paths only)\n      --stdin               Read changed files from stdin (affected)\n      --filter <glob>       Filter affected test paths by glob\n  -t, --threads <n>         Parser worker threads\n      --force               Accepted for compatibility; index always rebuilds\n  -h, --help                Show help\n"
    )
}

struct Args {
    parallel: Vec<String>,
    path: Option<String>,
    file: Option<String>,
    kind: Option<String>,
    limit: Option<usize>,
    depth: Option<usize>,
    threads: Option<usize>,
    filter: Option<String>,
    json: bool,
    quiet: bool,
    force: bool,
    stdin: bool,
    mcp: bool,
    help: bool,
}

fn parse_args(args: &[String]) -> Result<Args, String> {
    let mut out = Args {
        parallel: Vec::new(),
        path: None,
        file: None,
        kind: None,
        limit: None,
        depth: None,
        threads: None,
        filter: None,
        json: false,
        quiet: false,
        force: false,
        stdin: false,
        mcp: false,
        help: false,
    };
    let mut i = 0usize;
    let mut no_more_flags = false;
    while i < args.len() {
        let a = &args[i];
        if no_more_flags {
            out.parallel.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--" {
            no_more_flags = true;
            i += 1;
            continue;
        }
        let (flag, inline_val): (&str, Option<String>) = if a.starts_with("--") {
            if let Some((f, v)) = a.split_once('=') {
                (f, Some(v.to_string()))
            } else {
                (a.as_str(), None)
            }
        } else if a.len() == 2 && a.starts_with('-') && a != "-" {
            (a.as_str(), None)
        } else {
            out.parallel.push(a.clone());
            i += 1;
            continue;
        };
        let take_val = |i: &mut usize| -> Result<String, String> {
            if let Some(v) = inline_val.clone() {
                return Ok(v);
            }
            if *i + 1 >= args.len() {
                return Err(format!("option {flag} requires a value"));
            }
            *i += 1;
            Ok(args[*i].clone())
        };
        match flag {
            "-p" | "--path" => out.path = Some(take_val(&mut i)?),
            "-f" | "--file" => out.file = Some(take_val(&mut i)?),
            "-k" | "--kind" => out.kind = Some(take_val(&mut i)?),
            "-l" | "--limit" => {
                let v = take_val(&mut i)?;
                out.limit = Some(v.parse::<usize>().map_err(|_| format!("invalid limit: {v}"))?);
            }
            "-d" | "--depth" => {
                let v = take_val(&mut i)?;
                out.depth = Some(v.parse::<usize>().map_err(|_| format!("invalid depth: {v}"))?);
            }
            "-t" | "--threads" => {
                let v = take_val(&mut i)?;
                out.threads = Some(v.parse::<usize>().map_err(|_| format!("invalid threads: {v}"))?);
            }
            "--filter" => out.filter = Some(take_val(&mut i)?),
            "--color" => {
                let _ = take_val(&mut i)?;
            }
            "-j" | "--json" => out.json = true,
            "-q" | "--quiet" => out.quiet = true,
            "--force" => out.force = true,
            "--stdin" => out.stdin = true,
            "--mcp" => out.mcp = true,
            "-h" | "--help" => out.help = true,
            "-v" | "-V" | "--version" => {
                println!("code-graph {VERSION}");
                exit(0);
            }
            _ => return Err(format!("unknown option: {flag}")),
        }
        i += 1;
    }
    Ok(out)
}

fn resolve_repo_dir(args: &Args) -> Result<PathBuf, String> {
    let raw = args
        .path
        .clone()
        .or_else(|| args.parallel.first().cloned())
        .unwrap_or_else(|| ".".to_string());
    let p = PathBuf::from(&raw);
    let p = fs::canonicalize(&p).map_err(|e| format!("cannot access '{raw}': {e}"))?;
    if !p.is_dir() {
        return Err(format!("'{}' is not a directory", p.display()));
    }
    Ok(p)
}

fn cmd_index(root: &Path, increments: bool, args: &Args) -> Result<(), String> {
    let stats = if increments {
        index::sync(root, args.threads)
    } else {
        index::index_full(root, args.threads)
    }
    .map_err(|e| e.to_string())?;
    let verb = if increments { "Synced" } else { "Indexed" };
    println!(
        "{verb} {} files ({} skipped), {} symbols, {} edges in {}ms ({} parsed, {} reused, {} KB) in {}/{}",
        stats.files,
        stats.skipped,
        stats.symbols,
        stats.edges,
        stats.duration_ms,
        stats.parsed,
        stats.reused,
        stats.bytes / 1024,
        root.display(),
        index::INDEX_DIR
    );
    Ok(())
}

fn main() {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    if raw.is_empty() {
        println!("{}", help());
        return;
    }
    let mut raw = raw;
    if raw[0].starts_with('-') && !matches!(raw[0].as_str(), "-h" | "--help" | "-v" | "-V" | "--version") {
        let value_flags = [
            "-p", "--path", "-f", "--file", "-k", "--kind", "-l", "--limit", "-d", "--depth",
            "-t", "--threads", "--filter", "--color",
        ];
        let mut idx = 0usize;
        while idx < raw.len() {
            let a = raw[idx].clone();
            if a == "--" {
                idx += 1;
                break;
            }
            if a.starts_with('-') {
                if a.contains('=') {
                    idx += 1;
                } else if value_flags.contains(&a.as_str()) {
                    idx += 2;
                } else {
                    idx += 1;
                }
                continue;
            }
            break;
        }
        if idx < raw.len() {
            let cmd_tok = raw.remove(idx);
            raw.insert(0, cmd_tok);
        }
    }
    let cmd = raw[0].as_str();
    if matches!(cmd, "-h" | "--help" | "help") {
        println!("{}", help());
        return;
    }
    if matches!(cmd, "-v" | "-V" | "--version" | "version") {
        println!("code-graph {VERSION}");
        return;
    }
    if cmd == "telemetry" {
        println!("code-graph collects no telemetry, makes no network requests, and keeps every index local in .code-graph/.");
        return;
    }
    let args = match parse_args(&raw[1..]) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("error: {e}");
            exit(2);
        }
    };
    if args.help {
        println!("{}", help());
        return;
    }
    let result: Result<(), String> = match cmd {
        "init" => match resolve_repo_dir(&args) {
            Ok(root) => {
                if let Err(e) = fs::create_dir_all(root.join(index::INDEX_DIR)) {
                    Err(e.to_string())
                } else {
                    cmd_index(&root, false, &args)
                }
            }
            Err(e) => Err(e),
        },
        "index" => match resolve_repo_dir(&args) {
            Ok(root) => cmd_index(&root, false, &args),
            Err(e) => Err(e),
        },
        "sync" => match resolve_repo_dir(&args) {
            Ok(root) => cmd_index(&root, true, &args),
            Err(e) => Err(e),
        },
        "uninit" => match resolve_repo_dir(&args) {
            Ok(root) => match index::uninit(&root) {
                Ok(true) => {
                    println!("Removed {}/{}", root.display(), index::INDEX_DIR);
                    Ok(())
                }
                Ok(false) => {
                    println!("No index found in {}", root.display());
                    Ok(())
                }
                Err(e) => Err(e.to_string()),
            },
            Err(e) => Err(e),
        },
        "status" => match query::open_graph(args.path.as_deref().map(Path::new)) {
            Ok((root, g)) => {
                println!("{}", query::status(&g, &root, args.json));
                Ok(())
            }
            Err(e) => Err(e),
        },
        "search" => {
            let q = args.parallel.join(" ");
            if q.trim().is_empty() {
                Err("usage: code-graph search <query>".to_string())
            } else {
                match query::open_graph(args.path.as_deref().map(Path::new)) {
                    Ok((_root, g)) => {
                        let kind = match args.kind.as_deref() {
                            Some(k) => match kind_from_name(k) {
                                Some(kk) => Some(kk),
                                None => {
                                    eprintln!("error: unknown symbol kind '{k}'");
                                    exit(2);
                                }
                            },
                            None => None,
                        };
                        println!("{}", query::search(&g, &q, kind, args.limit.unwrap_or(50), args.json));
                        Ok(())
                    }
                    Err(e) => Err(e),
                }
            }
        }
        "node" => {
            let name = args.parallel.first().cloned().unwrap_or_default();
            if name.is_empty() {
                Err("usage: code-graph node <symbol|file>".to_string())
            } else {
                match query::open_graph(args.path.as_deref().map(Path::new)) {
                    Ok((root, g)) => match query::node(&g, &root, &name, args.file.as_deref(), args.json) {
                        Ok(out) => {
                            println!("{out}");
                            Ok(())
                        }
                        Err(e) => Err(e),
                    },
                    Err(e) => Err(e),
                }
            }
        }
        "callers" => {
            let name = args.parallel.first().cloned().unwrap_or_default();
            if name.is_empty() {
                Err("usage: code-graph callers <symbol>".to_string())
            } else {
                match query::open_graph(args.path.as_deref().map(Path::new)) {
                    Ok((_root, g)) => match query::callers(
                        &g,
                        &name,
                        args.file.as_deref(),
                        args.limit.unwrap_or(100),
                        args.json,
                    ) {
                        Ok(out) => {
                            println!("{out}");
                            Ok(())
                        }
                        Err(e) => Err(e),
                    },
                    Err(e) => Err(e),
                }
            }
        }
        "callees" => {
            let name = args.parallel.first().cloned().unwrap_or_default();
            if name.is_empty() {
                Err("usage: code-graph callees <symbol>".to_string())
            } else {
                match query::open_graph(args.path.as_deref().map(Path::new)) {
                    Ok((_root, g)) => match query::callees(
                        &g,
                        &name,
                        args.file.as_deref(),
                        args.limit.unwrap_or(100),
                        args.json,
                    ) {
                        Ok(out) => {
                            println!("{out}");
                            Ok(())
                        }
                        Err(e) => Err(e),
                    },
                    Err(e) => Err(e),
                }
            }
        }
        "impact" => {
            let name = args.parallel.first().cloned().unwrap_or_default();
            if name.is_empty() {
                Err("usage: code-graph impact <symbol>".to_string())
            } else {
                match query::open_graph(args.path.as_deref().map(Path::new)) {
                    Ok((_root, g)) => match query::impact(
                        &g,
                        &name,
                        args.depth.unwrap_or(3),
                        args.file.as_deref(),
                        args.limit.unwrap_or(200),
                        args.json,
                    ) {
                        Ok(out) => {
                            println!("{out}");
                            Ok(())
                        }
                        Err(e) => Err(e),
                    },
                    Err(e) => Err(e),
                }
            }
        }
        "affected" => {
            let mut changed = args.parallel.clone();
            if args.stdin {
                let mut s = String::new();
                if let Err(e) = io::stdin().read_to_string(&mut s) {
                    eprintln!("error: {e}");
                    exit(1);
                }
                for line in s.lines() {
                    let t = line.trim();
                    if !t.is_empty() {
                        changed.push(t.to_string());
                    }
                }
            }
            if changed.is_empty() {
                Err("usage: code-graph affected <files...> [--stdin]".to_string())
            } else {
                match query::open_graph(args.path.as_deref().map(Path::new)) {
                    Ok((root, g)) => match query::affected(
                        &g,
                        &root,
                        &changed,
                        args.depth.unwrap_or(5),
                        args.quiet,
                        args.json,
                        args.filter.as_deref(),
                    ) {
                        Ok(out) => {
                            if !args.quiet || !out.is_empty() {
                                println!("{out}");
                            }
                            Ok(())
                        }
                        Err(e) => Err(e),
                    },
                    Err(e) => Err(e),
                }
            }
        }
        "files" => {
            let prefix = args.parallel.first().map(|s| s.as_str());
            match query::open_graph(args.path.as_deref().map(Path::new)) {
                Ok((_root, g)) => {
                    println!(
                        "{}",
                        query::files(&g, prefix, args.limit.unwrap_or(200), args.json)
                    );
                    Ok(())
                }
                Err(e) => Err(e),
            }
        }
        "explore" => {
            let q = args.parallel.join(" ");
            if q.trim().is_empty() {
                Err("usage: code-graph explore <query...>".to_string())
            } else {
                match query::open_graph(args.path.as_deref().map(Path::new)) {
                    Ok((root, g)) => {
                        println!(
                            "{}",
                            query::explore(&g, &root, &q, args.limit.unwrap_or(8), args.json)
                        );
                        Ok(())
                    }
                    Err(e) => Err(e),
                }
            }
        }
        "serve" => {
            let p = args.path.as_deref().map(PathBuf::from);
            mcp::serve(p)
        }
        "githooks" | "install" | "uninstall" | "upgrade" | "ui" | "daemon" => Err(format!(
            "'{cmd}' is not implemented in code-graph; use the CLI or configure `code-graph serve --mcp` in your agent"
        )),
        other => Err(format!(
            "unknown command '{other}'; run `code-graph --help`"
        )),
    };
    if let Err(e) = result {
        eprintln!("error: {e}");
        exit(1);
    }
    let _ = Lang::Go;
}
