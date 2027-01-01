use crate::format::Lang;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TokKind {
    Ident,
    String,
    Number,
    Punct,
}

#[derive(Clone, Copy, Debug)]
pub struct Token<'a> {
    pub text: &'a str,
    pub line: u32,
    pub start: usize,
    pub end: usize,
    pub kind: TokKind,
}

impl<'a> Token<'a> {
    pub fn is(&self, s: &str) -> bool {
        self.text == s
    }
    pub fn is_ident(&self) -> bool {
        self.kind == TokKind::Ident
    }
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$' || b >= 0x80
}

fn is_ident_cont(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

pub fn tokenize<'a>(src: &'a str, lang: Lang) -> Vec<Token<'a>> {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut out = Vec::with_capacity(n / 4 + 8);
    let mut i = 0usize;
    let mut line = 1u32;
    let hash_comments = matches!(lang, Lang::Python | Lang::Ruby | Lang::Php);
    let triple_quotes = matches!(lang, Lang::Python | Lang::Swift | Lang::Kotlin);

    while i < n {
        let c = bytes[i];
        if c == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if c == b' ' || c == b'\t' || c == b'\r' || c == 0x0c || c == 0x0b {
            i += 1;
            continue;
        }
        if hash_comments && c == b'#' {
            // PHP attributes "#[..." are code, but rare; treat as comment except "#[".
            if lang == Lang::Php && i + 1 < n && bytes[i + 1] == b'[' {
                // fall through to punctuation
            } else {
                while i < n && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
        }
        if c == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            i += 2;
            let mut depth = 1usize;
            while i < n && depth > 0 {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'/' && i + 1 < n && bytes[i + 1] == b'*' && lang == Lang::Rust {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < n && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if lang == Lang::Ruby && i + 7 <= n && &src[i..i + 7] == "=begin" {
            while i < n {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                    if i + 5 <= n && &src[i..i + 5] == "=end" {
                        while i < n && bytes[i] != b'\n' {
                            i += 1;
                        }
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if lang == Lang::Rust && c == b'r' && i + 1 < n && (bytes[i + 1] == b'"' || bytes[i + 1] == b'#') {
            // Raw string literal: r"..." or r#"..."#
            let mut j = i + 1;
            let mut hashes = 0usize;
            while j < n && bytes[j] == b'#' {
                hashes += 1;
                j += 1;
            }
            if j < n && bytes[j] == b'"' {
                j += 1;
                let content_start = j;
                let mut found = false;
                while j < n {
                    if bytes[j] == b'\n' {
                        line += 1;
                    }
                    if bytes[j] == b'"' {
                        let mut k = j + 1;
                        let mut h = 0usize;
                        while h < hashes && k < n && bytes[k] == b'#' {
                            h += 1;
                            k += 1;
                        }
                        if h == hashes {
                            out.push(Token {
                                text: &src[content_start..j],
                                line,
                                start: i,
                                end: k,
                                kind: TokKind::String,
                            });
                            i = k;
                            found = true;
                            break;
                        }
                    }
                    j += 1;
                }
                if !found {
                    out.push(Token {
                        text: &src[content_start..n],
                        line,
                        start: i,
                        end: n,
                        kind: TokKind::String,
                    });
                    i = n;
                }
                continue;
            }
        }
        if triple_quotes && c == b'"' && i + 2 < n && bytes[i + 1] == b'"' && bytes[i + 2] == b'"' {
            let start_line = line;
            let content_start = i + 3;
            let mut j = content_start;
            while j < n {
                if bytes[j] == b'\n' {
                    line += 1;
                }
                if bytes[j] == b'"' && j + 2 < n && bytes[j + 1] == b'"' && bytes[j + 2] == b'"' {
                    out.push(Token {
                        text: &src[content_start..j],
                        line: start_line,
                        start: i,
                        end: j + 3,
                        kind: TokKind::String,
                    });
                    i = j + 3;
                    break;
                }
                j += 1;
                if j >= n {
                    out.push(Token {
                        text: &src[content_start..n],
                        line: start_line,
                        start: i,
                        end: n,
                        kind: TokKind::String,
                    });
                    i = n;
                }
            }
            if j >= n && i < n {
                i = n;
            }
            continue;
        }
        if c == b'"' || c == b'\'' || (c == b'`' && matches!(lang, Lang::Go | Lang::Js | Lang::Ts | Lang::Tsx)) {
            let quote = c;
            let start_line = line;
            let content_start = i + 1;
            let mut j = content_start;
            let mut closed = false;
            while j < n {
                let b = bytes[j];
                if b == b'\\' && quote != b'`' {
                    if j + 1 < n && bytes[j + 1] == b'\n' {
                        line += 1;
                    }
                    j += 2;
                    continue;
                }
                if b == b'\n' {
                    line += 1;
                    if quote != b'`' && lang != Lang::Python && lang != Lang::Kotlin && lang != Lang::Swift {
                        // Unterminated single-line string; stop at newline.
                        break;
                    }
                }
                if b == quote {
                    closed = true;
                    break;
                }
                j += 1;
            }
            let content_end = j.min(n);
            out.push(Token {
                text: &src[content_start.min(content_end)..content_end],
                line: start_line,
                start: i,
                end: if closed { (j + 1).min(n) } else { content_end },
                kind: TokKind::String,
            });
            i = if closed { j + 1 } else { content_end.max(i + 1) };
            continue;
        }
        if c.is_ascii_digit() {
            let start = i;
            i += 1;
            while i < n && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'.') {
                i += 1;
            }
            out.push(Token {
                text: &src[start..i],
                line,
                start,
                end: i,
                kind: TokKind::Number,
            });
            continue;
        }
        if is_ident_start(c) {
            let start = i;
            i += 1;
            while i < n && is_ident_cont(bytes[i]) {
                i += 1;
            }
            out.push(Token {
                text: &src[start..i],
                line,
                start,
                end: i,
                kind: TokKind::Ident,
            });
            continue;
        }
        // Punctuation, single byte (multi-byte UTF-8 chars are skipped as one token slice)
        let start = i;
        let ch_len = if c < 0x80 {
            1
        } else {
            let mut l = 1;
            while i + l < n && (bytes[i + l] & 0xC0) == 0x80 {
                l += 1;
            }
            l
        };
        i += ch_len;
        out.push(Token {
            text: &src[start..i],
            line,
            start,
            end: i,
            kind: TokKind::Punct,
        });
    }
    out
}
