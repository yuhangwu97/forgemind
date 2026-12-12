//! Local retrieval paths. All paths filter the allowed documents before ranking.
//! Vector scores are cosine similarities, hybrid scores are reciprocal rank sums.
use crate::{
    App,
    embedding::{self, DIM, MODEL_ID},
    rag::{self, Hit},
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Copy, Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Keyword,
    Semantic,
    Hybrid,
}
impl Mode {
    pub fn label(self) -> &'static str {
        match self {
            Self::Keyword => "关键词检索",
            Self::Semantic => "语义检索",
            Self::Hybrid => "混合检索",
        }
    }
}

pub fn validate_ids(ids: &[i64]) -> Result<()> {
    ensure!(
        ids.len() <= 2048 && ids.iter().all(|x| *x > 0),
        "最多选择 2048 份有效文档"
    );
    ensure!(
        ids.iter().collect::<HashSet<_>>().len() == ids.len(),
        "文档范围包含重复编号"
    );
    Ok(())
}
pub fn check_scope(db: &Connection, ids: &[i64]) -> Result<()> {
    validate_ids(ids)?;
    if !ids.is_empty() {
        let count: usize = db.query_row(
            "SELECT count(*) FROM rag_documents WHERE id IN(SELECT value FROM json_each(?))",
            [serde_json::to_string(ids)?],
            |r| r.get(0),
        )?;
        ensure!(
            count == ids.len(),
            "限定范围内有文档已删除，请重新选择并保存。"
        );
    }
    Ok(())
}

pub fn init(db: &Connection) -> Result<()> {
    // A content update must retire the old vectors in the same transaction
    // as the document. This also holds if a v0.1 client writes to this DB.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS rag_vectors(
             rid INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL,
             model TEXT NOT NULL, vector BLOB NOT NULL
         );
         CREATE INDEX IF NOT EXISTS vectors_by_doc ON rag_vectors(doc_id,model);
         CREATE TRIGGER IF NOT EXISTS forget_deleted_vectors AFTER DELETE ON rag_documents
             BEGIN DELETE FROM rag_vectors WHERE doc_id=OLD.id; END;
         CREATE TRIGGER IF NOT EXISTS forget_replaced_vectors AFTER UPDATE OF body ON rag_documents
             BEGIN DELETE FROM rag_vectors WHERE doc_id=OLD.id; END;",
    )?;
    Ok(())
}

pub fn stats(db: &Connection) -> Result<HashMap<i64, usize>> {
    let mut stmt =
        db.prepare("SELECT doc_id,count(*) FROM rag_vectors WHERE model=? GROUP BY doc_id")?;
    Ok(stmt
        .query_map([MODEL_ID], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}
struct Pending {
    row: i64,
    doc: i64,
    text: String,
}
fn pending(db: &Connection, after: i64) -> Result<Vec<Pending>> {
    let mut statement = db.prepare(
        "SELECT f.rowid,f.doc_id,f.excerpt FROM rag_fts f
         LEFT JOIN rag_vectors v ON v.rid=f.rowid AND v.model=?1
         WHERE f.rowid>?2 AND v.rid IS NULL ORDER BY f.rowid LIMIT 4",
    )?;
    Ok(statement
        .query_map(params![MODEL_ID, after], |r| {
            Ok(Pending {
                row: r.get(0)?,
                doc: r.get(1)?,
                text: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

fn store(db: &mut Connection, parts: &[Pending], vectors: &[Vec<f32>]) -> Result<usize> {
    ensure!(parts.len() == vectors.len(), "片段和向量数量不匹配");
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut n = 0;
    for (part, vec) in parts.iter().zip(vectors) {
        ensure!(vec.len() == DIM, "向量维数不匹配");
        let bytes: Vec<u8> = vec.iter().flat_map(|v| v.to_le_bytes()).collect();
        // Recheck content: FTS rowids can be reused after a delete/re-import
        // while an HTTP embedding request is running.
        n += tx.execute(
            "INSERT OR REPLACE INTO rag_vectors(rid,doc_id,model,vector)
          SELECT rowid,doc_id,?1,?2 FROM rag_fts
          WHERE rowid=?3 AND doc_id=?4 AND excerpt=?5",
            params![MODEL_ID, bytes, part.row, part.doc, part.text],
        )?;
    }
    tx.commit()?;
    Ok(n)
}

#[derive(Default)]
pub struct Index {
    event: tokio::sync::Notify,
    lock: tokio::sync::Mutex<()>,
    pub error: tokio::sync::RwLock<Option<String>>,
}
impl Index {
    pub fn notify(&self) {
        self.event.notify_one()
    }
    pub fn running(&self) -> bool {
        self.lock.try_lock().is_err()
    }
    pub async fn worker(app: App) {
        loop {
            app.index.event.notified().await;
            if let Err(err) = app.index.fill(&app).await {
                eprintln!("ForgeMind 向量索引：{err}");
            }
        }
    }
    pub async fn fill(&self, app: &App) -> Result<usize> {
        let _guard = self.lock.lock().await;
        *self.error.write().await = None;
        let result = fill_index(app).await;
        if let Err(e) = &result {
            *self.error.write().await = Some(e.to_string())
        }
        result
    }
}
fn client(app: &App) -> Result<&embedding::Embedder> {
    app.embedder
        .as_ref()
        .context("未启用本机向量服务，请配置 FORGEMIND_EMBED_PORT 或使用关键词检索。")
}
async fn fill_index(app: &App) -> Result<usize> {
    let embedder = client(app)?;
    let mut after = 0;
    let mut total = 0;
    loop {
        let batch = app.db(move |db| pending(db, after)).await?;
        let Some(end) = batch.last() else {
            return Ok(total);
        };
        after = end.row;
        let texts = batch.iter().map(|p| p.text.clone()).collect::<Vec<_>>();
        let embeddings = embedder.documents(&texts).await?;
        total += app.db(move |db| store(db, &batch, &embeddings)).await?;
    }
}

fn dot(bytes: &[u8], query: &[f32]) -> Result<f32> {
    ensure!(
        query.len() == DIM && bytes.len() == DIM * 4,
        "向量索引损坏，请重新导入对应文档"
    );
    let score = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .zip(query)
        .map(|(b, x)| f32::from_le_bytes(*b) * x)
        .sum::<f32>();
    ensure!(score.is_finite(), "向量索引数据无效");
    Ok(score.clamp(-1., 1.))
}

// A soft floor for this particular normalized embedding model. It filters weak
// matches but it is not a guarantee that a document answers the question.
const MIN_COSINE: f32 = 0.42;
fn semantic(db: &Connection, query: &[f32], ids: &[i64], k: usize) -> Result<Vec<Hit>> {
    let scope = serde_json::to_string(ids)?;
    let total: usize = db.query_row(
        "SELECT coalesce(sum(chunks),0) FROM rag_documents
        WHERE ?1='[]' OR id IN(SELECT value FROM json_each(?1))",
        [&scope],
        |r| r.get(0),
    )?;
    let mut stmt = db.prepare(
        "SELECT rid,vector FROM rag_vectors WHERE model=?1
        AND (?2='[]' OR doc_id IN(SELECT value FROM json_each(?2)))",
    )?;
    let mut cursor = stmt.query(params![MODEL_ID, scope])?;
    let mut scored = vec![];
    let mut count = 0;
    while let Some(r) = cursor.next()? {
        count += 1;
        let score = dot(r.get_ref(1)?.as_blob()?, query)?;
        if score >= MIN_COSINE {
            scored.push((score, r.get::<_, i64>(0)?))
        }
    }
    ensure!(
        count == total,
        "所选文档的向量索引尚未就绪（{count}/{total}）。请在知识库查看进度或补齐向量。"
    );
    scored.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    let mut stmt = db.prepare(
        "SELECT d.id,d.name,f.part,f.excerpt
        FROM rag_fts f JOIN rag_documents d ON d.id=f.doc_id WHERE f.rowid=?",
    )?;
    Ok(scored
        .into_iter()
        .take(k)
        .map(|(score, rid)| {
            stmt.query_row([rid], |r| {
                Ok(Hit {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    chunk: r.get(2)?,
                    text: r.get(3)?,
                    score: score.into(),
                    similarity: Some(score),
                    keyword_rank: None,
                })
            })
        })
        .collect::<rusqlite::Result<_>>()?)
}

fn fuse(words: Vec<Hit>, vectors: Vec<Hit>, k: usize) -> Vec<Hit> {
    let mut map = HashMap::new();
    for (i, mut h) in words.into_iter().enumerate() {
        h.score = 1. / (21. + i as f64);
        map.insert((h.id, h.chunk), h);
    }
    for (i, mut v) in vectors.into_iter().enumerate() {
        v.score = 1. / (21. + i as f64);
        map.entry((v.id, v.chunk))
            .and_modify(|h| {
                h.score += v.score;
                h.similarity = v.similarity;
            })
            .or_insert(v);
    }
    let mut results = map.into_values().collect::<Vec<_>>();
    results.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| {
                a.keyword_rank
                    .unwrap_or(usize::MAX)
                    .cmp(&b.keyword_rank.unwrap_or(usize::MAX))
            })
            .then_with(|| (a.id, a.chunk).cmp(&(b.id, b.chunk)))
    });
    results.truncate(k);
    results
}
pub async fn search(
    app: &App,
    query: String,
    k: usize,
    mode: Mode,
    ids: Vec<i64>,
) -> Result<Vec<Hit>> {
    validate_ids(&ids)?;
    let vector = if mode != Mode::Keyword {
        Some(client(app)?.query(&query).await?)
    } else {
        None
    };
    app.db(move |db| {
        // Scope check, ranking and excerpt lookup share one database snapshot.
        let tx = db.transaction()?;
        check_scope(&tx, &ids)?;
        let Some(v) = vector else {
            return rag::keywords(&tx, &query, k, &ids);
        };
        if mode == Mode::Semantic {
            return semantic(&tx, &v, &ids, k);
        }
        let pool = k * 4;
        let words = rag::keywords(&tx, &query, pool, &ids)?;
        let vectors = semantic(&tx, &v, &ids, pool)?;
        Ok(fuse(words, vectors, k))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn basis(i: usize) -> Vec<f32> {
        let mut v = vec![0.; DIM];
        v[i] = 1.;
        v
    }

    #[test]
    fn replacing_a_document_during_indexing_discards_stale_work() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        rag::init(&db)?;
        let id = rag::import(&mut db, "note.md", b"early revision")?.id;
        // Migrate an existing database without modifying the document.
        init(&db)?;
        let old = pending(&db, 0)?;
        assert_eq!(old[0].doc, id);
        rag::import(&mut db, "note.md", b"new revision")?;
        assert_eq!(store(&mut db, &old, &[basis(0)])?, 0);
        assert!(semantic(&db, &basis(0), &[], 1).is_err());
        let current = pending(&db, 0)?;
        store(&mut db, &current, &[basis(1)])?;
        assert!(semantic(&db, &basis(0), &[], 1)?.is_empty());
        assert_eq!(semantic(&db, &basis(1), &[], 1)?[0].text, "new revision");
        assert!(pending(&db, 0)?.is_empty());
        rag::delete(&db, id)?;
        assert!(stats(&db)?.is_empty());
        assert!(check_scope(&db, &[id]).is_err());
        Ok(())
    }

    #[test]
    fn fusion_is_deterministic_and_filters_before_limiting() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        rag::init(&db)?;
        init(&db)?;
        let a = rag::import(&mut db, "a.txt", b"match")?.id;
        let b = rag::import(&mut db, "b.txt", b"match and several terms")?.id;
        let c = rag::import(&mut db, "c.txt", b"no shared keywords")?.id;
        let batch = pending(&db, 0)?;
        store(&mut db, &batch, &[basis(0), basis(1), basis(1)])?;
        let words = rag::keywords(&db, "match", 8, &[])?;
        assert_eq!(words[0].id, a);
        let vectors = semantic(&db, &basis(1), &[], 8)?;
        let both = fuse(words, vectors, 3);
        assert_eq!(both.iter().map(|h| h.id).collect::<Vec<_>>(), [b, a, c]);
        assert_eq!(both[0].keyword_rank, Some(2));
        assert_eq!(both[0].similarity, Some(1.));
        assert_eq!(semantic(&db, &basis(1), &[c], 1)?[0].id, c);
        assert_eq!(rag::keywords(&db, "match", 1, &[b])?[0].id, b);
        assert!(validate_ids(&[a, a]).is_err());
        assert!(validate_ids(&[-1]).is_err());
        Ok(())
    }
}
