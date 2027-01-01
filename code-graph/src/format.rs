use std::io;
use std::path::Path;

pub const MAGIC: [u8; 8] = *b"CGPH0001";
pub const HEADER_SIZE: usize = 192;
pub const FILE_REC_SIZE: usize = 64;
pub const SYM_REC_SIZE: usize = 32;
pub const EDGE_REC_SIZE: usize = 32;
pub const NONE: u32 = u32::MAX;

pub const KIND_FUNCTION: u8 = 1;
pub const KIND_METHOD: u8 = 2;
pub const KIND_CLASS: u8 = 3;
pub const KIND_STRUCT: u8 = 4;
pub const KIND_INTERFACE: u8 = 5;
pub const KIND_TRAIT: u8 = 6;
pub const KIND_ENUM: u8 = 7;
pub const KIND_TYPE: u8 = 8;
pub const KIND_CONST: u8 = 9;
pub const KIND_VAR: u8 = 10;
pub const KIND_FIELD: u8 = 11;
pub const KIND_MODULE: u8 = 12;
pub const KIND_MACRO: u8 = 13;

pub fn kind_name(k: u8) -> &'static str {
    match k {
        KIND_FUNCTION => "function",
        KIND_METHOD => "method",
        KIND_CLASS => "class",
        KIND_STRUCT => "struct",
        KIND_INTERFACE => "interface",
        KIND_TRAIT => "trait",
        KIND_ENUM => "enum",
        KIND_TYPE => "type",
        KIND_CONST => "const",
        KIND_VAR => "var",
        KIND_FIELD => "field",
        KIND_MODULE => "module",
        KIND_MACRO => "macro",
        _ => "symbol",
    }
}

pub fn kind_from_name(s: &str) -> Option<u8> {
    Some(match s {
        "function" | "func" => KIND_FUNCTION,
        "method" => KIND_METHOD,
        "class" => KIND_CLASS,
        "struct" => KIND_STRUCT,
        "interface" => KIND_INTERFACE,
        "trait" => KIND_TRAIT,
        "enum" => KIND_ENUM,
        "type" => KIND_TYPE,
        "const" => KIND_CONST,
        "var" => KIND_VAR,
        "field" => KIND_FIELD,
        "module" => KIND_MODULE,
        "macro" => KIND_MACRO,
        _ => return None,
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Lang {
    Go = 0,
    Ts = 1,
    Tsx = 2,
    Js = 3,
    Python = 4,
    Java = 5,
    CSharp = 6,
    Rust = 7,
    Ruby = 8,
    Php = 9,
    C = 10,
    Cpp = 11,
    Swift = 12,
    Kotlin = 13,
}

impl Lang {
    pub fn from_path(path: &str) -> Option<Lang> {
        let name = path.rsplit('/').next().unwrap_or(path);
        let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
        Some(match ext {
            "go" => Lang::Go,
            "ts" | "mts" | "cts" => Lang::Ts,
            "tsx" => Lang::Tsx,
            "js" | "jsx" | "mjs" | "cjs" => Lang::Js,
            "py" | "pyi" => Lang::Python,
            "java" => Lang::Java,
            "cs" => Lang::CSharp,
            "rs" => Lang::Rust,
            "rb" => Lang::Ruby,
            "php" => Lang::Php,
            "c" | "h" => Lang::C,
            "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => Lang::Cpp,
            "swift" => Lang::Swift,
            "kt" | "kts" => Lang::Kotlin,
            _ => return None,
        })
    }

    pub fn from_u8(v: u8) -> Lang {
        match v {
            0 => Lang::Go,
            1 => Lang::Ts,
            2 => Lang::Tsx,
            3 => Lang::Js,
            4 => Lang::Python,
            5 => Lang::Java,
            6 => Lang::CSharp,
            7 => Lang::Rust,
            8 => Lang::Ruby,
            9 => Lang::Php,
            10 => Lang::C,
            11 => Lang::Cpp,
            12 => Lang::Swift,
            _ => Lang::Kotlin,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Lang::Go => "go",
            Lang::Ts => "typescript",
            Lang::Tsx => "tsx",
            Lang::Js => "javascript",
            Lang::Python => "python",
            Lang::Java => "java",
            Lang::CSharp => "csharp",
            Lang::Rust => "rust",
            Lang::Ruby => "ruby",
            Lang::Php => "php",
            Lang::C => "c",
            Lang::Cpp => "cpp",
            Lang::Swift => "swift",
            Lang::Kotlin => "kotlin",
        }
    }
}

pub fn is_test_file(path: &str, lang: Lang) -> bool {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    let has_dir = |d: &str| lower.split('/').any(|p| p == d);
    match lang {
        Lang::Go => name.ends_with("_test.go"),
        Lang::Python => {
            name.starts_with("test_") && name.ends_with(".py")
                || name.ends_with("_test.py")
                || name == "tests.py"
        }
        Lang::Ts | Lang::Tsx | Lang::Js => {
            let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or(name);
            stem.ends_with(".test")
                || stem.ends_with(".spec")
                || stem.ends_with("-test")
                || stem.ends_with("_test")
                || stem.ends_with("-spec")
                || stem.ends_with("_spec")
                || has_dir("__tests__")
                || (lower.starts_with("test.") && !lower[..].contains('/'))
        }
        Lang::Java | Lang::Kotlin => {
            if lower.contains("src/main/") || lower.contains("src/commonmain/") {
                return false;
            }
            let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or(name);
            (stem.ends_with("test")
                || stem.ends_with("tests")
                || stem.ends_with("testcase")
                || stem.ends_with("itcase")
                || stem.ends_with("it"))
                && !stem.is_empty()
                || (stem.starts_with("test") && stem.len() > 4)
        }
        Lang::CSharp => name.ends_with("test.cs") || name.ends_with("tests.cs"),
        Lang::Rust => {
            name == "tests.rs"
                || path.split('/').any(|p| p == "tests")
                || lower.starts_with("tests/")
        }
        Lang::Ruby => {
            name.ends_with("_spec.rb")
                || name.ends_with("_test.rb")
                || (name.starts_with("test_") && name.ends_with(".rb") && has_dir("test"))
        }
        Lang::Php => name.ends_with("test.php"),
        Lang::Swift => name.ends_with("tests.swift"),
        Lang::C | Lang::Cpp => {
            name.ends_with("_test.cc")
                || name.ends_with("_test.cpp")
                || name.ends_with("_test.cxx")
                || name.ends_with("_unittest.cc")
        }
    }
}

pub fn get_u32(b: &[u8], off: usize) -> u32 {
    if off + 4 > b.len() {
        return 0;
    }
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

pub fn get_u64(b: &[u8], off: usize) -> u64 {
    if off + 8 > b.len() {
        return 0;
    }
    u64::from_le_bytes([
        b[off],
        b[off + 1],
        b[off + 2],
        b[off + 3],
        b[off + 4],
        b[off + 5],
        b[off + 6],
        b[off + 7],
    ])
}

#[cfg(unix)]
mod mmap_impl {
    use std::ffi::c_void;
    use std::fs::File;
    use std::os::unix::io::AsRawFd;
    use std::ptr;

    extern "C" {
        fn mmap(
            addr: *mut c_void,
            len: usize,
            prot: i32,
            flags: i32,
            fd: i32,
            offset: i64,
        ) -> *mut c_void;
        fn munmap(addr: *mut c_void, len: usize) -> i32;
    }

    const PROT_READ: i32 = 1;
    const MAP_PRIVATE: i32 = 2;

    pub struct Map {
        ptr: *mut u8,
        len: usize,
    }

    impl Map {
        pub fn open(path: &std::path::Path) -> std::io::Result<Map> {
            let file = File::open(path)?;
            let len = file.metadata()?.len() as usize;
            if len == 0 {
                return Ok(Map {
                    ptr: ptr::null_mut(),
                    len: 0,
                });
            }
            let p = unsafe {
                mmap(
                    ptr::null_mut(),
                    len,
                    PROT_READ,
                    MAP_PRIVATE,
                    file.as_raw_fd(),
                    0,
                )
            };
            if p == (-1isize) as *mut c_void || p.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            Ok(Map {
                ptr: p as *mut u8,
                len,
            })
        }

        pub fn as_slice(&self) -> &[u8] {
            if self.ptr.is_null() || self.len == 0 {
                &[]
            } else {
                unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
            }
        }
    }

    impl Drop for Map {
        fn drop(&mut self) {
            if !self.ptr.is_null() && self.len > 0 {
                unsafe {
                    munmap(self.ptr as *mut c_void, self.len);
                }
            }
        }
    }
}

#[cfg(not(unix))]
mod mmap_impl {
    pub struct Map {
        data: Vec<u8>,
    }

    impl Map {
        pub fn open(path: &std::path::Path) -> std::io::Result<Map> {
            let mut data = Vec::new();
            std::fs::File::open(path)?.read_to_end(&mut data)?;
            Ok(Map { data })
        }

        pub fn as_slice(&self) -> &[u8] {
            &self.data
        }
    }
}

pub struct Graph {
    map: mmap_impl::Map,
    pub n_strings: usize,
    strings_offsets_off: usize,
    strings_bytes_off: usize,
    pub n_files: usize,
    files_off: usize,
    pub n_symbols: usize,
    symbols_off: usize,
    pub n_edges: usize,
    edges_off: usize,
    sym_index_off: usize,
    fwd_off: usize,
    pub n_rev: usize,
    rev_off: usize,
    pub n_unres: usize,
    unres_off: usize,
    pub records_off: usize,
    pub records_len: usize,
    pub created_unix: u64,
}

impl Graph {
    pub fn open(path: &Path) -> io::Result<Graph> {
        let map = mmap_impl::Map::open(path)?;
        let data = map.as_slice();
        if data.len() < HEADER_SIZE || &data[0..8] != MAGIC {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "not a code-graph index",
            ));
        }
        let version = get_u32(data, 8);
        if version != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("unsupported index version {version}"),
            ));
        }
        let f = |i: usize| -> usize { get_u64(data, 16 + i * 8) as usize };
        let n_strings = f(0);
        let strings_offsets_off = f(1);
        let strings_bytes_off = f(2);
        let n_files = f(4);
        let files_off = f(5);
        let n_symbols = f(6);
        let symbols_off = f(7);
        let n_edges = f(8);
        let edges_off = f(9);
        let sym_index_off = f(10);
        let fwd_off = f(11);
        let n_rev = f(12);
        let rev_off = f(13);
        let n_unres = f(14);
        let unres_off = f(15);
        let records_off = f(16);
        let records_len = f(17);
        let created_unix = get_u64(data, 16 + 18 * 8);
        let data_len = data.len();
        if (n_files > 0 && files_off + n_files * FILE_REC_SIZE > data_len)
            || (n_symbols > 0 && symbols_off + n_symbols * SYM_REC_SIZE > data_len)
            || (n_edges > 0 && edges_off + n_edges * EDGE_REC_SIZE > data_len)
            || strings_offsets_off + (n_strings + 1) * 4 > data_len
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "corrupt code-graph index",
            ));
        }
        let _ = data;
        Ok(Graph {
            map,
            n_strings,
            strings_offsets_off,
            strings_bytes_off,
            n_files,
            files_off,
            n_symbols,
            symbols_off,
            n_edges,
            edges_off,
            sym_index_off,
            fwd_off,
            n_rev,
            rev_off,
            n_unres,
            unres_off,
            records_off,
            records_len,
            created_unix,
        })
    }

    pub fn data(&self) -> &[u8] {
        self.map.as_slice()
    }

    pub fn str(&self, id: u32) -> &str {
        let n = self.n_strings;
        let id = id as usize;
        if id >= n {
            return "";
        }
        let d = self.data();
        let start = get_u32(d, self.strings_offsets_off + id * 4) as usize;
        let end = get_u32(d, self.strings_offsets_off + (id + 1) * 4) as usize;
        let abs = self.strings_bytes_off + start;
        let a = abs.min(d.len());
        let b = (self.strings_bytes_off + end).min(d.len());
        std::str::from_utf8(&d[a..b.max(a)]).unwrap_or("")
    }

    pub fn opt_str(&self, id: u32) -> &str {
        if id == NONE {
            ""
        } else {
            self.str(id)
        }
    }

    pub fn file_path(&self, fid: u32) -> &str {
        let off = self.files_off + fid as usize * FILE_REC_SIZE;
        self.str(get_u32(self.data(), off))
    }

    pub fn file_lang(&self, fid: u32) -> Lang {
        let off = self.files_off + fid as usize * FILE_REC_SIZE;
        Lang::from_u8(get_u32(self.data(), off + 8) as u8)
    }

    pub fn file_sym_range(&self, fid: u32) -> (u32, u32) {
        let off = self.files_off + fid as usize * FILE_REC_SIZE;
        (
            get_u32(self.data(), off + 16),
            get_u32(self.data(), off + 20),
        )
    }

    pub fn file_flags(&self, fid: u32) -> u32 {
        let off = self.files_off + fid as usize * FILE_REC_SIZE;
        get_u32(self.data(), off + 12)
    }

    pub fn file_meta(&self, fid: u32) -> FileMeta {
        let off = self.files_off + fid as usize * FILE_REC_SIZE;
        let d = self.data();
        FileMeta {
            lang: get_u32(d, off + 8) as u8,
            sym_count: get_u32(d, off + 20),
            line_count: get_u32(d, off + 24),
            rec_off: get_u64(d, off + 32),
            rec_len: get_u32(d, off + 40),
            size: get_u64(d, off + 48),
            mtime: get_u64(d, off + 56),
        }
    }

    pub fn find_file(&self, path: &str) -> Option<u32> {
        let mut lo = 0usize;
        let mut hi = self.n_files;
        while lo < hi {
            let mid = (lo + hi) / 2;
            let p = self.file_path(mid as u32);
            match p.cmp(path) {
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
                std::cmp::Ordering::Equal => return Some(mid as u32),
            }
        }
        None
    }

    pub fn sym_name(&self, sid: u32) -> &str {
        let off = self.symbols_off + sid as usize * SYM_REC_SIZE;
        self.str(get_u32(self.data(), off))
    }

    pub fn sym_qual(&self, sid: u32) -> &str {
        let off = self.symbols_off + sid as usize * SYM_REC_SIZE;
        self.opt_str(get_u32(self.data(), off + 4))
    }

    pub fn sym_sig(&self, sid: u32) -> &str {
        let off = self.symbols_off + sid as usize * SYM_REC_SIZE;
        self.opt_str(get_u32(self.data(), off + 8))
    }

    pub fn sym_file(&self, sid: u32) -> u32 {
        let off = self.symbols_off + sid as usize * SYM_REC_SIZE;
        get_u32(self.data(), off + 12)
    }

    pub fn sym_line(&self, sid: u32) -> u32 {
        let off = self.symbols_off + sid as usize * SYM_REC_SIZE;
        get_u32(self.data(), off + 16)
    }

    pub fn sym_end_line(&self, sid: u32) -> u32 {
        let off = self.symbols_off + sid as usize * SYM_REC_SIZE;
        get_u32(self.data(), off + 20)
    }

    pub fn sym_kind(&self, sid: u32) -> u8 {
        let off = self.symbols_off + sid as usize * SYM_REC_SIZE;
        get_u32(self.data(), off + 24) as u8
    }

    pub fn edge(&self, eid: u32) -> Edge {
        let off = self.edges_off + eid as usize * EDGE_REC_SIZE;
        let d = self.data();
        Edge {
            src: get_u32(d, off),
            dst: get_u32(d, off + 4),
            name_id: get_u32(d, off + 8),
            qual_id: get_u32(d, off + 12),
            file_id: get_u32(d, off + 16),
            line: get_u32(d, off + 20),
        }
    }

    fn sym_index_pair(&self, i: usize) -> (u32, u32) {
        let off = self.sym_index_off + i * 8;
        (get_u32(self.data(), off), get_u32(self.data(), off + 4))
    }

    pub fn find_symbols(&self, name: &str) -> Vec<u32> {
        let mut lo = 0usize;
        let mut hi = self.n_symbols;
        while lo < hi {
            let mid = (lo + hi) / 2;
            let (nid, _) = self.sym_index_pair(mid);
            if self.str(nid) < name {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let mut out = Vec::new();
        let mut i = lo;
        while i < self.n_symbols {
            let (nid, sid) = self.sym_index_pair(i);
            if self.str(nid) != name {
                break;
            }
            out.push(sid);
            i += 1;
        }
        if out.is_empty() {
            // Qualified name lookup: "Owner.name" or "Owner::name"
            let (owner, base) = if let Some((a, b)) = name.rsplit_once("::") {
                (a, b)
            } else if let Some((a, b)) = name.rsplit_once('.') {
                (a, b)
            } else if let Some((a, b)) = name.rsplit_once('/') {
                (a, b)
            } else {
                return out;
            };
            let owner_base = owner.rsplit("::").next().unwrap_or(owner);
            let owner_base = owner_base.rsplit('.').next().unwrap_or(owner_base);
            for sid in self.find_symbols(base) {
                if self.sym_qual(sid) == owner || self.sym_qual(sid) == owner_base {
                    out.push(sid);
                }
            }
        }
        out
    }

    pub fn forward_edges(&self, src: u32) -> Vec<u32> {
        let d = self.data();
        let key = |i: usize| -> u32 {
            let eid = get_u32(d, self.fwd_off + i * 4);
            self.edge(eid).src
        };
        let mut lo = 0usize;
        let mut hi = self.n_edges;
        while lo < hi {
            let mid = (lo + hi) / 2;
            if key(mid) < src {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let mut out = Vec::new();
        let mut i = lo;
        while i < self.n_edges {
            let eid = get_u32(d, self.fwd_off + i * 4);
            if self.edge(eid).src != src {
                break;
            }
            out.push(eid);
            i += 1;
        }
        out
    }

    pub fn reverse_edges_resolved(&self, dst: u32) -> Vec<u32> {
        let d = self.data();
        let key = |i: usize| -> u32 {
            let eid = get_u32(d, self.rev_off + i * 4);
            self.edge(eid).dst
        };
        let mut lo = 0usize;
        let mut hi = self.n_rev;
        while lo < hi {
            let mid = (lo + hi) / 2;
            if key(mid) < dst {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let mut out = Vec::new();
        let mut i = lo;
        while i < self.n_rev {
            let eid = get_u32(d, self.rev_off + i * 4);
            if self.edge(eid).dst != dst {
                break;
            }
            out.push(eid);
            i += 1;
        }
        out
    }

    pub fn reverse_edges_by_name(&self, name: &str) -> Vec<u32> {
        let d = self.data();
        let key = |i: usize| -> &str {
            let eid = get_u32(d, self.unres_off + i * 4);
            self.str(self.edge(eid).name_id)
        };
        let mut lo = 0usize;
        let mut hi = self.n_unres;
        while lo < hi {
            let mid = (lo + hi) / 2;
            if key(mid) < name {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let mut out = Vec::new();
        let mut i = lo;
        while i < self.n_unres {
            let eid = get_u32(d, self.unres_off + i * 4);
            if self.str(self.edge(eid).name_id) != name {
                break;
            }
            out.push(eid);
            i += 1;
        }
        out
    }

    pub fn records(&self) -> &[u8] {
        let a = self.records_off.min(self.data().len());
        let b = (self.records_off + self.records_len).min(self.data().len());
        &self.data()[a..b]
    }

}

#[derive(Clone, Copy, Default)]
pub struct FileMeta {
    pub lang: u8,
    pub sym_count: u32,
    pub line_count: u32,
    pub rec_off: u64,
    pub rec_len: u32,
    pub size: u64,
    pub mtime: u64,
}

pub struct Edge {
    pub src: u32,
    pub dst: u32,
    pub name_id: u32,
    pub qual_id: u32,
    pub file_id: u32,
    pub line: u32,
}
