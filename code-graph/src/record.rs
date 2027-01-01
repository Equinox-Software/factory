use crate::format::NONE;

pub const SYM_FUNCTION: u8 = 1;
pub const SYM_METHOD: u8 = 2;
pub const SYM_CLASS: u8 = 3;
pub const SYM_STRUCT: u8 = 4;
pub const SYM_INTERFACE: u8 = 5;
pub const SYM_TRAIT: u8 = 6;
pub const SYM_ENUM: u8 = 7;
pub const SYM_TYPE: u8 = 8;
pub const SYM_CONST: u8 = 9;
pub const SYM_VAR: u8 = 10;
pub const SYM_FIELD: u8 = 11;
pub const SYM_MODULE: u8 = 12;
pub const SYM_MACRO: u8 = 13;

#[derive(Clone, Debug, Default)]
pub struct ExtractedSymbol {
    pub name: String,
    pub qual: String,
    pub kind: u8,
    pub line: u32,
    pub end_line: u32,
    pub signature: String,
}

#[derive(Clone, Debug)]
pub struct ExtractedCall {
    pub name: String,
    pub qual: String,
    pub line: u32,
    pub src: u32,
}

#[derive(Clone, Debug)]
pub struct Import {
    pub alias: String,
    pub module: String,
    pub symbol: String,
}

#[derive(Clone, Debug, Default)]
pub struct ExtractedFile {
    pub lang: u8,
    pub package: String,
    pub symbols: Vec<ExtractedSymbol>,
    pub calls: Vec<ExtractedCall>,
    pub imports: Vec<Import>,
}

fn put_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put_str(out: &mut Vec<u8>, s: &str) {
    put_u32(out, s.len() as u32);
    out.extend_from_slice(s.as_bytes());
}

pub fn encode(f: &ExtractedFile) -> Vec<u8> {
    let mut out = Vec::with_capacity(128 + f.symbols.len() * 48 + f.calls.len() * 32);
    out.push(f.lang);
    put_str(&mut out, &f.package);
    put_u32(&mut out, f.imports.len() as u32);
    for im in &f.imports {
        put_str(&mut out, &im.alias);
        put_str(&mut out, &im.module);
        put_str(&mut out, &im.symbol);
    }
    put_u32(&mut out, f.symbols.len() as u32);
    for s in &f.symbols {
        put_str(&mut out, &s.name);
        put_str(&mut out, &s.qual);
        put_str(&mut out, &s.signature);
        out.push(s.kind);
        put_u32(&mut out, s.line);
        put_u32(&mut out, s.end_line);
    }
    put_u32(&mut out, f.calls.len() as u32);
    for c in &f.calls {
        put_str(&mut out, &c.name);
        put_str(&mut out, &c.qual);
        put_u32(&mut out, c.line);
        put_u32(&mut out, c.src);
    }
    out
}

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Reader<'a> {
    fn new(b: &'a [u8]) -> Self {
        Reader { b, p: 0 }
    }
    fn u32(&mut self) -> u32 {
        if self.p + 4 > self.b.len() {
            self.p = self.b.len();
            return 0;
        }
        let v = u32::from_le_bytes([
            self.b[self.p],
            self.b[self.p + 1],
            self.b[self.p + 2],
            self.b[self.p + 3],
        ]);
        self.p += 4;
        v
    }
    fn byte(&mut self) -> u8 {
        if self.p >= self.b.len() {
            return 0;
        }
        let v = self.b[self.p];
        self.p += 1;
        v
    }
    fn str(&mut self) -> String {
        let len = self.u32() as usize;
        if self.p + len > self.b.len() {
            let s = String::from_utf8_lossy(&self.b[self.p..]).into_owned();
            self.p = self.b.len();
            return s;
        }
        let s = String::from_utf8_lossy(&self.b[self.p..self.p + len]).into_owned();
        self.p += len;
        s
    }
}

pub fn decode(b: &[u8]) -> ExtractedFile {
    let mut r = Reader::new(b);
    let lang = r.byte();
    let package = r.str();
    let ni = r.u32() as usize;
    let mut imports = Vec::with_capacity(ni.min(4096));
    for _ in 0..ni {
        imports.push(Import {
            alias: r.str(),
            module: r.str(),
            symbol: r.str(),
        });
    }
    let ns = r.u32() as usize;
    let mut symbols = Vec::with_capacity(ns.min(65536));
    for _ in 0..ns {
        symbols.push(ExtractedSymbol {
            name: r.str(),
            qual: r.str(),
            signature: r.str(),
            kind: r.byte(),
            line: r.u32(),
            end_line: r.u32(),
        });
    }
    let nc = r.u32() as usize;
    let mut calls = Vec::with_capacity(nc.min(65536));
    for _ in 0..nc {
        calls.push(ExtractedCall {
            name: r.str(),
            qual: r.str(),
            line: r.u32(),
            src: r.u32(),
        });
    }
    ExtractedFile {
        lang,
        package,
        symbols,
        calls,
        imports,
    }
}

pub fn decode_symbols_only(b: &[u8]) -> (u8, String, Vec<ExtractedSymbol>) {
    let mut r = Reader::new(b);
    let lang = r.byte();
    let package = r.str();
    let ni = r.u32() as usize;
    for _ in 0..ni {
        r.str();
        r.str();
        r.str();
    }
    let ns = r.u32() as usize;
    let mut symbols = Vec::with_capacity(ns.min(65536));
    for _ in 0..ns {
        symbols.push(ExtractedSymbol {
            name: r.str(),
            qual: r.str(),
            signature: r.str(),
            kind: r.byte(),
            line: r.u32(),
            end_line: r.u32(),
        });
    }
    (lang, package, symbols)
}

pub const SRC_FILE: u32 = NONE;
