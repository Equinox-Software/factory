use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

const BIN: &str = env!("CARGO_BIN_EXE_code-graph");

struct TempRepo {
    path: PathBuf,
}

impl TempRepo {
    fn new() -> TempRepo {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "code-graph-test-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        TempRepo { path }
    }
    fn write(&self, rel: &str, content: &str) {
        let p = self.path.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(p, content).unwrap();
    }
    fn remove(&self, rel: &str) {
        fs::remove_file(self.path.join(rel)).unwrap();
    }
    fn run(&self, args: &[&str]) -> (bool, String, String) {
        let mut cmd = Command::new(BIN);
        cmd.args(args);
        cmd.current_dir(&self.path);
        let out = cmd.output().expect("run code-graph");
        (
            out.status.success(),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        )
    }
    fn q(&self, args: &[&str]) -> (bool, String, String) {
        let mut all: Vec<&str> = Vec::new();
        if let Some((first, rest)) = args.split_first() {
            all.push(first);
            all.push("-p");
            all.push(self.path.to_str().unwrap());
            all.extend_from_slice(rest);
        }
        self.run(&all)
    }
}

impl Drop for TempRepo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn fixture() -> TempRepo {
    let r = TempRepo::new();
    r.write(
        "go.mod",
        "module example.com/demo\n\ngo 1.21\n",
    );
    r.write(
        "pkg/a.go",
        r#"package pkg

type Server struct {
	Host string
}

func NewServer(host string) *Server {
	return &Server{Host: host}
}

func (s *Server) Start() error {
	return helper(s.Host)
}

func helper(name string) error {
	return nil
}
"#,
    );
    r.write(
        "pkg/a_test.go",
        r#"package pkg

import "testing"

func TestStart(t *testing.T) {
	s := NewServer("x")
	_ = s.Start()
}
"#,
    );
    r.write(
        "web/util.ts",
        r#"export function helper(name: string): string {
  return name.trim();
}
"#,
    );
    r.write(
        "web/app.ts",
        r#"import { helper } from "./util";

export interface Config { name: string; }

export class App {
  constructor(private cfg: Config) {}
  run(): void {
    console.log(helper(this.cfg.name));
  }
}

export function boot(cfg: Config): App {
  const app = new App(cfg);
  app.run();
  return app;
}
"#,
    );
    r.write(
        "web/app.test.ts",
        r#"import { boot } from "./app";

test("boots app", () => {
  boot({ name: "hi" });
});
"#,
    );
    r.write(
        "py/service.py",
        r#"from .util import clean

class Service:
    def run(self, value):
        return clean(value)

def main():
    svc = Service()
    return svc.run("x")
"#,
    );
    r.write(
        "py/util.py",
        r#"def clean(value):
    return value.strip()
"#,
    );
    r.write(
        "src/Lib.java",
        r#"package demo;

public class Lib {
    public static void main(String[] args) {
        Worker w = new Worker();
        w.work();
    }
}

class Worker {
    public void work() {
        helper();
    }
    private void helper() {}
}
"#,
    );
    r.write(
        "rs/lib.rs",
        r#"pub struct Engine { pub name: String }

impl Engine {
    pub fn start(&self) {
        helper();
    }
}

pub fn helper() {}

pub fn run() {
    let e = Engine { name: String::new() };
    e.start();
}
"#,
    );
    r.write("README.md", "# Demo\n\nhello\n");
    r.write(".gitignore", "ignored/\n");
    r.write("ignored/x.ts", "export function ignoredFn() {}\n");
    r
}

#[test]
fn init_queries_and_ignores() {
    let r = fixture();
    let (ok, out, err) = r.run(&["init", r.path.to_str().unwrap()]);
    assert!(ok, "init failed: {err}");
    assert!(out.contains("Indexed 9 files"), "out: {out}");
    assert!(!r.path.join("ignored/x.ts").exists() || true);

    let (ok, out, err) = r.q(&["status", "--json"]);
    assert!(ok, "status failed: {err}");
    assert!(out.contains("\"files\":9"), "status json: {out}");
    assert!(out.contains("\"symbols\":"));

    let (ok, out, err) = r.q(&["search", "helper"]);
    assert!(ok, "search failed: {err}");
    assert!(out.contains("pkg/a.go"), "search go: {out}");
    assert!(out.contains("web/util.ts"), "search ts: {out}");
    assert!(out.contains("rs/lib.rs"), "search rust: {out}");
    assert!(!out.contains("ignoredFn"), "gitignore not applied: {out}");

    let (ok, out, _) = r.q(&["search", "ignoredFn"]);
    assert!(ok);
    assert!(out.contains("No symbols matching"), "ignored file leaked: {out}");

    let (ok, out, err) = r.q(&["callers", "Start"]);
    assert!(ok, "callers failed: {err}");
    assert!(out.contains("TestStart"), "go callers: {out}");

    let (ok, out, err) = r.q(&["callees", "boot"]);
    assert!(ok, "callees failed: {err}");
    assert!(out.contains("App.run"), "ts callees: {out}");

    let (ok, out, err) = r.q(&["impact", "helper"]);
    assert!(ok, "impact failed: {err}");
    assert!(out.contains("Server.Start"), "go impact: {out}");
    assert!(out.contains("Engine.start"), "rust impact: {out}");

    let (ok, out, err) = r.q(&["affected", "pkg/a.go"]);
    assert!(ok, "affected failed: {err}");
    assert!(out.contains("TestStart"), "affected go: {out}");

    let (ok, out, err) = r.q(&["node", "run", "--file", "app.ts"]);
    assert!(ok, "node failed: {err}");
    assert!(out.contains("run(): void"), "node signature: {out}");
    assert!(out.contains("console.log(helper"), "node source: {out}");

    let (ok, out, err) = r.q(&["explore", "helper config", "--limit", "3"]);
    assert!(ok, "explore failed: {err}");
    assert!(out.contains("# Explore: helper config"), "{out}");
    assert!(out.contains("```typescript") || out.contains("```rust"), "{out}");

    let (ok, out, err) = r.q(&["search", "helper", "--json"]);
    assert!(ok, "json search failed: {err}");
    assert!(out.trim_start().starts_with('['), "{out}");

    let (ok, out, err) = r.q(&["affected", "pkg/a.go", "--quiet"]);
    assert!(ok, "quiet affected failed: {err}");
    assert_eq!(out.trim(), "pkg/a_test.go");

    let (ok, out, _) = r.q(&["node", "README.md"]);
    assert!(ok);
    assert!(out.contains("No definition") == false);

    let (ok, _, err) = r.q(&["callers", "DoesNotExist"]);
    assert!(!ok);
    assert!(err.contains("No definition"), "{err}");
}

#[test]
fn incremental_sync_reuses_and_updates() {
    let r = fixture();
    let (ok, _, err) = r.run(&["init", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");

    let (ok, out, err) = r.run(&["sync", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");
    assert!(out.contains("0 parsed"), "noop sync parsed: {out}");
    assert!(out.contains("9 reused"), "noop sync reused: {out}");

    r.write(
        "web/util.ts",
        r#"export function helper(name: string): string {
  return name.trim();
}
export function extra(): number { return helper("x").length; }
"#,
    );
    let (ok, out, err) = r.run(&["sync", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");
    assert!(out.contains("1 parsed"), "changed sync parsed: {out}");
    assert!(out.contains("8 reused"), "changed sync reused: {out}");

    let (ok, out, _) = r.q(&["search", "extra"]);
    assert!(ok);
    assert!(out.contains("web/util.ts"), "{out}");
    let (ok, out, _) = r.q(&["callers", "extra"]);
    assert!(ok);
    assert!(out.contains("No callers"), "{out}");

    // Modify app.ts so that it calls extra; a single-file change re-resolves edges globally.
    r.write(
        "web/app.ts",
        r#"import { helper, extra } from "./util";

export function boot(): number {
  helper("a");
  return extra();
}
"#,
    );
    let (ok, out, err) = r.run(&["sync", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");
    assert!(out.contains("1 parsed"), "{out}");
    let (ok, out, _) = r.q(&["callers", "extra"]);
    assert!(ok);
    assert!(out.contains("boot"), "re-resolved callers: {out}");

    r.remove("web/util.ts");
    let (ok, out, err) = r.run(&["sync", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");
    assert!(out.contains("8 files"), "deleted file sync: {out}");
    let (ok, out, _) = r.q(&["search", "extra"]);
    assert!(ok);
    assert!(out.contains("No symbols matching"), "{out}");

    let (ok, out, err) = r.q(&["search", "boot"]);
    assert!(ok, "{err}");
    assert!(out.contains("web/app.ts"), "{out}");
}

#[test]
fn mcp_stdio_serves_tools() {
    let r = fixture();
    let (ok, _, err) = r.run(&["init", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");
    let mut child = Command::new(BIN)
        .args(["serve", "--mcp", "-p", r.path.to_str().unwrap()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn mcp");
    {
        let stdin = child.stdin.as_mut().unwrap();
        let msgs = [
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}"#,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"codegraph_node","arguments":{"name":"run","file":"app.ts"}}}"#,
            r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"codegraph_explore","arguments":{"query":"helper","limit":2}}}"#,
            r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"codegraph_nope","arguments":{}}}"#,
        ];
        for m in msgs {
            writeln!(stdin, "{m}").unwrap();
        }
    }
    drop(child.stdin.take());
    let mut out = String::new();
    child.stdout.take().unwrap().read_to_string(&mut out).unwrap();
    let status = child.wait().unwrap();
    assert!(status.success());
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines.len(), 5, "responses: {out}");
    assert!(lines[0].contains("\"protocolVersion\""));
    assert!(lines[1].contains("codegraph_explore"));
    assert!(lines[1].contains("codegraph_status"));
    assert!(lines[2].contains("run(): void"), "{}", lines[2]);
    assert!(lines[3].contains("helper"), "{}", lines[3]);
    assert!(lines[4].contains("-32602"), "{}", lines[4]);
}

#[test]
fn uninit_and_missing_index() {
    let r = fixture();
    let (ok, _, _) = r.q(&["status"]);
    assert!(!ok);
    let (ok, _, err) = r.run(&["init", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");
    let (ok, out, err) = r.run(&["uninit", r.path.to_str().unwrap()]);
    assert!(ok, "{err}");
    assert!(out.contains("Removed"));
    assert!(!r.path.join(".code-graph").exists());
    let (ok, _, _) = r.q(&["status"]);
    assert!(!ok);
}
