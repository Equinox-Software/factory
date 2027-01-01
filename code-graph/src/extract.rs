use crate::extract_clike::extract_clike;
use crate::format::{Lang, NONE};
use crate::lexer::{tokenize, TokKind, Token};
use crate::record::*;

pub fn is_call_keyword(s: &str) -> bool {
    matches!(
        s,
        "if" | "else"
            | "elif"
            | "elseif"
            | "for"
            | "foreach"
            | "while"
            | "until"
            | "switch"
            | "case"
            | "catch"
            | "try"
            | "finally"
            | "return"
            | "throw"
            | "throws"
            | "sizeof"
            | "typeof"
            | "alignof"
            | "await"
            | "yield"
            | "with"
            | "match"
            | "loop"
            | "fn"
            | "func"
            | "function"
            | "def"
            | "class"
            | "interface"
            | "struct"
            | "enum"
            | "trait"
            | "protocol"
            | "extension"
            | "type"
            | "import"
            | "package"
            | "using"
            | "use"
            | "mod"
            | "pub"
            | "const"
            | "let"
            | "var"
            | "static"
            | "async"
            | "new"
            | "delete"
            | "void"
            | "assert"
            | "raise"
            | "except"
            | "and"
            | "or"
            | "not"
            | "in"
            | "of"
            | "is"
            | "as"
            | "instanceof"
            | "keyof"
            | "where"
            | "select"
            | "lock"
            | "fixed"
            | "checked"
            | "unchecked"
            | "nameof"
            | "default"
            | "do"
            | "then"
            | "begin"
            | "rescue"
            | "ensure"
            | "when"
            | "unless"
            | "supers"
            | "this"
            | "self"
            | "super"
            | "print"
            | "println"
            | "printf"
            | "sprintf"
            | "echo"
            | "defined"
            | "empty"
            | "isset"
            | "unset"
            | "list"
            | "array"
            | "dict"
            | "set"
            | "bool"
            | "str"
            | "int"
            | "float"
            | "tuple"
            | "frozenset"
            | "object"
            | "range"
            | "len"
            | "open"
            | "map"
            | "filter"
            | "zip"
            | "enumerate"
            | "from"
    )
}

pub fn build_mates(toks: &[Token]) -> Vec<usize> {
    let mut mate = vec![NONE as usize; toks.len()];
    let mut parens: Vec<usize> = Vec::new();
    let mut braces: Vec<usize> = Vec::new();
    let mut brackets: Vec<usize> = Vec::new();
    for (i, t) in toks.iter().enumerate() {
        if t.kind != TokKind::Punct || t.text.len() != 1 {
            continue;
        }
        match t.text.as_bytes()[0] {
            b'(' => parens.push(i),
            b')' => {
                if let Some(o) = parens.pop() {
                    mate[o] = i;
                    mate[i] = o;
                }
            }
            b'{' => braces.push(i),
            b'}' => {
                if let Some(o) = braces.pop() {
                    mate[o] = i;
                    mate[i] = o;
                }
            }
            b'[' => brackets.push(i),
            b']' => {
                if let Some(o) = brackets.pop() {
                    mate[o] = i;
                    mate[i] = o;
                }
            }
            _ => {}
        }
    }
    mate
}

pub fn sig_slice(src: &str, toks: &[Token], start_tok: usize, end_tok_excl: usize) -> String {
    if start_tok >= toks.len() {
        return String::new();
    }
    let start = toks[start_tok].start;
    let end = if end_tok_excl < toks.len() {
        toks[end_tok_excl].start
    } else if let Some(last) = toks.last() {
        last.end
    } else {
        start
    };
    let end = end.min(src.len()).max(start);
    let raw = &src[start..end];
    let mut out = String::with_capacity(raw.len().min(200));
    let mut last_space = false;
    for ch in raw.chars() {
        let c = if ch.is_whitespace() { ' ' } else { ch };
        if c == ' ' {
            if last_space {
                continue;
            }
            last_space = true;
        } else {
            last_space = false;
        }
        out.push(c);
        if out.len() >= 220 {
            out.push_str("...");
            break;
        }
    }
    out.trim().to_string()
}

pub fn qualifier_chain(toks: &[Token], idx: usize) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let mut j = idx;
    loop {
        if j >= 2 && toks[j - 1].is(".") && toks[j - 2].is_ident() {
            parts.push(toks[j - 2].text);
            j -= 2;
            continue;
        }
        if j >= 3 && toks[j - 1].is(":") && toks[j - 2].is(":") && toks[j - 3].is_ident() {
            parts.push(toks[j - 3].text);
            j -= 3;
            continue;
        }
        if j >= 3 && toks[j - 1].is(">") && toks[j - 2].is("-") && toks[j - 3].is_ident() {
            parts.push(toks[j - 3].text);
            j -= 3;
            continue;
        }
        break;
    }
    parts.reverse();
    parts.join(".")
}

pub fn extract(src: &str, lang: Lang) -> ExtractedFile {
    let toks = tokenize(src, lang);
    match lang {
        Lang::Python => extract_python(src, &toks, lang as u8),
        Lang::Ruby => extract_ruby(src, &toks, lang as u8),
        _ => extract_clike(src, lang, toks),
    }
}

fn line_col(src: &str, start: usize) -> usize {
    let upto = &src[..start.min(src.len())];
    match upto.rfind('\n') {
        Some(p) => start - p - 1,
        None => start,
    }
}

fn nearest_symbol_for_line(syms: &[ExtractedSymbol], line: u32) -> u32 {
    let mut best: Option<(u32, usize)> = None;
    for (idx, s) in syms.iter().enumerate() {
        if s.line <= line && line <= s.end_line {
            let span = s.end_line.saturating_sub(s.line) as usize;
            match best {
                Some((_, bs)) if bs <= span => {}
                _ => best = Some((idx as u32, span as usize)),
            }
        }
    }
    best.map(|(i, _)| i).unwrap_or(SRC_FILE)
}

fn extract_python(src: &str, toks: &[Token], lang: u8) -> ExtractedFile {
    let mut out = ExtractedFile {
        lang,
        ..Default::default()
    };
    let mut skip = vec![false; toks.len()];
    let mut stack: Vec<(usize, u32, bool, String)> = Vec::new();
    let mut paren = 0i32;
    let mut line_indent = 0usize;
    let mut last_line = 1u32;
    let mut prev_line = 0u32;
    let mut i = 0usize;
    let n = toks.len();

    while i < n {
        let t = toks[i];
        if t.line != prev_line {
            prev_line = t.line;
            last_line = t.line;
            if paren <= 0 {
                let indent = line_col(src, t.start);
                line_indent = indent;
                while let Some(&(ind, _, _, _)) = stack.last() {
                    if ind >= indent {
                        let (_, sidx, _, _) = stack.pop().unwrap();
                        let end = toks[i.saturating_sub(1)].line.max(out.symbols[sidx as usize].line);
                        out.symbols[sidx as usize].end_line = end;
                    } else {
                        break;
                    }
                }
                // Imports at top level
                if indent == 0 && t.is("import") {
                    let mut j = i + 1;
                    let line = t.line;
                    while j < n && toks[j].line == line {
                        if toks[j].is("as") {
                            j += 2;
                            continue;
                        }
                        if toks[j].is_ident() {
                            let mut path = toks[j].text.to_string();
                            let mut alias = toks[j].text.to_string();
                            j += 1;
                            while j + 1 < n && toks[j].line == line && toks[j].is(".") && toks[j + 1].is_ident() {
                                path.push('.');
                                path.push_str(toks[j + 1].text);
                                alias = toks[j + 1].text.to_string();
                                j += 2;
                            }
                            if j < n && toks[j].line == line && toks[j].is("as") {
                                j += 1;
                                if j < n && toks[j].is_ident() {
                                    alias = toks[j].text.to_string();
                                    j += 1;
                                }
                            }
                            out.imports.push(Import {
                                alias,
                                module: path,
                                symbol: String::new(),
                            });
                            continue;
                        }
                        j += 1;
                    }
                } else if indent == 0 && t.is("from") {
                    let line = t.line;
                    let mut j = i + 1;
                    let mut module = String::new();
                    while j < n && toks[j].line == line && !toks[j].is("import") {
                        module.push_str(toks[j].text);
                        j += 1;
                    }
                    if j < n && toks[j].is("import") {
                        j += 1;
                        // consume from line or parenthesized import list
                        let mut depth = 0i32;
                        let end_line = line;
                        while j < n {
                            let u = toks[j];
                            if u.is("(") {
                                depth += 1;
                            } else if u.is(")") {
                                depth -= 1;
                            }
                            if depth <= 0 && u.line != end_line && !u.is(",") && !u.is(")") {
                                break;
                            }
                            if u.is_ident() && !u.is("import") {
                                let orig = u.text.to_string();
                                let mut alias = orig.clone();
                                j += 1;
                                if j < n && toks[j].is("as") && j + 1 < n {
                                    alias = toks[j + 1].text.to_string();
                                    j += 2;
                                }
                                out.imports.push(Import {
                                    alias,
                                    module: module.clone(),
                                    symbol: orig,
                                });
                                continue;
                            }
                            j += 1;
                        }
                    }
                }
            }
        } else {
            last_line = t.line;
        }

        if t.kind == TokKind::Punct {
            if t.is("(") || t.is("[") || t.is("{") {
                paren += 1;
            } else if t.is(")") || t.is("]") || t.is("}") {
                paren -= 1;
            }
        }

        // Only detect declarations at logical line starts.
        if paren <= 0 && (i == 0 || toks[i - 1].line < t.line) {
            // Module-level or class-level assignments and defs
            let line = t.line;
            let mut j = i;
            let mut saw_async = false;
            if toks[j].is("async") && j + 1 < n && toks[j + 1].is("def") {
                saw_async = true;
                j += 1;
            }
            let _ = saw_async;
            if j < n && toks[j].is("def") {
                let kw = j;
                if j + 1 < n && toks[j + 1].is_ident() {
                    let name = toks[j + 1].text.to_string();
                    let qual = stack
                        .iter()
                        .rev()
                        .find(|(_, _, is_class, _)| *is_class)
                        .map(|(_, _, _, n)| n.clone())
                        .unwrap_or_default();
                    let sidx = out.symbols.len() as u32;
                    out.symbols.push(ExtractedSymbol {
                        name,
                        qual: qual.clone(),
                        kind: if stack.last().map(|(_, _, c, _)| *c).unwrap_or(false) {
                            SYM_METHOD
                        } else {
                            SYM_FUNCTION
                        },
                        line,
                        end_line: line,
                        signature: String::new(),
                    });
                    // find header colon at paren depth 0 starting at params
                    let mut k = j + 2;
                    let mut depth = 0i32;
                    let sig_end;
                    let mut colon_idx = None;
                    while k < n {
                        let u = toks[k];
                        if u.is("(") || u.is("[") || u.is("{") {
                            depth += 1;
                        } else if u.is(")") || u.is("]") || u.is("}") {
                            depth -= 1;
                        } else if u.is(":") && depth <= 0 {
                            colon_idx = Some(k);
                            break;
                        } else if u.line != line && depth <= 0 {
                            break;
                        }
                        k += 1;
                    }
                    if let Some(ci) = colon_idx {
                        sig_end = ci;
                        for m in i..=ci {
                            skip[m] = true;
                        }
                        let end_idx = ci + 1;
                        out.symbols[sidx as usize].signature =
                            sig_slice(src, toks, kw, sig_end);
                        stack.push((line_indent, sidx, false, String::new()));
                        i = end_idx;
                        prev_line = toks[ci].line;
                        last_line = toks[ci].line;
                        continue;
                    } else {
                        out.symbols[sidx as usize].signature =
                            sig_slice(src, toks, kw, k.min(n));
                        for m in i..k.min(n) {
                            skip[m] = true;
                        }
                        i = k.min(n);
                        continue;
                    }
                }
            } else if j < n && toks[j].is("class") {
                let kw = j;
                if j + 1 < n && toks[j + 1].is_ident() {
                    let name = toks[j + 1].text.to_string();
                    let qual = stack
                        .iter()
                        .rev()
                        .find(|(_, _, is_class, _)| *is_class)
                        .map(|(_, _, _, n)| n.clone())
                        .unwrap_or_default();
                    let sidx = out.symbols.len() as u32;
                    out.symbols.push(ExtractedSymbol {
                        name: name.clone(),
                        qual,
                        kind: SYM_CLASS,
                        line,
                        end_line: line,
                        signature: sig_slice(src, toks, kw, (j + 2).min(n)),
                    });
                    // skip to colon
                    let mut k = j + 2;
                    while k < n && toks[k].line == line {
                        skip[k] = true;
                        if toks[k].is(":") {
                            break;
                        }
                        k += 1;
                    }
                    skip[k] = true;
                    stack.push((line_indent, sidx, true, name));
                    i = (k + 1).min(n);
                    prev_line = toks[k.min(n - 1)].line;
                    continue;
                }
            } else if t.is_ident() && line_indent == 0 && stack.is_empty() {
                // module-level constant / variable
                if i + 1 < n && toks[i + 1].line == line && toks[i + 1].is("=") {
                    let name = t.text.to_string();
                    out.symbols.push(ExtractedSymbol {
                        name: name.clone(),
                        qual: String::new(),
                        kind: if name.chars().all(|c| !c.is_lowercase()) && name.chars().any(|c| c.is_uppercase()) {
                            SYM_CONST
                        } else {
                            SYM_VAR
                        },
                        line,
                        end_line: line,
                        signature: String::new(),
                    });
                }
            }
        }

        // call detection
        if t.is_ident() && !skip[i] && !is_call_keyword(t.text) && i + 1 < n && toks[i + 1].is("(") {
            let qual = qualifier_chain(toks, i);
            let src_sym = 0u32;
            out.calls.push(ExtractedCall {
                name: t.text.to_string(),
                qual,
                line: t.line,
                src: src_sym,
            });
        }
        i += 1;
    }

    let eof_line = toks.last().map(|t| t.line).unwrap_or(1);
    while let Some((_, sidx, _, _)) = stack.pop() {
        out.symbols[sidx as usize].end_line = eof_line.max(out.symbols[sidx as usize].line);
    }

    // assign call source symbols by line ranges
    for c in out.calls.iter_mut() {
        c.src = nearest_symbol_for_line(&out.symbols, c.line);
    }
    let _ = last_line;
    out
}

fn extract_ruby(src: &str, toks: &[Token], lang: u8) -> ExtractedFile {
    let mut out = ExtractedFile {
        lang,
        ..Default::default()
    };
    let mut mate = build_mates(toks);
    let _ = &mut mate;
    let mut stack: Vec<(String, u32, bool, bool)> = Vec::new(); // (type_name, sym_idx, is_type, is_sym_frame)
    let mut paren = 0i32;
    let mut skip_until_line = 0u32;
    let mut i = 0usize;
    let n = toks.len();

    let current_qual = |stack: &Vec<(String, u32, bool, bool)>| -> String {
        stack
            .iter()
            .rev()
            .find(|(_, _, is_type, _)| *is_type)
            .map(|(n, _, _, _)| n.clone())
            .unwrap_or_default()
    };
    let current_src = |stack: &Vec<(String, u32, bool, bool)>, _syms: &Vec<ExtractedSymbol>| -> u32 {
        // nearest enclosing symbol frame with a real symbol
        stack
            .iter()
            .rev()
            .find(|(_, _, _, is_sym)| *is_sym)
            .map(|(_, idx, _, _)| *idx)
            .unwrap_or(SRC_FILE)
    };

    while i < n {
        let t = toks[i];
        if t.line <= skip_until_line && skip_until_line != 0 {
            i += 1;
            continue;
        }
        if t.is_ident() {
            match t.text {
                "def" => {
                    let line = t.line;
                    let mut j = i + 1;
                    let mut name = String::new();
                    if j < n && toks[j].is_ident() {
                        name = toks[j].text.to_string();
                        j += 1;
                        while j + 1 < n && toks[j].line == line && toks[j].is(".") && toks[j + 1].is_ident() {
                            name = toks[j + 1].text.to_string();
                            j += 2;
                        }
                    }
                    if !name.is_empty() {
                        let qual = current_qual(&stack);
                        let sidx = out.symbols.len() as u32;
                        out.symbols.push(ExtractedSymbol {
                            name: name.clone(),
                            qual,
                            kind: if stack.iter().any(|(_, _, it, _)| *it) {
                                SYM_METHOD
                            } else {
                                SYM_FUNCTION
                            },
                            line,
                            end_line: line,
                            signature: sig_slice(src, toks, i, j.min(n)),
                        });
                        stack.push((String::new(), sidx, false, true));
                        for m in i..j.min(n) {
                            // mark def line header tokens skipped from calls
                            let _ = m;
                        }
                        skip_until_line = line;
                    }
                    i = j.max(i + 1);
                    continue;
                }
                "class" | "module" => {
                    let line = t.line;
                    let is_module = t.text == "module";
                    let mut j = i + 1;
                    let mut name = String::new();
                    if j < n && toks[j].is_ident() {
                        name = toks[j].text.to_string();
                        j += 1;
                        while j + 1 < n && toks[j].line == line && toks[j].is(":") && toks[j + 1].is(":") && toks[j + 2].is_ident() {
                            name = toks[j + 2].text.to_string();
                            j += 3;
                        }
                    }
                    if !name.is_empty() {
                        let sidx = out.symbols.len() as u32;
                        out.symbols.push(ExtractedSymbol {
                            name: name.clone(),
                            qual: current_qual(&stack),
                            kind: if is_module { SYM_MODULE } else { SYM_CLASS },
                            line,
                            end_line: line,
                            signature: sig_slice(src, toks, i, j.min(n)).split('<').next().unwrap_or("").trim().to_string(),
                        });
                        stack.push((name, sidx, !is_module, false));
                        skip_until_line = line;
                    }
                    i = j.max(i + 1);
                    continue;
                }
                "end" => {
                    let line = t.line;
                    if let Some((_, sidx, is_type, is_sym)) = stack.pop() {
                        if is_type || is_sym {
                            out.symbols[sidx as usize].end_line = line;
                        }
                    }
                    i += 1;
                    continue;
                }
                "if" | "unless" | "while" | "until" | "for" | "case" | "begin" => {
                    // block keywords push non-symbol frame unless modifier form (mid-line)
                    let at_line_start = i == 0 || toks[i - 1].line < t.line;
                    if at_line_start {
                        stack.push((String::new(), 0, false, false));
                    }
                    i += 1;
                    continue;
                }
                "do" => {
                    // "do" opens a block unless part of while/for line; approximate
                    if !(i > 0 && toks[i - 1].line == t.line && matches!(toks[i - 1].text, "while" | "until" | "for")) {
                        stack.push((String::new(), 0, false, false));
                    }
                    i += 1;
                    continue;
                }
                "require" | "require_relative" => {
                    if i + 1 < n && toks[i + 1].kind == TokKind::String {
                        out.imports.push(Import {
                            alias: String::new(),
                            module: toks[i + 1].text.to_string(),
                            symbol: String::new(),
                        });
                        i += 2;
                        continue;
                    }
                }
                _ => {}
            }
        }
        if t.kind == TokKind::Punct {
            if t.is("(") || t.is("[") || t.is("{") {
                paren += 1;
            } else if t.is(")") || t.is("]") || t.is("}") {
                paren -= 1;
            }
        }
        if t.is_ident() && !is_call_keyword(t.text) && i + 1 < n && toks[i + 1].is("(") {
            let qual = qualifier_chain(toks, i);
            let src_sym = current_src(&stack, &out.symbols);
            out.calls.push(ExtractedCall {
                name: t.text.to_string(),
                qual,
                line: t.line,
                src: src_sym,
            });
        }
        i += 1;
    }
    let eof = toks.last().map(|t| t.line).unwrap_or(1);
    for (_, sidx, is_type, is_sym) in stack {
        if is_type || is_sym {
            out.symbols[sidx as usize].end_line = eof;
        }
    }
    let _ = paren;
    out
}
