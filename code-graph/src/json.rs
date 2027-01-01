#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn obj(pairs: Vec<(&str, Json)>) -> Json {
        Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(pairs) => pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_u64(&self) -> Option<u64> {
        match self {
            Json::Num(n) if *n >= 0.0 => Some(*n as u64),
            _ => None,
        }
    }
    pub fn as_usize(&self) -> Option<usize> {
        self.as_u64().map(|v| v as usize)
    }
    pub fn stringify(&self) -> String {
        let mut out = String::new();
        write_json(self, &mut out);
        out
    }
}

fn write_json(v: &Json, out: &mut String) {
    match v {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Num(n) => {
            if !n.is_finite() {
                out.push_str("null");
            } else if n.fract() == 0.0 && n.abs() < 1e15 {
                out.push_str(&format!("{}", *n as i64));
            } else {
                out.push_str(&format!("{n}"));
            }
        }
        Json::Str(s) => {
            out.push('"');
            for ch in s.chars() {
                match ch {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                    c => out.push(c),
                }
            }
            out.push('"');
        }
        Json::Arr(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(x, out);
            }
            out.push(']');
        }
        Json::Obj(o) => {
            out.push('{');
            for (i, (k, x)) in o.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(&Json::Str(k.clone()), out);
                out.push(':');
                write_json(x, out);
            }
            out.push('}');
        }
    }
}

struct Parser<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Parser<'a> {
    fn ws(&mut self) {
        while self.p < self.b.len() && matches!(self.b[self.p], b' ' | b'\n' | b'\r' | b'\t') {
            self.p += 1;
        }
    }
    fn err(&self, msg: &str) -> String {
        format!("json error at byte {}: {msg}", self.p)
    }
    fn parse(&mut self) -> Result<Json, String> {
        self.ws();
        if self.p >= self.b.len() {
            return Err(self.err("unexpected end"));
        }
        match self.b[self.p] {
            b'n' => {
                self.expect(b"null")?;
                Ok(Json::Null)
            }
            b't' => {
                self.expect(b"true")?;
                Ok(Json::Bool(true))
            }
            b'f' => {
                self.expect(b"false")?;
                Ok(Json::Bool(false))
            }
            b'"' => Ok(Json::Str(self.parse_str()?)),
            b'[' => self.parse_arr(),
            b'{' => self.parse_obj(),
            b'-' | b'0'..=b'9' => self.parse_num(),
            _ => {
                self.p += 1;
                Err(self.err("unexpected character"))
            }
        }
    }
    fn expect(&mut self, word: &[u8]) -> Result<(), String> {
        if self.b[self.p..].starts_with(word) {
            self.p += word.len();
            Ok(())
        } else {
            Err(self.err("invalid literal"))
        }
    }
    fn parse_str(&mut self) -> Result<String, String> {
        self.p += 1;
        let mut out = String::new();
        while self.p < self.b.len() {
            let c = self.b[self.p];
            if c == b'"' {
                self.p += 1;
                return Ok(out);
            }
            if c == b'\\' {
                self.p += 1;
                if self.p >= self.b.len() {
                    return Err(self.err("bad escape"));
                }
                let e = self.b[self.p];
                self.p += 1;
                match e {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000c}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let cp = self.parse_hex4()?;
                        if (0xD800..0xDC00).contains(&cp)
                            && self.p + 6 <= self.b.len()
                            && self.b[self.p] == b'\\'
                            && self.b[self.p + 1] == b'u'
                        {
                            self.p += 2;
                            let low = self.parse_hex4()?;
                            if (0xDC00..0xE000).contains(&low) {
                                let full =
                                    0x10000 + ((cp - 0xD800) << 10) + (low - 0xDC00);
                                out.push(char::from_u32(full).unwrap_or('\u{FFFD}'));
                            } else {
                                out.push('\u{FFFD}');
                            }
                        } else {
                            out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                        }
                    }
                    _ => out.push(e as char),
                }
                continue;
            }
            // copy UTF-8 char
            let need = if c < 0x80 {
                1
            } else if c & 0xE0 == 0xC0 {
                2
            } else if c & 0xF0 == 0xE0 {
                3
            } else {
                4
            };
            let end = (self.p + need).min(self.b.len());
            out.push_str(&String::from_utf8_lossy(&self.b[self.p..end]));
            self.p = end;
        }
        Err(self.err("unterminated string"))
    }
    fn parse_hex4(&mut self) -> Result<u32, String> {
        if self.p + 4 > self.b.len() {
            return Err(self.err("bad unicode escape"));
        }
        let s = std::str::from_utf8(&self.b[self.p..self.p + 4]).map_err(|_| self.err("bad utf8"))?;
        let v = u32::from_str_radix(s, 16).map_err(|_| self.err("bad hex"))?;
        self.p += 4;
        Ok(v)
    }
    fn parse_num(&mut self) -> Result<Json, String> {
        let start = self.p;
        if self.b[self.p] == b'-' {
            self.p += 1;
        }
        while self.p < self.b.len()
            && (self.b[self.p].is_ascii_digit()
                || matches!(self.b[self.p], b'.' | b'e' | b'E' | b'+' | b'-'))
        {
            self.p += 1;
        }
        let s = std::str::from_utf8(&self.b[start..self.p]).unwrap_or("0");
        s.parse::<f64>()
            .map(Json::Num)
            .map_err(|_| self.err("bad number"))
    }
    fn parse_arr(&mut self) -> Result<Json, String> {
        self.p += 1;
        let mut arr = Vec::new();
        self.ws();
        if self.p < self.b.len() && self.b[self.p] == b']' {
            self.p += 1;
            return Ok(Json::Arr(arr));
        }
        loop {
            arr.push(self.parse()?);
            self.ws();
            if self.p >= self.b.len() {
                return Err(self.err("unterminated array"));
            }
            match self.b[self.p] {
                b',' => {
                    self.p += 1;
                }
                b']' => {
                    self.p += 1;
                    return Ok(Json::Arr(arr));
                }
                _ => return Err(self.err("expected , or ]")),
            }
        }
    }
    fn parse_obj(&mut self) -> Result<Json, String> {
        self.p += 1;
        let mut pairs = Vec::new();
        self.ws();
        if self.p < self.b.len() && self.b[self.p] == b'}' {
            self.p += 1;
            return Ok(Json::Obj(pairs));
        }
        loop {
            self.ws();
            if self.p >= self.b.len() || self.b[self.p] != b'"' {
                return Err(self.err("expected string key"));
            }
            let key = self.parse_str()?;
            self.ws();
            if self.p >= self.b.len() || self.b[self.p] != b':' {
                return Err(self.err("expected :"));
            }
            self.p += 1;
            let val = self.parse()?;
            pairs.push((key, val));
            self.ws();
            if self.p >= self.b.len() {
                return Err(self.err("unterminated object"));
            }
            match self.b[self.p] {
                b',' => {
                    self.p += 1;
                }
                b'}' => {
                    self.p += 1;
                    return Ok(Json::Obj(pairs));
                }
                _ => return Err(self.err("expected , or }")),
            }
        }
    }
}

pub fn parse(s: &str) -> Result<Json, String> {
    let mut p = Parser {
        b: s.as_bytes(),
        p: 0,
    };
    let v = p.parse()?;
    p.ws();
    if p.p != p.b.len() {
        return Err(p.err("trailing characters"));
    }
    Ok(v)
}
