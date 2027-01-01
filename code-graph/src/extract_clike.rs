use crate::extract::{build_mates, is_call_keyword, qualifier_chain, sig_slice};
use crate::format::Lang;
use crate::lexer::{TokKind, Token};
use crate::record::*;

struct Scope {
    end_tok: usize,
    sym: Option<u32>,
    owner: Option<String>,
    is_type: bool,
    is_struct_body: bool,
}

struct Walker<'a> {
    src: &'a str,
    lang: Lang,
    toks: Vec<Token<'a>>,
    mate: Vec<usize>,
    out: ExtractedFile,
    stack: Vec<Scope>,
    i: usize,
}

pub fn extract_clike(src: &str, lang: Lang, toks: Vec<Token>) -> ExtractedFile {
    let mate = build_mates(&toks);
    let mut w = Walker {
        src,
        lang,
        toks,
        mate,
        out: ExtractedFile {
            lang: lang as u8,
            ..Default::default()
        },
        stack: Vec::new(),
        i: 0,
    };
    w.prescan();
    w.run();
    w.out
}

impl<'a> Walker<'a> {
    fn n(&self) -> usize {
        self.toks.len()
    }

    fn tok(&self, i: usize) -> Token<'a> {
        self.toks[i]
    }

    fn current_sym(&self) -> u32 {
        for s in self.stack.iter().rev() {
            if let Some(id) = s.sym {
                return id;
            }
        }
        SRC_FILE
    }

    fn current_owner(&self) -> String {
        for s in self.stack.iter().rev() {
            if let Some(o) = &s.owner {
                return o.clone();
            }
        }
        String::new()
    }

    fn in_type_body(&self) -> bool {
        self.stack.last().map(|s| s.is_type).unwrap_or(false)
    }

    fn top_is_struct_body(&self) -> bool {
        self.stack.last().map(|s| s.is_struct_body).unwrap_or(false)
    }

    fn push_scope(
        &mut self,
        end_tok: usize,
        sym: Option<u32>,
        owner: Option<String>,
        is_type: bool,
        is_struct_body: bool,
    ) {
        self.stack.push(Scope {
            end_tok,
            sym,
            owner,
            is_type,
            is_struct_body,
        });
    }

    fn add_sym(
        &mut self,
        name: &str,
        qual: String,
        kind: u8,
        line: u32,
        end_line: u32,
        sig: String,
    ) -> u32 {
        let id = self.out.symbols.len() as u32;
        self.out.symbols.push(ExtractedSymbol {
            name: name.to_string(),
            qual,
            kind,
            line,
            end_line,
            signature: sig,
        });
        id
    }

    fn is_line_start(&self, i: usize) -> bool {
        if i == 0 {
            return true;
        }
        let prev = self.tok(i - 1);
        let t = self.tok(i);
        prev.line < t.line || prev.is(";") || prev.is("{") || prev.is("}")
    }

    fn advance_line(&mut self, from: usize) -> usize {
        let line = self.tok(from).line;
        let mut k = from + 1;
        while k < self.n() && self.tok(k).line == line && !self.tok(k).is("}") {
            k += 1;
        }
        k
    }

    fn find_stmt_end(&self, from: usize) -> usize {
        let n = self.n();
        let mut j = from;
        let mut paren = 0i32;
        while j < n {
            let t = self.tok(j);
            if t.is("(") || t.is("[") {
                paren += 1;
            } else if t.is(")") || t.is("]") {
                paren -= 1;
            } else if t.is("{") {
                if self.mate[j] != crate::format::NONE as usize {
                    j = self.mate[j] + 1;
                    continue;
                }
            } else if paren <= 0 && t.is(";") {
                return j;
            } else if paren <= 0 && j > from && t.line > self.tok(j - 1).line {
                let prev = self.tok(j - 1);
                if !(prev.is(",") || prev.is("=") || prev.is("+") || prev.is("-") || prev.is("(") || prev.is("[") || prev.is("&&") || prev.is("||")) {
                    return j - 1;
                }
            }
            j += 1;
        }
        n.saturating_sub(1)
    }

    fn run(&mut self) {
        while self.i < self.n() {
            while let Some(top) = self.stack.last() {
                if top.end_tok == self.i {
                    self.stack.pop();
                } else {
                    break;
                }
            }
            if self.try_decl() {
                continue;
            }
            self.generic_token();
            self.i += 1;
        }
    }

    fn generic_token(&mut self) {
        let i = self.i;
        let t = self.tok(i);
        if t.is("{") {
            if self.mate[i] != crate::format::NONE as usize {
                let close = self.mate[i];
                self.push_scope(close, None, None, false, false);
            }
            return;
        }
        if t.is_ident()
            && !is_call_keyword(t.text)
            && i + 1 < self.n()
            && self.tok(i + 1).is("(")
        {
            let qual = qualifier_chain(&self.toks, i);
            let src = self.current_sym();
            self.out.calls.push(ExtractedCall {
                name: t.text.to_string(),
                qual,
                line: t.line,
                src,
            });
        }
    }

    fn try_decl(&mut self) -> bool {
        match self.lang {
            Lang::Go => self.try_go(),
            Lang::Rust => self.try_rust(),
            Lang::Ts | Lang::Tsx | Lang::Js => self.try_ts(),
            _ => self.try_cfamily(),
        }
    }

    // ---------------------------------------------------------------- Go
    fn parse_go_import(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let mut j = i + 1;
        if j >= n {
            self.i += 1;
            return true;
        }
        if self.tok(j).is("(") {
            let close = self.mate[j];
            let mut k = j + 1;
            while k < close && k < n {
                if self.tok(k).kind == TokKind::String {
                    let module = self.tok(k).text.to_string();
                    let mut alias = String::new();
                    if k > j + 1 && self.tok(k - 1).line == self.tok(k).line {
                        if self.tok(k - 1).is_ident() {
                            alias = self.tok(k - 1).text.to_string();
                        }
                    }
                    if alias.is_empty() {
                        alias = module.rsplit('/').next().unwrap_or(&module).to_string();
                    }
                    self.out.imports.push(Import {
                        alias,
                        module,
                        symbol: String::new(),
                    });
                }
                k += 1;
            }
            self.i = if close < n { close + 1 } else { n };
            return true;
        }
        let mut alias = String::new();
        if self.tok(j).is_ident() && j + 1 < n && self.tok(j + 1).kind == TokKind::String {
            alias = self.tok(j).text.to_string();
            j += 1;
        } else if self.tok(j).is(".") && j + 1 < n {
            j += 1;
        }
        if j < n && self.tok(j).kind == TokKind::String {
            let module = self.tok(j).text.to_string();
            if alias.is_empty() {
                alias = module.rsplit('/').next().unwrap_or(&module).to_string();
            }
            self.out.imports.push(Import {
                alias,
                module,
                symbol: String::new(),
            });
            self.i = j + 1;
        } else {
            self.i = i + 1;
        }
        true
    }

    fn parse_go_func(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let mut j = i + 1;
        let mut qual = String::new();
        if j < n && self.tok(j).is("(") {
            let close = self.mate[j];
            let mut last: Option<&str> = None;
            for k in j + 1..close.min(n) {
                if self.tok(k).is_ident() {
                    last = Some(self.tok(k).text);
                }
            }
            if let Some(x) = last {
                qual = x.to_string();
            }
            j = if close < n { close + 1 } else { n };
        }
        if j >= n || !self.tok(j).is_ident() {
            return false;
        }
        let name = self.tok(j).text.to_string();
        let name_idx = j;
        let paren_idx = j + 1;
        if paren_idx >= n || !self.tok(paren_idx).is("(") {
            return false;
        }
        let pclose = if self.mate[paren_idx] != crate::format::NONE as usize {
            self.mate[paren_idx]
        } else {
            n - 1
        };
        let mut k = pclose + 1;
        while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
            k += 1;
        }
        if k >= n {
            return false;
        }
        let line = self.tok(i).line;
        let sig = sig_slice(self.src, &self.toks, i, k);
        if self.tok(k).is("{") {
            let close = self.mate[k];
            let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
            let end_line = self.tok(end_tok).line;
            let sid = self.add_sym(
                &name,
                qual.clone(),
                if qual.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
                line,
                end_line,
                sig,
            );
            self.push_scope(end_tok, Some(sid), None, false, false);
            self.i = k + 1;
            return true;
        }
        let _ = name_idx;
        self.add_sym(&name, qual.clone(), SYM_FUNCTION, line, self.tok(k).line, sig);
        self.i = k + 1;
        true
    }

    fn parse_go_type(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        if i + 1 >= n || !self.tok(i + 1).is_ident() {
            return false;
        }
        let name = self.tok(i + 1).text.to_string();
        let line = self.tok(i).line;
        let mut k = i + 2;
        if k < n && self.tok(k).is("=") {
            k += 1;
        }
        let is_struct = k < n && self.tok(k).is("struct");
        let is_iface = k < n && self.tok(k).is("interface");
        if is_struct || is_iface {
            while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
                k += 1;
            }
            if k < n && self.tok(k).is("{") {
                let close = self.mate[k];
                let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
                let end_line = self.tok(end_tok).line;
                let sig = sig_slice(self.src, &self.toks, i, k);
                let sid = self.add_sym(
                    &name,
                    String::new(),
                    if is_struct { SYM_STRUCT } else { SYM_INTERFACE },
                    line,
                    end_line,
                    sig,
                );
                self.push_scope(end_tok, Some(sid), Some(name), true, is_struct);
                self.i = k + 1;
                return true;
            }
        }
        let end = self.find_stmt_end(i + 2);
        let end_line = self.tok(end).line;
        let sig = sig_slice(self.src, &self.toks, i, end + 1);
        self.add_sym(&name, String::new(), SYM_TYPE, line, end_line, sig);
        self.i = end + 1;
        true
    }

    fn parse_go_var(&mut self, kind: u8) -> bool {
        let i = self.i;
        let n = self.n();
        if i + 1 >= n {
            return false;
        }
        if self.tok(i + 1).is("(") {
            let close = self.mate[i + 1];
            let mut k = i + 2;
            while k < close.min(n) {
                let t = self.tok(k);
                if (k == i + 2 || self.tok(k - 1).line < t.line || self.tok(k - 1).is(";"))
                    && t.is_ident()
                    && !is_call_keyword(t.text)
                    && !t.is("_")
                {
                    self.add_sym(
                        t.text,
                        String::new(),
                        kind,
                        t.line,
                        t.line,
                        sig_slice(self.src, &self.toks, k, (k + 1).min(n)),
                    );
                }
                k += 1;
            }
            self.i = if close < n { close + 1 } else { n };
            return true;
        }
        if self.tok(i + 1).is_ident() {
            let name = self.tok(i + 1).text.to_string();
            let line = self.tok(i).line;
            let end = self.advance_line(i);
            self.add_sym(
                &name,
                String::new(),
                kind,
                line,
                line,
                sig_slice(self.src, &self.toks, i, end),
            );
            self.i = end + 1;
            return true;
        }
        false
    }

    fn try_go(&mut self) -> bool {
        let i = self.i;
        let t = self.tok(i);
        if !t.is_ident() {
            return false;
        }
        if t.is("package") && self.stack.is_empty() && i + 1 < self.n() && self.tok(i + 1).is_ident() {
            self.out.package = self.tok(i + 1).text.to_string();
            self.i += 2;
            return true;
        }
        if t.is("import") && self.stack.is_empty() {
            return self.parse_go_import();
        }
        if t.is("func") {
            return self.parse_go_func();
        }
        if t.is("type") && self.stack.is_empty() {
            return self.parse_go_type();
        }
        if (t.is("const") || t.is("var")) && self.stack.is_empty() {
            let kind = if t.is("const") { SYM_CONST } else { SYM_VAR };
            return self.parse_go_var(kind);
        }
        if self.stack.last().map(|s| s.is_type).unwrap_or(false) && self.is_line_start(i) {
            let owner = self.current_owner();
            if self.top_is_struct_body() {
                if t.is("}") || t.is(";") {
                    return false;
                }
                if !is_call_keyword(t.text) && i + 1 < self.n() {
                    // Go struct field: `Name Type` or embedded type.
                    let next = self.tok(i + 1);
                    if !next.is("(") {
                        let end = self.advance_line(i);
                        self.add_sym(
                            t.text,
                            owner,
                            SYM_FIELD,
                            t.line,
                            t.line,
                            sig_slice(self.src, &self.toks, i, end),
                        );
                        self.i = i + 1;
                        return true;
                    }
                }
            } else if !is_call_keyword(t.text) && i + 1 < self.n() && self.tok(i + 1).is("(") {
                // interface method
                let pclose = if self.mate[i + 1] != crate::format::NONE as usize {
                    self.mate[i + 1]
                } else {
                    i + 1
                };
                let end = self.advance_line(i);
                let line = t.line;
                let name = t.text.to_string();
                let sig = sig_slice(self.src, &self.toks, i, end);
                self.add_sym(
                    &name,
                    owner,
                    SYM_METHOD,
                    line,
                    self.tok(pclose.min(self.n() - 1)).line,
                    sig,
                );
                let mut k = end;
                if k < self.n() && self.tok(k).is("}") {
                    // leave the closing brace for scope pop
                } else {
                    k = k.min(self.n());
                }
                self.i = k;
                return true;
            }
        }
        false
    }

    // -------------------------------------------------------------- Rust
    fn parse_rust_fn(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        if i + 1 >= n || !self.tok(i + 1).is_ident() {
            return false;
        }
        let name = self.tok(i + 1).text.to_string();
        let paren_idx = i + 2;
        if paren_idx >= n || !self.tok(paren_idx).is("(") {
            return false;
        }
        let pclose = if self.mate[paren_idx] != crate::format::NONE as usize {
            self.mate[paren_idx]
        } else {
            n - 1
        };
        let mut k = pclose + 1;
        while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
            k += 1;
        }
        if k >= n {
            return false;
        }
        let owner = self.current_owner();
        let line = self.tok(i).line;
        let sig = sig_slice(self.src, &self.toks, i, k);
        if self.tok(k).is("{") {
            let close = self.mate[k];
            let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
            let end_line = self.tok(end_tok).line;
            let sid = self.add_sym(
                &name,
                owner.clone(),
                if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
                line,
                end_line,
                sig,
            );
            self.push_scope(end_tok, Some(sid), None, false, false);
            self.i = k + 1;
            return true;
        }
        self.add_sym(
            &name,
            owner.clone(),
            if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
            line,
            self.tok(k).line,
            sig,
        );
        self.i = k + 1;
        true
    }

    fn try_rust(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let t = self.tok(i);
        if !t.is_ident() {
            return false;
        }
        if t.is("fn") {
            return self.parse_rust_fn();
        }
        if matches!(t.text, "struct" | "enum" | "trait" | "union") {
            if i + 1 >= n || !self.tok(i + 1).is_ident() {
                return false;
            }
            let name = self.tok(i + 1).text.to_string();
            let kind = match t.text {
                "struct" | "union" => SYM_STRUCT,
                "enum" => SYM_ENUM,
                _ => SYM_TRAIT,
            };
            let line = t.line;
            let mut k = i + 2;
            while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") && !self.tok(k).is("(") {
                k += 1;
            }
            if k < n && self.tok(k).is("(") {
                while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
                    k += 1;
                }
            }
            if k < n && self.tok(k).is("{") {
                let close = self.mate[k];
                let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
                let end_line = self.tok(end_tok).line;
                let sig = sig_slice(self.src, &self.toks, i, k);
                let sid = self.add_sym(&name, String::new(), kind, line, end_line, sig);
                if t.text == "enum" {
                    self.i = end_tok + 1;
                } else {
                    let struct_body = t.text == "struct" || t.text == "union";
                    self.push_scope(end_tok, Some(sid), Some(name), false, struct_body);
                    self.i = k + 1;
                }
                return true;
            }
            let end = self.find_stmt_end(k);
            let sig = sig_slice(self.src, &self.toks, i, end + 1);
            self.add_sym(&name, String::new(), kind, line, self.tok(end).line, sig);
            self.i = end + 1;
            return true;
        }
        if t.is("impl") {
            let mut k = i + 1;
            while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
                k += 1;
            }
            if k >= n || !self.tok(k).is("{") {
                return false;
            }
            let close = self.mate[k];
            let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
            let mut owner = String::new();
            let mut last_ident: Option<String> = None;
            let mut m = i + 1;
            while m < k {
                let u = self.tok(m);
                if u.is("for") {
                    last_ident = None;
                    m += 1;
                    continue;
                }
                if u.is("where") {
                    m += 1;
                    continue;
                }
                if u.is("<") {
                    let mut depth = 1i32;
                    m += 1;
                    while m < k && depth > 0 {
                        if self.tok(m).is("<") {
                            depth += 1;
                        } else if self.tok(m).is(">") {
                            depth -= 1;
                        }
                        m += 1;
                    }
                    continue;
                }
                if u.is_ident() && !matches!(u.text, "mut" | "dyn" | "const" | "unsafe" | "impl" | "where") {
                    last_ident = Some(u.text.to_string());
                }
                m += 1;
            }
            if let Some(o) = last_ident {
                owner = o;
            }
            self.push_scope(end_tok, None, Some(owner), false, false);
            self.i = k + 1;
            return true;
        }
        if t.is("mod") {
            if i + 1 < n && self.tok(i + 1).is_ident() {
                let name = self.tok(i + 1).text.to_string();
                let line = t.line;
                let mut k = i + 2;
                if k < n && self.tok(k).is(";") {
                    self.add_sym(&name, String::new(), SYM_MODULE, line, line, format!("mod {name}"));
                    self.i = k + 1;
                    return true;
                }
                while k < n && !self.tok(k).is("{") {
                    k += 1;
                }
                if k < n && self.tok(k).is("{") {
                    let close = self.mate[k];
                    let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
                    self.add_sym(
                        &name,
                        String::new(),
                        SYM_MODULE,
                        line,
                        self.tok(end_tok).line,
                        format!("mod {name}"),
                    );
                    self.push_scope(end_tok, None, None, false, false);
                    self.i = k + 1;
                    return true;
                }
            }
            return false;
        }
        if t.is("type") && self.current_sym() == SRC_FILE {
            if i + 1 < n && self.tok(i + 1).is_ident() {
                let name = self.tok(i + 1).text.to_string();
                let end = self.find_stmt_end(i + 2);
                let sig = sig_slice(self.src, &self.toks, i, end + 1);
                self.add_sym(&name, self.current_owner(), SYM_TYPE, t.line, self.tok(end).line, sig);
                self.i = end + 1;
                return true;
            }
        }
        if (t.is("const") || t.is("static")) && self.current_sym() == SRC_FILE {
            let mut j = i + 1;
            if j < n && self.tok(j).is("mut") {
                j += 1;
            }
            if j < n && self.tok(j).is("fn") {
                return false;
            }
            if j < n && self.tok(j).is_ident() {
                let name = self.tok(j).text.to_string();
                let line = t.line;
                let end = self.find_stmt_end(j);
                let sig = sig_slice(self.src, &self.toks, i, (j + 1).min(n));
                self.add_sym(
                    &name,
                    self.current_owner(),
                    if t.is("const") { SYM_CONST } else { SYM_VAR },
                    line,
                    self.tok(end).line,
                    sig,
                );
                self.i = end + 1;
                return true;
            }
        }
        if t.is("use") {
            let end = self.find_stmt_end(i + 1);
            let module = sig_slice(self.src, &self.toks, i + 1, end);
            let mut alias = String::new();
            if end > i + 1 && self.tok(end).is_ident() {
                alias = self.tok(end).text.to_string();
            }
            if let Some(pos) = module.rfind(" as ") {
                alias = module[pos + 4..].trim().trim_end_matches(';').to_string();
            }
            if alias.is_empty() {
                alias = module
                    .trim_end_matches(';')
                    .rsplit("::")
                    .next()
                    .unwrap_or(&module)
                    .trim_matches(|c: char| !c.is_alphanumeric() && c != '_')
                    .to_string();
            }
            self.out.imports.push(Import {
                alias,
                module,
                symbol: String::new(),
            });
            self.i = end + 1;
            return true;
        }
        if t.is("macro_rules") {
            let mut j = i + 1;
            if j < n && self.tok(j).is("!") {
                j += 1;
            }
            if j < n && self.tok(j).is_ident() {
                let name = self.tok(j).text.to_string();
                let mut k = j + 1;
                while k < n && !self.tok(k).is("{") && !self.tok(k).is("(") {
                    k += 1;
                }
                if k < n {
                    let close = if self.mate[k] != crate::format::NONE as usize {
                        self.mate[k]
                    } else {
                        n - 1
                    };
                    self.add_sym(
                        &name,
                        String::new(),
                        SYM_MACRO,
                        t.line,
                        self.tok(close).line,
                        format!("macro_rules! {name}"),
                    );
                    self.i = close + 1;
                    return true;
                }
            }
        }
        if self.top_is_struct_body() && self.is_line_start(i) && self.tok(i).is_ident() {
            if i + 1 < n && self.tok(i + 1).is(":") {
                let owner = self.current_owner();
                let name = self.tok(i).text.to_string();
                let line = t.line;
                let end = self.advance_line(i);
                self.add_sym(
                    &name,
                    owner,
                    SYM_FIELD,
                    line,
                    line,
                    sig_slice(self.src, &self.toks, i, end),
                );
                self.i = end;
                return true;
            }
        }
        false
    }

    // ---------------------------------------------------------- TS/JS/TSX
    fn scan_js_imports(&mut self) {
        let n = self.n();
        let mut i = 0usize;
        while i < n {
            let t = self.tok(i);
            if t.is("import") && !(i > 0 && self.tok(i - 1).is(".")) {
                let mut j = i + 1;
                if j < n && self.tok(j).is("(") {
                    i += 1;
                    continue;
                }
                let mut locals: Vec<(String, String)> = Vec::new();
                let mut module = String::new();
                while j < n {
                    let u = self.tok(j);
                    if u.is("from") {
                        if j + 1 < n && self.tok(j + 1).kind == TokKind::String {
                            module = self.tok(j + 1).text.to_string();
                            j += 2;
                            break;
                        }
                    }
                    if u.kind == TokKind::String && locals.is_empty() && module.is_empty() {
                        module = u.text.to_string();
                        j += 1;
                        break;
                    }
                    if u.is("*") && j + 2 < n && self.tok(j + 1).is("as") && self.tok(j + 2).is_ident() {
                        locals.push((self.tok(j + 2).text.to_string(), "*".to_string()));
                        j += 3;
                        continue;
                    }
                    if u.is("{") {
                        let close = self.mate[j];
                        let mut k = j + 1;
                        while k < close && k < n {
                            let v = self.tok(k);
                            if v.is_ident() && !v.is("type") && !v.is("as") {
                                let orig = v.text.to_string();
                                let mut alias = orig.clone();
                                k += 1;
                                if k < n && self.tok(k).is("as") && k + 1 < n && self.tok(k + 1).is_ident() {
                                    alias = self.tok(k + 1).text.to_string();
                                    k += 2;
                                }
                                locals.push((alias, orig));
                                continue;
                            }
                            k += 1;
                        }
                        j = if close < n { close + 1 } else { n };
                        continue;
                    }
                    if u.is_ident() && !u.is("type") && !u.is("default") && !u.is("import") && !u.is("from") && !u.is("as") {
                        if j + 1 < n && self.tok(j + 1).is(",") {
                            locals.push((u.text.to_string(), String::new()));
                            j += 2;
                            continue;
                        }
                        if j + 1 < n && self.tok(j + 1).is("from") {
                            locals.push((u.text.to_string(), String::new()));
                            j += 1;
                            continue;
                        }
                    }
                    if u.is(";") || (u.line > t.line && module.is_empty() && locals.is_empty() && !u.is("from")) {
                        break;
                    }
                    if u.line > t.line && !u.is("from") && !u.is(",") && !u.is("{") && !u.is("}") && !u.is("as") && !u.is_ident() {
                        break;
                    }
                    j += 1;
                    if j > i + 200 {
                        break;
                    }
                }
                if !module.is_empty() {
                    for (alias, symbol) in locals {
                        self.out.imports.push(Import {
                            alias,
                            module: module.clone(),
                            symbol,
                        });
                    }
                }
                i = j.max(i + 1);
                continue;
            }
            if t.is("require") && i + 2 < n && self.tok(i + 1).is("(") && self.tok(i + 2).kind == TokKind::String {
                let module = self.tok(i + 2).text.to_string();
                let mut alias = String::new();
                if i >= 2 && self.tok(i - 1).is("=") && self.tok(i - 2).is_ident() {
                    alias = self.tok(i - 2).text.to_string();
                }
                if !alias.is_empty() {
                    self.out.imports.push(Import {
                        alias,
                        module,
                        symbol: String::new(),
                    });
                }
            }
            i += 1;
        }
    }

    fn try_ts(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let t = self.tok(i);
        if !t.is_ident() {
            return false;
        }
        if t.is("import") {
            // Skip import statement so `import type` isn't parsed as a type alias.
            let mut j = i + 1;
            let mut depth = 0i32;
            let start_line = t.line;
            while j < n {
                let u = self.tok(j);
                if u.is("{") {
                    depth += 1;
                } else if u.is("}") {
                    depth -= 1;
                } else if depth <= 0 && u.is(";") {
                    j += 1;
                    break;
                } else if depth <= 0 && u.is("from") && j + 1 < n && self.tok(j + 1).kind == TokKind::String {
                    j += 2;
                    if j < n && self.tok(j).is(";") {
                        j += 1;
                    }
                    break;
                } else if depth <= 0 && u.kind == TokKind::String && j == i + 1 {
                    j += 1;
                    if j < n && self.tok(j).is(";") {
                        j += 1;
                    }
                    break;
                } else if depth <= 0 && u.line > start_line && u.is_ident() && !matches!(u.text, "from" | "type" | "as") && j > i + 1 {
                    break;
                }
                j += 1;
            }
            self.i = j.max(i + 1);
            return true;
        }
        if t.is("function") {
            let mut j = i + 1;
            if j < n && self.tok(j).is("*") {
                j += 1;
            }
            if j >= n || !self.tok(j).is_ident() {
                return false; // anonymous function expression
            }
            let name = self.tok(j).text.to_string();
            let paren_idx = j + 1;
            if paren_idx >= n || !self.tok(paren_idx).is("(") {
                return false;
            }
            let pclose = if self.mate[paren_idx] != crate::format::NONE as usize {
                self.mate[paren_idx]
            } else {
                n - 1
            };
            let mut k = pclose + 1;
            while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
                k += 1;
            }
            if k >= n {
                return false;
            }
            let line = t.line;
            if self.tok(k).is("{") {
                let close = self.mate[k];
                let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
                let sig = sig_slice(self.src, &self.toks, i, k);
                let sid = self.add_sym(
                    &name,
                    self.current_owner(),
                    SYM_FUNCTION,
                    line,
                    self.tok(end_tok).line,
                    sig,
                );
                self.push_scope(end_tok, Some(sid), None, false, false);
                self.i = k + 1;
                return true;
            }
            let sig = sig_slice(self.src, &self.toks, i, k);
            self.add_sym(&name, self.current_owner(), SYM_FUNCTION, line, self.tok(k).line, sig);
            self.i = k + 1;
            return true;
        }
        if t.is("class") || t.is("interface") {
            if i + 1 >= n || !self.tok(i + 1).is_ident() {
                return false;
            }
            let name = self.tok(i + 1).text.to_string();
            let kind = if t.is("class") { SYM_CLASS } else { SYM_INTERFACE };
            let line = t.line;
            let mut k = i + 2;
            while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
                k += 1;
            }
            if k >= n || !self.tok(k).is("{") {
                return false;
            }
            let close = self.mate[k];
            let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
            let sig = sig_slice(self.src, &self.toks, i, k);
            let sid = self.add_sym(&name, self.current_owner(), kind, line, self.tok(end_tok).line, sig);
            self.push_scope(end_tok, Some(sid), Some(name), true, false);
            self.i = k + 1;
            return true;
        }
        if t.is("enum") {
            if i + 1 >= n || !self.tok(i + 1).is_ident() {
                return false;
            }
            let name = self.tok(i + 1).text.to_string();
            let line = t.line;
            let mut k = i + 2;
            while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
                k += 1;
            }
            if k >= n || !self.tok(k).is("{") {
                return false;
            }
            let close = self.mate[k];
            let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
            let sig = sig_slice(self.src, &self.toks, i, k);
            self.add_sym(&name, self.current_owner(), SYM_ENUM, line, self.tok(end_tok).line, sig);
            self.i = end_tok + 1;
            return true;
        }
        if t.is("type") && self.current_sym() == SRC_FILE && !self.in_type_body() {
            if i + 1 < n && self.tok(i + 1).is_ident() && i + 2 < n && (self.tok(i + 2).is("=") || self.tok(i + 2).is("<")) {
                let name = self.tok(i + 1).text.to_string();
                // find `=`
                let mut k = i + 2;
                while k < n && !self.tok(k).is("=") && !self.tok(k).is(";") && self.tok(k).line == t.line {
                    k += 1;
                }
                let end = if k < n && self.tok(k).is("=") {
                    self.ts_type_end(k + 1)
                } else {
                    k
                };
                let sig = sig_slice(self.src, &self.toks, i, (end + 1).min(n));
                self.add_sym(&name, String::new(), SYM_TYPE, t.line, self.tok(end.min(n - 1)).line, sig);
                self.i = end + 1;
                return true;
            }
        }
        if t.is("namespace") || t.is("module") {
            if i + 1 < n && self.tok(i + 1).is_ident() {
                let name = self.tok(i + 1).text.to_string();
                let mut k = i + 2;
                while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
                    k += 1;
                }
                if k < n && self.tok(k).is("{") {
                    let close = self.mate[k];
                    let end_tok = if close != crate::format::NONE as usize { close } else { n - 1 };
                    let sid = self.add_sym(
                        &name,
                        String::new(),
                        SYM_MODULE,
                        t.line,
                        self.tok(end_tok).line,
                        format!("{name}"),
                    );
                    self.push_scope(end_tok, Some(sid), Some(name), false, false);
                    self.i = k + 1;
                    return true;
                }
            }
        }
        if self.in_type_body() && self.is_line_start(i) {
            if self.try_ts_member() {
                return true;
            }
        }
        if (t.is("const") || t.is("let") || t.is("var"))
            && self.current_sym() == SRC_FILE
            && !self.in_type_body()
        {
            if self.try_ts_var() {
                return true;
            }
        }
        false
    }

    fn ts_type_end(&self, from: usize) -> usize {
        let n = self.n();
        let mut j = from;
        let start_line = if from > 0 { self.tok(from - 1).line } else { self.tok(from).line };
        while j < n {
            let t = self.tok(j);
            if t.is("{") && self.mate[j] != crate::format::NONE as usize {
                j = self.mate[j] + 1;
                continue;
            }
            if t.is(";") {
                return j;
            }
            if j > from && t.line > self.tok(j - 1).line {
                let prev = self.tok(j - 1);
                if t.line > start_line && !prev.is("|") && !prev.is("&") && !prev.is("=") && !prev.is(",") && !prev.is("(") && !prev.is("[") {
                    return j - 1;
                }
            }
            j += 1;
        }
        n.saturating_sub(1)
    }

    fn arrow_body_after(&self, eq_idx: usize) -> Option<(usize, usize, bool)> {
        // Returns (body_start_or_open_brace, end_tok, has_brace_body).
        let n = self.n();
        let mut j = eq_idx + 1;
        if j < n && self.tok(j).is("async") {
            j += 1;
        }
        if j < n && self.tok(j).is("function") {
            let mut k = j + 1;
            if k < n && self.tok(k).is("*") {
                k += 1;
            }
            if k < n && self.tok(k).is_ident() {
                k += 1;
            }
            if k < n && self.tok(k).is("(") {
                let pclose = if self.mate[k] != crate::format::NONE as usize { self.mate[k] } else { k };
                let mut m = pclose + 1;
                while m < n && !self.tok(m).is("{") && !self.tok(m).is(";") {
                    m += 1;
                }
                if m < n && self.tok(m).is("{") {
                    let close = if self.mate[m] != crate::format::NONE as usize { self.mate[m] } else { n - 1 };
                    return Some((m, close, true));
                }
            }
            return None;
        }
        let mut k = j;
        let mut depth = 0i32;
        let mut first = true;
        while k < n {
            let t = self.tok(k);
            if t.is("(") || t.is("[") {
                depth += 1;
            } else if t.is(")") || t.is("]") {
                depth -= 1;
            } else if depth <= 0 && t.is("=>") {
                let body = k + 1;
                if body < n && self.tok(body).is("{") {
                    let close = if self.mate[body] != crate::format::NONE as usize { self.mate[body] } else { n - 1 };
                    return Some((body, close, true));
                }
                let end = self.find_stmt_end(body);
                return Some((body, end, false));
            } else if depth <= 0 && (t.is(";") || t.is("=")) {
                return None;
            } else if depth <= 0 && !first && t.line > self.tok(k - 1).line && !self.tok(k - 1).is("=>") {
                if !t.is("=>") && !t.is("(") {
                    return None;
                }
            }
            first = false;
            k += 1;
            if k > eq_idx + 400 {
                return None;
            }
        }
        None
    }

    fn try_ts_var(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let t = self.tok(i);
        if i + 1 >= n || !self.tok(i + 1).is_ident() {
            return false;
        }
        let name = self.tok(i + 1).text.to_string();
        let line = t.line;
        let kind = if t.is("const") { SYM_CONST } else { SYM_VAR };
        // find top-level `=` before `;` or newline
        let mut j = i + 2;
        let mut eq = None;
        while j < n {
            let u = self.tok(j);
            if u.is("=") && !(j + 1 < n && self.tok(j + 1).is(">")) {
                eq = Some(j);
                break;
            }
            if u.is(";") || (u.line > line && !u.is(":") && !u.is("<") && !u.is(",")) {
                break;
            }
            j += 1;
        }
        if let Some(eq_idx) = eq {
            if let Some((body_idx, end_tok, brace_body)) = self.arrow_body_after(eq_idx) {
                let end_tok = end_tok.min(n.saturating_sub(1));
                let sig = sig_slice(self.src, &self.toks, i, eq_idx + 1);
                let sid = self.add_sym(
                    &name,
                    String::new(),
                    SYM_FUNCTION,
                    line,
                    self.tok(end_tok).line,
                    format!("{sig} => ..."),
                );
                self.push_scope(end_tok, Some(sid), None, false, false);
                self.i = if brace_body { (body_idx + 1).min(n) } else { body_idx.min(n) };
                return true;
            }
            // normal variable with initializer; attribute calls to it
            let end = self.find_stmt_end(eq_idx + 1);
            let sig = sig_slice(self.src, &self.toks, i, (i + 2).min(n));
            let sid = self.add_sym(&name, String::new(), kind, line, self.tok(end).line, sig);
            self.push_scope(end, Some(sid), None, false, false);
            self.i = i + 2;
            return true;
        }
        // declaration without initializer
        let end = self.find_stmt_end(i + 2);
        self.add_sym(
            &name,
            String::new(),
            kind,
            line,
            self.tok(end).line,
            sig_slice(self.src, &self.toks, i, (i + 2).min(n)),
        );
        self.i = end + 1;
        true
    }

    fn try_ts_member(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let t = self.tok(i);
        if t.is("}") || t.is(";") || t.is("{") {
            return false;
        }
        let modifiers = [
            "public", "private", "protected", "static", "async", "abstract", "readonly", "override",
            "declare", "export", "get", "set",
        ];
        let mut j = i;
        while j < n
            && self.tok(j).is_ident()
            && modifiers.contains(&self.tok(j).text)
            && !(j + 1 < n && self.tok(j + 1).is("("))
        {
            j += 1;
        }
        if j >= n || !self.tok(j).is_ident() {
            return false;
        }
        let name = self.tok(j).text.to_string();
        let line = t.line;
        j += 1;
        if j < n && (self.tok(j).is("?") || self.tok(j).is("!")) {
            j += 1;
        }
        if j >= n {
            return false;
        }
        if self.tok(j).is("(") {
            let pclose = if self.mate[j] != crate::format::NONE as usize {
                self.mate[j]
            } else {
                n - 1
            };
            let mut k = pclose + 1;
            while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") && !self.tok(k).is("=>") {
                k += 1;
            }
            let owner = self.current_owner();
            if k < n && self.tok(k).is("{") {
                let close = if self.mate[k] != crate::format::NONE as usize { self.mate[k] } else { n - 1 };
                let sig = sig_slice(self.src, &self.toks, i, k);
                let sid = self.add_sym(
                    &name,
                    owner,
                    SYM_METHOD,
                    line,
                    self.tok(close).line,
                    sig,
                );
                self.push_scope(close, Some(sid), None, false, false);
                self.i = k + 1;
                return true;
            }
            if k < n && self.tok(k).is("=>") {
                let end = if k + 1 < n && self.tok(k + 1).is("{") {
                    let c = self.mate[k + 1];
                    if c != crate::format::NONE as usize { c } else { n - 1 }
                } else {
                    self.find_stmt_end(k + 1)
                };
                let sig = sig_slice(self.src, &self.toks, i, k);
                let sid = self.add_sym(&name, owner, SYM_METHOD, line, self.tok(end).line, sig);
                if k + 1 < n && self.tok(k + 1).is("{") {
                    self.push_scope(end, Some(sid), None, false, false);
                    self.i = k + 2;
                } else {
                    self.push_scope(end, Some(sid), None, false, false);
                    self.i = k + 1;
                }
                return true;
            }
            // abstract method or signature
            if k < n && self.tok(k).is(";") {
                let sig = sig_slice(self.src, &self.toks, i, k);
                self.add_sym(&name, owner, SYM_METHOD, line, self.tok(k).line, sig);
                self.i = k + 1;
                return true;
            }
            return false;
        }
        if self.tok(j).is("=") || self.tok(j).is(":") {
            let owner = self.current_owner();
            // arrow / function field
            let mut eq_idx = j;
            if self.tok(j).is(":") {
                // skip type annotation to `=`
                let mut k = j + 1;
                let mut depth = 0i32;
                while k < n {
                    let u = self.tok(k);
                    if u.is("(") || u.is("[") || u.is("<") || u.is("{") {
                        depth += 1;
                    } else if u.is(")") || u.is("]") || u.is(">") || u.is("}") {
                        depth -= 1;
                    } else if depth <= 0 && u.is("=") {
                        break;
                    } else if depth <= 0 && (u.is(";") || u.is(",") || (u.line > line && !u.is("|") && !u.is("&"))) {
                        break;
                    }
                    k += 1;
                }
                if k >= n || !self.tok(k).is("=") {
                    // field with type only
                    let end = self.find_stmt_end(j + 1);
                    self.add_sym(
                        &name,
                        owner,
                        SYM_FIELD,
                        line,
                        self.tok(end).line,
                        sig_slice(self.src, &self.toks, i, (j + 1).min(n)),
                    );
                    self.i = i + 1;
                    return true;
                }
                eq_idx = k;
            }
            if let Some((body_idx, end_tok, brace_body)) = self.arrow_body_after(eq_idx) {
                let sig = sig_slice(self.src, &self.toks, i, eq_idx + 1);
                let sid = self.add_sym(
                    &name,
                    owner,
                    SYM_METHOD,
                    line,
                    self.tok(end_tok).line,
                    format!("{sig} => ..."),
                );
                self.push_scope(end_tok, Some(sid), None, false, false);
                self.i = if brace_body { (body_idx + 1).min(n) } else { body_idx.min(n) };
                return true;
            }
            let end = self.find_stmt_end(eq_idx + 1);
            let sid = self.add_sym(
                &name,
                owner,
                SYM_FIELD,
                line,
                self.tok(end).line,
                sig_slice(self.src, &self.toks, i, (j + 1).min(n)),
            );
            self.push_scope(end, Some(sid), None, false, false);
            self.i = i + 1;
            return true;
        }
        false
    }

    // ------------------------------------------------- Java/C#/Kotlin/Swift/C/PHP
    fn scan_cfamily_metadata(&mut self) {
        let n = self.n();
        let lang = self.lang;
        let mut i = 0usize;
        while i < n {
            let t = self.tok(i);
            if t.is_ident() && matches!(lang, Lang::Java | Lang::Kotlin) && t.is("package") && !(i > 0 && self.tok(i - 1).is(".")) {
                let mut j = i + 1;
                let mut path = String::new();
                while j < n && !self.tok(j).is(";") && self.tok(j).line == t.line {
                    path.push_str(self.tok(j).text);
                    j += 1;
                }
                if self.out.package.is_empty() {
                    self.out.package = path;
                }
                i = j + 1;
                continue;
            }
            if t.is_ident() && t.is("namespace") {
                if lang == Lang::CSharp || lang == Lang::Php {
                    let mut j = i + 1;
                    let mut path = String::new();
                    while j < n && !self.tok(j).is("{") && !self.tok(j).is(";") && self.tok(j).line <= t.line {
                        path.push_str(self.tok(j).text);
                        j += 1;
                    }
                    if lang == Lang::CSharp && self.out.package.is_empty() {
                        self.out.package = path;
                    }
                }
            }
            if t.is_ident() && t.is("import") && matches!(lang, Lang::Java | Lang::Kotlin) {
                let mut j = i + 1;
                if j < n && self.tok(j).is("static") {
                    j += 1;
                }
                let mut path = String::new();
                let mut alias = String::new();
                let mut symbol = String::new();
                while j < n && !self.tok(j).is(";") && self.tok(j).line == t.line {
                    let u = self.tok(j);
                    if u.is("as") && j + 1 < n {
                        alias = self.tok(j + 1).text.to_string();
                        j += 2;
                        continue;
                    }
                    if u.is_ident() || u.is("*") {
                        path.push_str(u.text);
                        if u.is_ident() {
                            symbol = u.text.to_string();
                        } else {
                            symbol = "*".to_string();
                        }
                    } else if u.is(".") {
                        path.push('.');
                    }
                    j += 1;
                }
                if alias.is_empty() {
                    alias = if symbol.is_empty() { path.clone() } else { symbol.clone() };
                }
                if !path.is_empty() {
                    self.out.imports.push(Import { alias, module: path, symbol });
                }
                i = j + 1;
                continue;
            }
            if t.is_ident() && t.is("using") && lang == Lang::CSharp {
                let mut j = i + 1;
                let mut alias = String::new();
                if j + 1 < n && self.tok(j).is_ident() && self.tok(j + 1).is("=") {
                    alias = self.tok(j).text.to_string();
                    j += 2;
                }
                let mut path = String::new();
                let mut symbol = String::new();
                while j < n && !self.tok(j).is(";") && self.tok(j).line == t.line {
                    let u = self.tok(j);
                    if u.is_ident() || u.is("*") {
                        path.push_str(u.text);
                        if u.is_ident() {
                            symbol = u.text.to_string();
                        }
                    } else if u.is(".") {
                        path.push('.');
                    }
                    j += 1;
                }
                if path.is_empty() {
                    i = j + 1;
                    continue;
                }
                if alias.is_empty() {
                    alias = path.rsplit('.').next().unwrap_or(&path).to_string();
                    symbol = alias.clone();
                }
                if !path.starts_with("System") && !path.starts_with("Microsoft") {
                    self.out.imports.push(Import { alias, module: path, symbol });
                }
                i = j + 1;
                continue;
            }
            if t.is_ident() && t.is("import") && lang == Lang::Swift {
                if i + 1 < n && self.tok(i + 1).is_ident() {
                    let module = self.tok(i + 1).text.to_string();
                    self.out.imports.push(Import {
                        alias: module.clone(),
                        module,
                        symbol: String::new(),
                    });
                    i += 2;
                    continue;
                }
            }
            if t.is_ident() && t.is("use") && lang == Lang::Php {
                let mut j = i + 1;
                let mut path = String::new();
                let mut alias = String::new();
                while j < n && !self.tok(j).is(";") && self.tok(j).line == t.line {
                    let u = self.tok(j);
                    if u.is("as") && j + 1 < n {
                        alias = self.tok(j + 1).text.to_string();
                        j += 2;
                        continue;
                    }
                    if u.is_ident() {
                        if !path.is_empty() {
                            path.push('\\');
                        }
                        path.push_str(u.text);
                    }
                    j += 1;
                }
                if alias.is_empty() {
                    alias = path.rsplit('\\').next().unwrap_or(&path).to_string();
                }
                if !path.is_empty() {
                    self.out.imports.push(Import {
                        alias: alias.clone(),
                        module: path,
                        symbol: alias,
                    });
                }
                i = j + 1;
                continue;
            }
            if lang == Lang::Php && t.is("@") {
                i += 1;
                continue;
            }
            i += 1;
        }
    }

    fn prescan(&mut self) {
        match self.lang {
            Lang::Ts | Lang::Tsx | Lang::Js => self.scan_js_imports(),
            Lang::Java | Lang::CSharp | Lang::Kotlin | Lang::Swift | Lang::Php => {
                self.scan_cfamily_metadata()
            }
            _ => {}
        }
    }

    fn parse_kotlin_fun(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let mut j = i + 1;
        if j >= n {
            return false;
        }
        if self.tok(j).is("<") {
            let mut depth = 1i32;
            j += 1;
            while j < n && depth > 0 {
                if self.tok(j).is("<") {
                    depth += 1;
                } else if self.tok(j).is(">") {
                    depth -= 1;
                }
                j += 1;
            }
        }
        let mut last_ident: Option<&str> = None;
        let mut receiver: Option<&str> = None;
        let mut k = j;
        while k < n && !self.tok(k).is("(") {
            let u = self.tok(k);
            if u.is("{") || u.is(";") || u.is("=") || (u.line > self.tok(i).line && !u.is(".") && !u.is(":") && last_ident.is_some()) {
                break;
            }
            if u.is_ident() && !matches!(u.text, "fun" | "suspend" | "inline" | "operator" | "infix" | "external" | "tailrec" | "override" | "open" | "final" | "abstract" | "public" | "private" | "protected" | "internal" | "expect" | "actual") {
                if last_ident.is_some() && (self.tok(k.saturating_sub(1)).is(".") || self.tok(k.saturating_sub(1)).is(":")) {
                    receiver = last_ident;
                }
                last_ident = Some(u.text);
            }
            k += 1;
        }
        if k >= n || !self.tok(k).is("(") || last_ident.is_none() {
            return false;
        }
        let name = last_ident.unwrap().to_string();
        let pclose = if self.mate[k] != crate::format::NONE as usize {
            self.mate[k]
        } else {
            n - 1
        };
        let mut m = pclose + 1;
        while m < n && !self.tok(m).is("{") && !self.tok(m).is("=") && !self.tok(m).is(";") {
            m += 1;
        }
        if m >= n {
            return false;
        }
        let owner = {
            let co = self.current_owner();
            if !co.is_empty() {
                co
            } else {
                receiver.map(|s| s.to_string()).unwrap_or_default()
            }
        };
        let line = self.tok(i).line;
        let sig = sig_slice(self.src, &self.toks, i, m);
        if self.tok(m).is("{") {
            let close = if self.mate[m] != crate::format::NONE as usize { self.mate[m] } else { n - 1 };
            let sid = self.add_sym(
                &name,
                owner.clone(),
                if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
                line,
                self.tok(close).line,
                sig,
            );
            self.push_scope(close, Some(sid), None, false, false);
            self.i = m + 1;
            return true;
        }
        if self.tok(m).is("=") {
            let end = self.find_stmt_end(m + 1);
            let sid = self.add_sym(
                &name,
                owner.clone(),
                if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
                line,
                self.tok(end).line,
                sig,
            );
            self.push_scope(end, Some(sid), None, false, false);
            self.i = m + 1;
            return true;
        }
        self.add_sym(
            &name,
            owner.clone(),
            if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
            line,
            self.tok(m).line,
            sig,
        );
        self.i = m + 1;
        true
    }

    fn parse_keyword_fun(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let name_idx = i + 1;
        if name_idx >= n {
            return false;
        }
        let (name, paren_idx) = if self.tok(name_idx).is("(") {
            ("init".to_string(), name_idx)
        } else if self.tok(name_idx).is_ident() {
            (self.tok(name_idx).text.to_string(), name_idx + 1)
        } else {
            return false;
        };
        if paren_idx >= n || !self.tok(paren_idx).is("(") {
            return false;
        }
        let pclose = if self.mate[paren_idx] != crate::format::NONE as usize {
            self.mate[paren_idx]
        } else {
            n - 1
        };
        let mut k = pclose + 1;
        while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
            k += 1;
        }
        if k >= n {
            return false;
        }
        let owner = self.current_owner();
        let line = self.tok(i).line;
        let sig = sig_slice(self.src, &self.toks, i, k);
        if self.tok(k).is("{") {
            let close = if self.mate[k] != crate::format::NONE as usize { self.mate[k] } else { n - 1 };
            let sid = self.add_sym(
                &name,
                owner.clone(),
                if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
                line,
                self.tok(close).line,
                sig,
            );
            self.push_scope(close, Some(sid), None, false, false);
            self.i = k + 1;
            return true;
        }
        self.add_sym(
            &name,
            owner.clone(),
            if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD },
            line,
            self.tok(k).line,
            sig,
        );
        self.i = k + 1;
        true
    }

    fn parse_php_fun(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let mut j = i + 1;
        if j < n && self.tok(j).is("&") {
            j += 1;
        }
        if j >= n || !self.tok(j).is_ident() {
            return false; // closure
        }
        let name = self.tok(j).text.to_string();
        let paren_idx = j + 1;
        if paren_idx >= n || !self.tok(paren_idx).is("(") {
            return false;
        }
        let pclose = if self.mate[paren_idx] != crate::format::NONE as usize {
            self.mate[paren_idx]
        } else {
            n - 1
        };
        let mut k = pclose + 1;
        while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") && !self.tok(k).is("=>") {
            k += 1;
        }
        if k >= n {
            return false;
        }
        let owner = self.current_owner();
        let line = self.tok(i).line;
        let sig = sig_slice(self.src, &self.toks, i, k);
        let kind = if owner.is_empty() { SYM_FUNCTION } else { SYM_METHOD };
        if self.tok(k).is("{") {
            let close = if self.mate[k] != crate::format::NONE as usize { self.mate[k] } else { n - 1 };
            let sid = self.add_sym(&name, owner, kind, line, self.tok(close).line, sig);
            self.push_scope(close, Some(sid), None, false, false);
            self.i = k + 1;
            return true;
        }
        let end = if self.tok(k).is(";") { k } else { self.find_stmt_end(k + 1) };
        self.add_sym(&name, owner, kind, line, self.tok(end).line, sig);
        self.i = end + 1;
        true
    }

    fn looks_like_type_keywords(&self, s: &str) -> Option<u8> {
        match self.lang {
            Lang::Java => match s {
                "class" => Some(SYM_CLASS),
                "interface" | "@interface" => Some(SYM_INTERFACE),
                "enum" => Some(SYM_ENUM),
                "record" => Some(SYM_CLASS),
                _ => None,
            },
            Lang::CSharp => match s {
                "class" => Some(SYM_CLASS),
                "interface" => Some(SYM_INTERFACE),
                "struct" => Some(SYM_STRUCT),
                "enum" => Some(SYM_ENUM),
                "record" => Some(SYM_CLASS),
                _ => None,
            },
            Lang::Kotlin => match s {
                "class" => Some(SYM_CLASS),
                "interface" => Some(SYM_INTERFACE),
                "object" => Some(SYM_CLASS),
                "enum" => Some(SYM_ENUM),
                _ => None,
            },
            Lang::Swift => match s {
                "class" | "actor" => Some(SYM_CLASS),
                "struct" => Some(SYM_STRUCT),
                "enum" => Some(SYM_ENUM),
                "protocol" => Some(SYM_INTERFACE),
                "extension" => Some(SYM_TYPE),
                _ => None,
            },
            Lang::C | Lang::Cpp => match s {
                "class" => Some(SYM_CLASS),
                "struct" | "union" => Some(SYM_STRUCT),
                "enum" => Some(SYM_ENUM),
                "namespace" => Some(SYM_MODULE),
                _ => None,
            },
            Lang::Php => match s {
                "class" => Some(SYM_CLASS),
                "interface" => Some(SYM_INTERFACE),
                "trait" => Some(SYM_TRAIT),
                "enum" => Some(SYM_ENUM),
                _ => None,
            },
            _ => None,
        }
    }

    fn parse_type_decl(&mut self, kind: u8) -> bool {
        let i = self.i;
        let n = self.n();
        let kw = self.tok(i).text;
        let mut j = i + 1;
        if self.lang == Lang::Kotlin && kw == "enum" && j < n && self.tok(j).is("class") {
            j += 1;
        }
        if j >= n || !self.tok(j).is_ident() {
            return false;
        }
        let name = self.tok(j).text.to_string();
        let mut k = j + 1;
        if self.lang == Lang::Java && kw == "record" && k < n && self.tok(k).is("(") {
            let pc = if self.mate[k] != crate::format::NONE as usize { self.mate[k] } else { k };
            k = pc + 1;
        }
        while k < n && !self.tok(k).is("{") && !self.tok(k).is(";") {
            if self.tok(k).is("(") && self.mate[k] != crate::format::NONE as usize {
                k = self.mate[k] + 1;
                continue;
            }
            k += 1;
        }
        if k >= n {
            return false;
        }
        let line = self.tok(i).line;
        if self.tok(k).is(";") {
            if kind != SYM_MODULE {
                let sig = sig_slice(self.src, &self.toks, i, k + 1);
                self.add_sym(&name, self.current_owner(), kind, line, self.tok(k).line, sig);
            }
            self.i = k + 1;
            return true;
        }
        let close = if self.mate[k] != crate::format::NONE as usize {
            self.mate[k]
        } else {
            n - 1
        };
        let sig = sig_slice(self.src, &self.toks, i, k);
        let is_extension = self.lang == Lang::Swift && kw == "extension";
        let sid = if is_extension {
            None
        } else {
            Some(self.add_sym(
                &name,
                self.current_owner(),
                kind,
                line,
                self.tok(close).line,
                sig,
            ))
        };
        let is_type = kind != SYM_MODULE && kind != SYM_ENUM;
        self.push_scope(close, sid, Some(name), is_type, false);
        self.i = k + 1;
        true
    }

    fn is_member_modifier(&self, s: &str) -> bool {
        match self.lang {
            Lang::Java => matches!(
                s,
                "public" | "private" | "protected" | "static" | "final" | "abstract" | "synchronized"
                    | "native" | "transient" | "volatile" | "strictfp" | "default" | "sealed"
            ),
            Lang::CSharp => matches!(
                s,
                "public" | "private" | "protected" | "internal" | "static" | "readonly" | "virtual"
                    | "override" | "abstract" | "sealed" | "async" | "extern" | "unsafe" | "partial"
                    | "new" | "const" | "volatile" | "required" | "ref"
            ),
            Lang::Kotlin => matches!(
                s,
                "public" | "private" | "protected" | "internal" | "open" | "final" | "abstract"
                    | "sealed" | "override" | "suspend" | "inline" | "noinline" | "crossinline"
                    | "tailrec" | "operator" | "infix" | "external" | "expect" | "actual" | "vararg"
                    | "lateinit" | "const" | "annotation" | "companion" | "data" | "inner" | "value"
            ),
            Lang::Swift => matches!(
                s,
                "public" | "private" | "fileprivate" | "internal" | "open" | "final" | "static"
                    | "class" | "override" | "mutating" | "nonmutating" | "required" | "convenience"
                    | "lazy" | "weak" | "unowned" | "dynamic" | "indirect" | "prefix" | "postfix"
                    | "infix" | "optional" | "nonisolated" | "actor"
            ),
            Lang::Php => matches!(
                s,
                "public" | "private" | "protected" | "static" | "abstract" | "final" | "readonly"
                    | "var"
            ),
            Lang::C | Lang::Cpp => matches!(
                s,
                "static" | "inline" | "extern" | "virtual" | "explicit" | "const" | "constexpr"
                    | "friend" | "volatile" | "signed" | "unsigned" | "register" | "thread_local"
            ),
            _ => false,
        }
    }

    fn try_cfamily(&mut self) -> bool {
        let i = self.i;
        let n = self.n();
        let t = self.tok(i);
        if !t.is_ident() && !t.is("#") && !t.is("@") && !t.is("[") {
            return false;
        }
        if matches!(self.lang, Lang::C | Lang::Cpp) && t.is("#") {
            self.i = self.advance_line(i);
            return true;
        }
        if self.lang == Lang::Kotlin && t.is("fun") {
            return self.parse_kotlin_fun();
        }
        if self.lang == Lang::Swift && (t.is("func") || (t.is("init") && i + 1 < n && self.tok(i + 1).is("("))) {
            return self.parse_keyword_fun();
        }
        if self.lang == Lang::Php && t.is("function") {
            return self.parse_php_fun();
        }
        if t.is_ident() {
            if let Some(kind) = self.looks_like_type_keywords(t.text) {
                // avoid `.class` / `::class` and template parameters
                let prev_is_dot = i > 0 && (self.tok(i - 1).is(".") || self.tok(i - 1).is(":"));
                let template_param = matches!(self.lang, Lang::C | Lang::Cpp)
                    && i > 0
                    && (self.tok(i - 1).is("<") || self.tok(i - 1).is(","));
                let next_is_modifier = i + 1 < n
                    && self.tok(i + 1).is_ident()
                    && matches!(
                        self.tok(i + 1).text,
                        "func" | "var" | "let" | "override" | "final" | "static" | "public"
                            | "private" | "fileprivate" | "internal" | "open" | "required"
                            | "convenience" | "mutating" | "nonmutating" | "lazy" | "weak"
                            | "unowned" | "dynamic" | "indirect" | "prefix" | "postfix" | "infix"
                    )
                    && self.lang == Lang::Swift;
                let kw_literal = matches!(t.text, "class")
                    && i + 1 < n
                    && !self.tok(i + 1).is_ident();
                if !prev_is_dot && !template_param && !kw_literal && !next_is_modifier {
                    if self.parse_type_decl(kind) {
                        return true;
                    }
                }
            }
        }
        if !self.is_line_start(i) {
            return false;
        }
        let in_type = self.in_type_body();
        let c_top_level = matches!(self.lang, Lang::C | Lang::Cpp) && self.stack.is_empty();
        if in_type || c_top_level {
            // Skip obvious non-declaration statement starters.
            if t.is_ident() && matches!(t.text, "return" | "throw" | "if" | "for" | "while" | "switch" | "case" | "break" | "continue" | "using" | "typedef") {
                return false;
            }
            if self.lang == Lang::Kotlin && t.is("enum") {
                return false;
            }
            if self.try_member_decl(in_type) {
                return true;
            }
        }
        false
    }

    fn try_member_decl(&mut self, in_type: bool) -> bool {
        let i = self.i;
        let n = self.n();
        let mut j = i;
        // skip annotations / attributes / modifiers
        loop {
            if j >= n {
                return false;
            }
            let u = self.tok(j);
            if u.is("@") {
                j += 1;
                if j < n && self.tok(j).is_ident() {
                    j += 1;
                }
                if j < n && self.tok(j).is("(") && self.mate[j] != crate::format::NONE as usize {
                    j = self.mate[j] + 1;
                }
                continue;
            }
            if self.lang == Lang::CSharp && u.is("[") && self.mate[j] != crate::format::NONE as usize {
                j = self.mate[j] + 1;
                continue;
            }
            if u.is_ident() && self.is_member_modifier(u.text) {
                j += 1;
                continue;
            }
            break;
        }
        if j >= n {
            return false;
        }
        // Kotlin/Swift/PHP keyword functions after modifiers
        if self.lang == Lang::Kotlin && self.tok(j).is("fun") {
            self.i = j;
            return self.parse_kotlin_fun();
        }
        if self.lang == Lang::Swift && (self.tok(j).is("func") || (self.tok(j).is("init") && j + 1 < n && self.tok(j + 1).is("("))) {
            self.i = j;
            return self.parse_keyword_fun();
        }
        if self.lang == Lang::Php && self.tok(j).is("function") {
            self.i = j;
            return self.parse_php_fun();
        }
        if !self.tok(j).is_ident() {
            return false;
        }
        if matches!(self.lang, Lang::C | Lang::Cpp)
            && matches!(self.tok(j).text, "using" | "typedef" | "template" | "static_assert" | "namespace")
        {
            return false;
        }
        // scan declaration up to `(`, `{`, `=`, `;`
        let mut k = j;
        let mut angle = 0i32;
        let mut candidate: Option<(usize, usize)> = None; // (name_idx, open_paren_idx)
        while k < n {
            let u = self.tok(k);
            if u.is("<") && matches!(self.lang, Lang::Java | Lang::CSharp | Lang::Kotlin | Lang::Cpp) {
                angle += 1;
                k += 1;
                continue;
            }
            if u.is(">") && angle > 0 {
                angle -= 1;
                k += 1;
                continue;
            }
            if u.is("[") {
                if self.mate[k] != crate::format::NONE as usize {
                    k = self.mate[k] + 1;
                    continue;
                }
            }
            if u.is("{") || u.is(";") || u.is("=") || u.is("=>") {
                break;
            }
            if u.is("(") {
                if u.is("(") && k > j && self.tok(k - 1).is_ident() && angle <= 0 {
                    candidate = Some((k - 1, k));
                }
                if self.mate[k] != crate::format::NONE as usize {
                    k = self.mate[k] + 1;
                    continue;
                }
            }
            if k > n {
                break;
            }
            k += 1;
            if k > j + 200 {
                break;
            }
        }
        if let Some((name_idx, paren_idx)) = candidate {
            let name = self.tok(name_idx).text.to_string();
            if is_call_keyword(&name) && !matches!(name.as_str(), "new") {
                // e.g. `if (` at top level unlikely; reject
                if !in_type {
                    return false;
                }
            }
            let pclose = if self.mate[paren_idx] != crate::format::NONE as usize {
                self.mate[paren_idx]
            } else {
                n - 1
            };
            let mut m = pclose + 1;
            let mut end_kind = 0u8; // 1 = brace, 2 = semicolon, 3 = expr
            while m < n {
                let u = self.tok(m);
                if u.is("{") {
                    end_kind = 1;
                    break;
                }
                if u.is(";") {
                    end_kind = 2;
                    break;
                }
                if u.is("=>") || u.is("=") {
                    end_kind = 3;
                    break;
                }
                if u.is("(") && self.mate[m] != crate::format::NONE as usize {
                    m = self.mate[m] + 1;
                    continue;
                }
                if u.is("[") && self.mate[m] != crate::format::NONE as usize {
                    m = self.mate[m] + 1;
                    continue;
                }
                if u.line > self.tok(pclose).line && m > pclose + 20 {
                    break;
                }
                m += 1;
            }
            if m >= n {
                return false;
            }
            let owner = self.current_owner();
            let qual = if !owner.is_empty() {
                owner
            } else {
                let q = qualifier_chain(&self.toks, name_idx);
                q
            };
            let line = self.tok(i).line;
            let sig = sig_slice(self.src, &self.toks, j, m);
            let kind = if qual.is_empty() { SYM_FUNCTION } else { SYM_METHOD };
            if end_kind == 1 {
                let close = if self.mate[m] != crate::format::NONE as usize { self.mate[m] } else { n - 1 };
                let sid = self.add_sym(&name, qual, kind, line, self.tok(close).line, sig);
                self.push_scope(close, Some(sid), None, false, false);
                self.i = m + 1;
                return true;
            }
            if end_kind == 3 {
                let end = self.find_stmt_end(m + 1);
                let sid = self.add_sym(&name, qual, kind, line, self.tok(end).line, sig);
                self.push_scope(end, Some(sid), None, false, false);
                self.i = m + 1;
                return true;
            }
            self.add_sym(&name, qual, kind, line, self.tok(m).line, sig);
            self.i = m + 1;
            return true;
        }
        // Not a method: maybe a field/property (only inside a type body).
        if !in_type {
            return false;
        }
        let stop = self.tok(k.min(n.saturating_sub(1)));
        if stop.is(";") || stop.is("=") || stop.is("{") {
            // find field name = last ident before stop (ignoring modifiers)
            let mut name_idx: Option<usize> = None;
            let mut q = j;
            while q < k.min(n) {
                let u = self.tok(q);
                if u.is_ident() && !self.is_member_modifier(u.text) {
                    name_idx = Some(q);
                } else if u.is("[") && self.mate[q] != crate::format::NONE as usize {
                    q = self.mate[q];
                } else if u.is("(") && self.mate[q] != crate::format::NONE as usize {
                    q = self.mate[q];
                }
                q += 1;
            }
            if let Some(ni) = name_idx {
                let name = self.tok(ni).text.to_string();
                if !is_call_keyword(&name) {
                    let owner = self.current_owner();
                    let line = self.tok(i).line;
                    let kind = if stop.is("{") && (self.lang == Lang::CSharp || self.lang == Lang::Kotlin || self.lang == Lang::Swift) {
                        SYM_FIELD
                    } else {
                        SYM_FIELD
                    };
                    if stop.is("{") {
                        let close = if self.mate[k] != crate::format::NONE as usize { self.mate[k] } else { n - 1 };
                        let sid = self.add_sym(
                            &name,
                            owner,
                            kind,
                            line,
                            self.tok(close).line,
                            sig_slice(self.src, &self.toks, i, k),
                        );
                        self.push_scope(close, Some(sid), None, false, false);
                        self.i = k + 1;
                        return true;
                    }
                    let end = if stop.is("=") {
                        self.find_stmt_end(k + 1)
                    } else {
                        k
                    };
                    let sid = self.add_sym(
                        &name,
                        owner,
                        kind,
                        line,
                        self.tok(end).line,
                        sig_slice(self.src, &self.toks, i, k),
                    );
                    self.push_scope(end, Some(sid), None, false, false);
                    self.i = i + 1;
                    return true;
                }
            }
        }
        false
    }
}
