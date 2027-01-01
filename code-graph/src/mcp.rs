use crate::format::Graph;
use crate::json::{parse, Json};
use crate::query;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::time::SystemTime;

struct IndexState {
    root: PathBuf,
    graph: Graph,
    stamp: (u64, u64),
}

fn graph_stamp(path: &std::path::Path) -> (u64, u64) {
    match std::fs::metadata(path) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(0);
            (m.len(), mtime)
        }
        Err(_) => (0, 0),
    }
}

impl IndexState {
    fn open(start: Option<&std::path::Path>) -> Result<IndexState, String> {
        let (root, graph) = query::open_graph(start)?;
        let gp = root.join(".code-graph").join("graph.bin");
        let stamp = graph_stamp(&gp);
        Ok(IndexState { root, graph, stamp })
    }
    fn refresh(&mut self) -> Result<(), String> {
        let gp = self.root.join(".code-graph").join("graph.bin");
        let stamp = graph_stamp(&gp);
        if stamp != self.stamp {
            if let Ok((root, graph)) = query::open_graph(Some(&self.root)) {
                self.root = root;
                self.graph = graph;
                self.stamp = graph_stamp(&gp);
            }
        }
        Ok(())
    }
}

fn tool_defs() -> Json {
    let schema_obj = |props: Vec<(&str, Json)>, required: Vec<&str>| -> Json {
        Json::obj(vec![
            ("type", Json::Str("object".to_string())),
            ("properties", Json::Obj(props.into_iter().map(|(k, v)| (k.to_string(), v)).collect())),
            (
                "required",
                Json::Arr(required.into_iter().map(|s| Json::Str(s.to_string())).collect()),
            ),
        ])
    };
    let str_prop = |desc: &str| {
        Json::obj(vec![
            ("type", Json::Str("string".to_string())),
            ("description", Json::Str(desc.to_string())),
        ])
    };
    let int_prop = |desc: &str| {
        Json::obj(vec![
            ("type", Json::Str("integer".to_string())),
            ("description", Json::Str(desc.to_string())),
        ])
    };
    let tool = |name: &str, desc: &str, schema: Json| {
        Json::obj(vec![
            ("name", Json::Str(name.to_string())),
            ("description", Json::Str(desc.to_string())),
            ("inputSchema", schema),
        ])
    };
    Json::Arr(vec![
        tool(
            "codegraph_explore",
            "Explore an area of the codebase in one call: returns the most relevant symbols' verbatim source, signatures, callers, callees and call paths between them, ranked by graph relevance.",
            schema_obj(
                vec![
                    ("query", str_prop("Natural-language or symbol query")),
                    ("limit", int_prop("Maximum symbols to return (default 8)")),
                ],
                vec!["query"],
            ),
        ),
        tool(
            "codegraph_node",
            "Show a symbol's signature, verbatim source, callers and callees, or read a file with line numbers if the name is a file path.",
            schema_obj(
                vec![
                    ("name", str_prop("Symbol name (optionally qualified) or file path")),
                    ("file", str_prop("Only definitions in files whose path contains this text")),
                ],
                vec!["name"],
            ),
        ),
        tool(
            "codegraph_search",
            "Lexically search indexed symbol names and qualified names.",
            schema_obj(
                vec![
                    ("query", str_prop("Search text")),
                    ("kind", str_prop("Optional symbol kind filter, e.g. function, method, class, struct, interface, trait, enum, type, const, var, field, module, macro")),
                    ("limit", int_prop("Maximum results (default 20)")),
                ],
                vec!["query"],
            ),
        ),
        tool(
            "codegraph_callers",
            "List the callers of a symbol from the stored call graph.",
            schema_obj(
                vec![
                    ("name", str_prop("Symbol name")),
                    ("file", str_prop("Only definitions in files whose path contains this text")),
                    ("limit", int_prop("Maximum results (default 100)")),
                ],
                vec!["name"],
            ),
        ),
        tool(
            "codegraph_callees",
            "List the forward call targets of a symbol, including unresolved call names.",
            schema_obj(
                vec![
                    ("name", str_prop("Symbol name")),
                    ("file", str_prop("Only definitions in files whose path contains this text")),
                    ("limit", int_prop("Maximum results (default 100)")),
                ],
                vec!["name"],
            ),
        ),
        tool(
            "codegraph_impact",
            "Compute the reverse blast radius of a symbol up to a depth limit.",
            schema_obj(
                vec![
                    ("name", str_prop("Symbol name")),
                    ("depth", int_prop("Maximum caller depth (default 3)")),
                    ("file", str_prop("Only definitions in files whose path contains this text")),
                    ("limit", int_prop("Maximum affected symbols (default 200)")),
                ],
                vec!["name"],
            ),
        ),
        tool(
            "codegraph_files",
            "Browse the indexed file structure with language, symbol count and line count.",
            schema_obj(
                vec![
                    ("path", str_prop("Optional path prefix filter")),
                    ("limit", int_prop("Maximum files (default 200, 0 for all)")),
                ],
                vec![],
            ),
        ),
        tool(
            "codegraph_status",
            "Report index health, counts and language breakdown.",
            schema_obj(vec![], vec![]),
        ),
    ])
}

fn arg_str<'a>(args: Option<&'a Json>, key: &str) -> Option<&'a str> {
    args.and_then(|a| a.get(key)).and_then(|v| v.as_str())
}

fn arg_usize(args: Option<&Json>, key: &str, default: usize) -> usize {
    args.and_then(|a| a.get(key))
        .and_then(|v| v.as_usize())
        .unwrap_or(default)
}

fn call_tool(state: &mut IndexState, name: &str, args: Option<&Json>) -> Result<String, String> {
    state.refresh()?;
    let g = &state.graph;
    match name {
        "codegraph_explore" => {
            let q = arg_str(args, "query").ok_or("missing required argument: query")?;
            let limit = arg_usize(args, "limit", 8);
            Ok(query::explore(g, &state.root, q, limit, false))
        }
        "codegraph_node" => {
            let n = arg_str(args, "name").ok_or("missing required argument: name")?;
            query::node(g, &state.root, n, arg_str(args, "file"), false)
        }
        "codegraph_search" => {
            let q = arg_str(args, "query").ok_or("missing required argument: query")?;
            let kind = arg_str(args, "kind").and_then(crate::format::kind_from_name);
            let limit = arg_usize(args, "limit", 20);
            Ok(query::search(g, q, kind, limit, false))
        }
        "codegraph_callers" => {
            let n = arg_str(args, "name").ok_or("missing required argument: name")?;
            let limit = arg_usize(args, "limit", 100);
            query::callers(g, n, arg_str(args, "file"), limit, false)
        }
        "codegraph_callees" => {
            let n = arg_str(args, "name").ok_or("missing required argument: name")?;
            let limit = arg_usize(args, "limit", 100);
            query::callees(g, n, arg_str(args, "file"), limit, false)
        }
        "codegraph_impact" => {
            let n = arg_str(args, "name").ok_or("missing required argument: name")?;
            let depth = arg_usize(args, "depth", 3).clamp(1, 50);
            let limit = arg_usize(args, "limit", 200);
            query::impact(g, n, depth, arg_str(args, "file"), limit, false)
        }
        "codegraph_files" => {
            let limit = arg_usize(args, "limit", 200);
            Ok(query::files(g, arg_str(args, "path"), limit, false))
        }
        "codegraph_status" => Ok(query::status(g, &state.root, false)),
        _ => Err(format!("Unknown tool: {name}")),
    }
}

fn write_response(out: &mut impl Write, id: &Json, result: Result<Json, (i64, String)>) -> io::Result<()> {
    let resp = match result {
        Ok(r) => Json::obj(vec![
            ("jsonrpc", Json::Str("2.0".to_string())),
            ("id", id.clone()),
            ("result", r),
        ]),
        Err((code, msg)) => Json::obj(vec![
            ("jsonrpc", Json::Str("2.0".to_string())),
            ("id", id.clone()),
            (
                "error",
                Json::obj(vec![
                    ("code", Json::Num(code as f64)),
                    ("message", Json::Str(msg)),
                ]),
            ),
        ]),
    };
    writeln!(out, "{}", resp.stringify())?;
    out.flush()
}

pub fn serve(start_path: Option<PathBuf>) -> Result<(), String> {
    let mut state = IndexState::open(start_path.as_deref())?;
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req = match parse(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let id = Json::Null;
                let _ = write_response(&mut out, &id, Err((-32700, format!("Parse error: {e}"))));
                continue;
            }
        };
        let id_opt = req.get("id").cloned();
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let params = req.get("params");
        if id_opt.is_none() {
            // Notification: no response. Handle initialized/cancelled/etc silently.
            continue;
        }
        let id = id_opt.unwrap();
        let result: Result<Json, (i64, String)> = match method {
            "initialize" => {
                let proto = params
                    .and_then(|p| p.get("protocolVersion"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("2024-11-05")
                    .to_string();
                Ok(Json::obj(vec![
                    ("protocolVersion", Json::Str(proto)),
                    (
                        "capabilities",
                        Json::obj(vec![(
                            "tools",
                            Json::obj(vec![("listChanged", Json::Bool(false))]),
                        )]),
                    ),
                    (
                        "serverInfo",
                        Json::obj(vec![
                            ("name", Json::Str("code-graph".to_string())),
                            ("version", Json::Str(env!("CARGO_PKG_VERSION").to_string())),
                        ]),
                    ),
                    (
                        "instructions",
                        Json::Str(
                            "code-graph is a local pre-indexed code knowledge graph. Start with codegraph_explore; it answers most questions in one call.".to_string(),
                        ),
                    ),
                ]))
            }
            "ping" => Ok(Json::obj(vec![])),
            "tools/list" => Ok(Json::obj(vec![("tools", tool_defs())])),
            "tools/call" => {
                let name = params
                    .and_then(|p| p.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let args = params.and_then(|p| p.get("arguments"));
                match call_tool(&mut state, name, args) {
                    Ok(text) => Ok(Json::obj(vec![
                        (
                            "content",
                            Json::Arr(vec![Json::obj(vec![
                                ("type", Json::Str("text".to_string())),
                                ("text", Json::Str(text)),
                            ])]),
                        ),
                        ("isError", Json::Bool(false)),
                    ])),
                    Err(msg) => {
                        if msg.starts_with("Unknown tool") {
                            Err((-32602, msg))
                        } else {
                            Ok(Json::obj(vec![
                                (
                                    "content",
                                    Json::Arr(vec![Json::obj(vec![
                                        ("type", Json::Str("text".to_string())),
                                        ("text", Json::Str(msg)),
                                    ])]),
                                ),
                                ("isError", Json::Bool(true)),
                            ]))
                        }
                    }
                }
            }
            "resources/list" => Ok(Json::obj(vec![("resources", Json::Arr(vec![]))])),
            "prompts/list" => Ok(Json::obj(vec![("prompts", Json::Arr(vec![]))])),
            _ => Err((-32601, format!("Method not found: {method}"))),
        };
        if let Err(e) = write_response(&mut out, &id, result) {
            if e.kind() == io::ErrorKind::BrokenPipe {
                break;
            }
            return Err(e.to_string());
        }
    }
    Ok(())
}
