//! Local lexical retrieval. The FTS token column is separate from the excerpt so
//! a citation always contains original text, not normalized search terms.
use anyhow::{Context, Result, anyhow, ensure};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Document {
    pub id: i64,
    pub name: String,
    pub size: usize,
    pub chunks: usize,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hit {
    pub id: i64,
    pub name: String,
    pub chunk: usize,
    pub text: String,
    /// Score within the selected retrieval mode. Never a probability.
    pub score: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub similarity: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyword_rank: Option<usize>,
}

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS rag_documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            size INTEGER NOT NULL,
            chunks INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            body TEXT NOT NULL
         );
         CREATE VIRTUAL TABLE IF NOT EXISTS rag_fts USING fts5(
            tokens, doc_id UNINDEXED, part UNINDEXED, excerpt UNINDEXED
         );",
    )?;
    Ok(())
}

fn document(row: &Row<'_>) -> rusqlite::Result<Document> {
    Ok(Document {
        id: row.get(0)?,
        name: row.get(1)?,
        size: row.get(2)?,
        chunks: row.get(3)?,
        created_at: row.get(4)?,
    })
}

pub fn list(db: &Connection) -> Result<Vec<Document>> {
    let mut stmt = db.prepare(
        "SELECT id,name,size,chunks,created_at FROM rag_documents
         ORDER BY created_at DESC,id DESC",
    )?;
    Ok(stmt
        .query_map([], document)?
        .collect::<rusqlite::Result<_>>()?)
}

pub fn get(db: &Connection, id: i64) -> Result<Option<(Document, String)>> {
    Ok(db
        .query_row(
            "SELECT id,name,size,chunks,created_at,body FROM rag_documents WHERE id=?1",
            [id],
            |row| Ok((document(row)?, row.get(5)?)),
        )
        .optional()?)
}

pub fn delete(db: &Connection, id: i64) -> Result<bool> {
    let tx = db.unchecked_transaction()?;
    let removed = tx.execute("DELETE FROM rag_documents WHERE id=?1", [id])? > 0;
    if removed {
        tx.execute("DELETE FROM rag_fts WHERE doc_id=?1", [id])?;
    }
    tx.commit()?;
    Ok(removed)
}

fn extract(name: &str, bytes: &[u8]) -> Result<String> {
    ensure!(
        !name.is_empty()
            && name.len() <= 255
            && !name.contains(['/', '\\'])
            && !name.chars().any(char::is_control),
        "请使用有效的文件名"
    );
    ensure!(bytes.len() <= 10 * 1024 * 1024, "单个文件不能超过 10 MiB");
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    let body = match ext.as_str() {
        "pdf" => {
            ensure!(bytes.starts_with(b"%PDF-"), "无效的 PDF 文件");
            // Some unsupported PDFs cause the parser to panic instead of returning Err.
            std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(bytes))
                .map_err(|_| anyhow!("无法解析 PDF，请尝试导出为文本后再导入"))?
                .map_err(|_| anyhow!("PDF 解析失败，请检查文件是否损坏或加密"))?
        }
        "md" | "markdown" | "txt" => std::str::from_utf8(bytes)
            .context("请将文件保存为 UTF-8 编码后再导入")?
            .trim_start_matches('\u{feff}')
            .to_owned(),
        _ => anyhow::bail!("支持 Markdown、TXT 和含文本层的 PDF 文件"),
    };
    ensure!(body.len() <= 8 * 1024 * 1024, "提取后的正文不能超过 8 MiB");
    ensure!(!body.contains('\0'), "正文中含有无效字符");
    ensure!(
        body.chars().any(char::is_alphanumeric),
        "未提取到可检索文本，扫描版 PDF 请先完成 OCR"
    );
    Ok(body)
}

// Split at a paragraph or sentence near the end of each window. Overlap also
// preserves phrases that straddle a hard cut in text without punctuation.
fn split_window(mut rest: &str) -> Vec<&str> {
    const WINDOW: usize = 720;
    const OVERLAP: usize = 90;
    let mut parts = Vec::new();
    while !rest.is_empty() {
        let hard = rest.char_indices().nth(WINDOW).map(|(i, _)| i);
        let end = if let Some(end) = hard {
            let start = rest.char_indices().nth(WINDOW * 2 / 3).unwrap().0;
            let tail = &rest[start..end];
            tail.rsplit_once('\n')
                .or_else(|| tail.rsplit_once(['。', '！', '？', '.', '?', '!']))
                .or_else(|| tail.rsplit_once(char::is_whitespace))
                .map_or(end, |(_, suffix)| end - suffix.len())
        } else {
            rest.len()
        };
        let part = rest[..end].trim();
        if !part.is_empty() {
            parts.push(part);
        }
        if end == rest.len() {
            break;
        }
        let next = rest[..end].char_indices().rev().nth(OVERLAP - 1).unwrap().0;
        rest = &rest[next..];
    }
    parts
}

// Preserve headings with the paragraphs that follow. Mixing unrelated
// topics into the same vector can drown out a short but relevant answer.
fn split(text: &str) -> Vec<&str> {
    let mut parts = vec![];
    let mut start = 0;
    let mut offset = 0;
    let mut body = false;
    let mut code = false;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            code = !code
        }
        let hashes = trimmed.bytes().take_while(|b| *b == b'#').count();
        let heading = !code && (1..=6).contains(&hashes) && trimmed[hashes..].starts_with(' ');
        if heading && body && offset - start >= 32 {
            parts.extend(split_window(text[start..offset].trim()));
            start = offset;
            body = false;
        }
        if !trimmed.is_empty() && !heading {
            body = true
        }
        offset += line.len();
    }
    parts.extend(split_window(text[start..].trim()));
    parts
}

fn cjk(c: char) -> bool {
    matches!(c as u32, 0x3040..=0x30ff | 0x3400..=0x4dbf | 0x4e00..=0x9fff |
        0xf900..=0xfaff | 0x20000..=0x323af)
}

// SQLite's unicode61 tokenizer treats adjacent Han characters as one long
// word. Add overlapping two-character terms to make substring lookup work.
// Single characters are indexed too, but only used for a single-character query.
fn tokenize(text: &str, singles: bool) -> String {
    let mut out = String::new();
    let mut prev_han = None;
    let mut in_word = false;
    for ch in text.chars() {
        let word = ch.is_alphanumeric() && !cjk(ch);
        if in_word && !word {
            out.push(' ');
        }
        if word {
            out.extend(ch.to_lowercase());
        }
        in_word = word;
        if cjk(ch) {
            if let Some(prev) = prev_han {
                out.push(prev);
                out.push(ch);
                out.push(' ');
            }
            if singles {
                out.push(ch);
                out.push(' ');
            }
            prev_han = Some(ch);
        } else {
            prev_han = None;
        }
    }
    out
}

pub fn import(db: &mut Connection, name: &str, bytes: &[u8]) -> Result<Document> {
    let name = name.trim();
    let text = extract(name, bytes)?;
    let parts = split(text.trim());
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    // Avoid scanning the unindexed doc_id column on every new import.
    let previous: Option<i64> = tx
        .query_row("SELECT id FROM rag_documents WHERE name=?1", [name], |r| {
            r.get(0)
        })
        .optional()?;
    if let Some(id) = previous {
        tx.execute("DELETE FROM rag_fts WHERE doc_id=?1", [id])?;
    }
    let doc = tx.query_row(
        "INSERT INTO rag_documents(name,size,chunks,created_at,body)
         VALUES (?1,?2,?3,unixepoch(),?4)
         ON CONFLICT(name) DO UPDATE SET size=excluded.size,chunks=excluded.chunks,
             created_at=excluded.created_at,body=excluded.body
         RETURNING id,name,size,chunks,created_at",
        params![name, bytes.len(), parts.len(), text],
        document,
    )?;
    {
        let mut stmt =
            tx.prepare("INSERT INTO rag_fts(tokens,doc_id,part,excerpt) VALUES (?1,?2,?3,?4)")?;
        for (i, part) in parts.into_iter().enumerate() {
            stmt.execute(params![tokenize(part, true), doc.id, i + 1, part])?;
        }
    }
    tx.commit()?;
    Ok(doc)
}

fn stopword(s: &str) -> bool {
    const STOPWORDS: &[&str] = &[
        "如何", "什么", "是什", "些什", "怎么", "么样", "哪些", "请问", "多少", "是否", "的是",
        "可以", "怎样", "能否", "a", "an", "the", "how", "what", "is", "in", "do", "to", "can",
        "of", "and", "are", "i", "my", "for", "where", "which", "does", "when", "you", "your",
    ];
    STOPWORDS.contains(&s)
}

#[cfg(test)]
fn search(db: &Connection, query: &str, k: usize) -> Result<Vec<Hit>> {
    keywords(db, query, k, &[])
}
pub fn keywords(db: &Connection, query: &str, k: usize, ids: &[i64]) -> Result<Vec<Hit>> {
    let query = query.trim();
    if k == 0 || query.is_empty() {
        return Ok(Vec::new());
    }
    ensure!(query.len() <= 32_768, "检索问题过长");
    let terms = tokenize(
        query,
        query.chars().filter(|c| c.is_alphanumeric()).count() == 1,
    );
    let mut unique = Vec::new();
    for term in terms.split_whitespace() {
        if !stopword(term) && !unique.contains(&term) {
            unique.push(term);
        }
        if unique.len() == 64 {
            break;
        }
    }
    if unique.is_empty() {
        return Ok(Vec::new());
    }
    // Tokens are alphanumeric only. Quoting also prevents operators such as
    // AND / NOT / NEAR in the user's question changing the MATCH expression.
    let expr = format!("\"{}\"", unique.join("\" OR \""));
    let mut stmt = db.prepare(
        "SELECT d.id,d.name,f.part,f.excerpt,-f.rank
         FROM rag_fts AS f JOIN rag_documents AS d ON d.id=f.doc_id
         WHERE rag_fts MATCH ?1 AND (?3='[]' OR d.id IN(SELECT value FROM json_each(?3)))
         ORDER BY f.rank,f.rowid LIMIT ?2",
    )?;
    let hits = stmt.query_map(
        params![expr, k.min(100), serde_json::to_string(ids)?],
        |row| {
            Ok(Hit {
                id: row.get(0)?,
                name: row.get(1)?,
                chunk: row.get(2)?,
                text: row.get(3)?,
                score: row.get(4)?,
                similarity: None,
                keyword_rank: None,
            })
        },
    )?;
    let mut items = hits.collect::<rusqlite::Result<Vec<_>>>()?;
    for (i, item) in items.iter_mut().enumerate() {
        item.keyword_rank = Some(i + 1);
    }
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        db
    }

    #[test]
    fn bilingual_search_cites_original_text() -> Result<()> {
        let mut db = database();
        let body =
            "## 账户设置\n邀请团队成员时，需要指定角色。\nOnly administrators can invite members.";
        let doc = import(&mut db, "团队.md", body.as_bytes())?;
        import(&mut db, "faq.TXT", "如何恢复账号密码？".as_bytes())?;
        let results = search(&db, "如何邀请团队成员？", 4)?;
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, doc.id);
        assert_eq!(results[0].text, body);
        assert_eq!(results[0].chunk, 1);
        assert!(results[0].score > 0.);
        assert_eq!(
            search(&db, "how do I INVITE members?", 1)?[0].name,
            "团队.md"
        );
        assert_eq!(search(&db, "邀", 1)?[0].id, doc.id);
        assert!(search(&db, "如何修理飞机", 2)?.is_empty());
        assert!(search(&db, "!!!", 2)?.is_empty());
        assert!(search(&db, "team OR \"NOT* (NEAR", 2)?.is_empty());
        assert!(search(&db, "邀请", 0)?.is_empty());
        Ok(())
    }

    #[test]
    fn replacement_rollback_and_delete() -> Result<()> {
        let mut db = database();
        let doc = import(&mut db, "guide.md", b"old text")?;
        init(&db)?;
        db.execute_batch(
            "CREATE TRIGGER fail_update BEFORE UPDATE ON rag_documents
                          BEGIN SELECT RAISE(ABORT, 'failed test update'); END;",
        )?;
        assert!(import(&mut db, "guide.md", b"new version").is_err());
        assert_eq!(search(&db, "old", 1)?.len(), 1);
        assert_eq!(get(&db, doc.id)?.unwrap().1, "old text");
        db.execute_batch("DROP TRIGGER fail_update")?;
        let replacement = import(&mut db, "guide.md", b"new version")?;
        assert_eq!(replacement.id, doc.id);
        assert_eq!(list(&db)?.len(), 1);
        assert!(search(&db, "old", 1)?.is_empty());
        assert_eq!(search(&db, "new", 1)?.len(), 1);
        assert!(delete(&db, doc.id)?);
        assert!(!delete(&db, doc.id)?);
        assert!(search(&db, "new", 1)?.is_empty());
        assert!(get(&db, doc.id)?.is_none());
        assert!(list(&db)?.is_empty());
        Ok(())
    }

    #[test]
    fn sections_keep_their_own_evidence() {
        let guide = "# 入门指南\n\n## 找回密码\n请通过注册邮箱重设密码。\n\n## 差旅报销\n垫付票据的金额会打到工资账户。";
        let parts = split(guide);
        assert_eq!(parts.len(), 2);
        assert!(parts[0].contains("注册邮箱") && !parts[0].contains("报销"));
        assert!(parts[1].starts_with("## 差旅报销"));
    }

    #[test]
    fn chunking_preserves_multibyte_boundaries() -> Result<()> {
        let mut db = database();
        let text = format!("{}海底隧道{}", "雾".repeat(718), "船".repeat(201));
        let doc = import(&mut db, "report.txt", text.as_bytes())?;
        assert_eq!(doc.chunks, 2);
        assert_eq!(get(&db, doc.id)?.unwrap().1, text);
        let hits = search(&db, "隧道", 1)?;
        assert_eq!(hits[0].chunk, 2);
        assert!(hits[0].text.contains("海底隧道"));
        Ok(())
    }

    #[test]
    fn pdf_text_layer_is_searchable() -> Result<()> {
        use std::fmt::Write;

        // Produce a real, tiny text PDF without depending on external fixtures.
        let stream = "BT /F1 14 Tf 28 90 Td (Orchid order 8196) Tj ET";
        let mut pdf = String::from("%PDF-1.4\n");
        let mut xref = String::from("xref\n0 6\n0000000000 65535 f \n");
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400]
             /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            &format!(
                "<< /Length {} >>\nstream\n{stream}\nendstream",
                stream.len()
            ),
        ];
        for (i, obj) in objects.iter().enumerate() {
            writeln!(xref, "{:010} 00000 n ", pdf.len())?;
            writeln!(pdf, "{} 0 obj\n{obj}\nendobj", i + 1)?;
        }
        let offset = pdf.len();
        writeln!(
            pdf,
            "{xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF"
        )?;
        let mut db = database();
        import(&mut db, "order.pdf", pdf.as_bytes())?;
        assert!(search(&db, "Orchid", 1)?[0].text.contains("8196"));
        Ok(())
    }

    #[test]
    fn invalid_input_does_not_create_documents() -> Result<()> {
        let mut db = database();
        for (name, bytes) in [
            ("empty.md", b"\n ".as_slice()),
            ("invalid.txt", b"\xFF"),
            ("bad.pdf", b"not a PDF"),
            ("../notes.md", b"bad name"),
            ("script.js", b"not supported"),
        ] {
            assert!(import(&mut db, name, bytes).is_err());
        }
        assert!(list(&db)?.is_empty());
        Ok(())
    }
}
