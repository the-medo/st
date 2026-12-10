use anyhow::{anyhow, bail, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use st_core::{field, safe_name, HOUSE_LIGHTING, HOUSE_ROOMS};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub enum EditResult {
    Saved,
    Missing,
    Conflict,
}

pub struct Store {
    pub db: Connection,
    pub root: PathBuf,
    pub assets_dir: PathBuf,
}
fn event(db: &Connection, id: &str, kind: &str, body: &str) -> Result<()> {
    db.execute(
        "INSERT INTO events(job,kind,body) VALUES(?,?,?)",
        params![id, kind, body],
    )?;
    Ok(())
}
fn rows<F>(db: &Connection, sql: &str, args: impl rusqlite::Params, map: F) -> Result<Vec<Value>>
where
    F: FnMut(&rusqlite::Row) -> rusqlite::Result<Value>,
{
    let mut stmt = db.prepare(sql)?;
    let result = stmt
        .query_map(args, map)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(result)
}
fn view_names(db: &Connection) -> Result<Vec<String>> {
    let mut stmt = db.prepare("SELECT name FROM views ORDER BY name")?;
    let names = stmt.query_map([], |row| row.get(0))?;
    Ok(names.collect::<rusqlite::Result<_>>()?)
}

fn selected_view(db: &Connection) -> Result<String> {
    Ok(db.query_row("SELECT view FROM panel WHERE id=1", [], |row| row.get(0))?)
}

fn house_settings(db: &Connection) -> Result<Value> {
    Ok(db.query_row(
        "SELECT camera, lighting FROM panel_house WHERE panel_id=1",
        [],
        |r| Ok(json!({"camera":r.get::<_, String>(0)?, "lighting":r.get::<_, String>(1)?})),
    )?)
}

fn set_house(db: &Connection, patch: &Value) -> Result<Value> {
    let fields = patch.as_object().context("Expected house settings")?;
    ensure!(!fields.is_empty(), "Choose a house camera or lighting mode");
    let mut camera = None;
    let mut lighting = None;
    for (key, value) in fields {
        let value = value
            .as_str()
            .with_context(|| format!("Expected a string for {key}"))?;
        match key.as_str() {
            "camera" => {
                ensure!(
                    value == "follow"
                        || HOUSE_ROOMS.contains(&value)
                        || crate::droid::published_room(value),
                    "Unknown house camera"
                );
                camera = Some(value);
            }
            "lighting" => {
                ensure!(
                    HOUSE_LIGHTING.contains(&value),
                    "Unknown house lighting mode"
                );
                lighting = Some(value);
            }
            _ => bail!("Unknown house setting: {key}"),
        }
    }
    db.execute(
        "UPDATE panel_house SET camera=coalesce(?1,camera), lighting=coalesce(?2,lighting) WHERE panel_id=1",
        params![camera, lighting],
    )?;
    house_settings(db)
}

pub(crate) fn editable_view(db: &Connection, name: &str) -> Result<()> {
    let built_in: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM views WHERE name=?1 AND json_extract(spec,'$.kind') IN ('scene','gallery'))",
        [name],
        |r| r.get(0),
    )?;
    ensure!(name != "home" && !built_in, "Built-in view");
    Ok(())
}

fn show_view(db: &Connection, name: &str) -> Result<Value> {
    let updated = db.execute(
        "UPDATE panel SET view=?1, revision=revision+1 WHERE id=1 AND EXISTS(SELECT 1 FROM views WHERE name=?1)",
        [name],
    )?;
    ensure!(
        updated == 1,
        "Unknown view. Use 'st faceplate list' to see available screens."
    );
    Ok(json!({"view":name}))
}

impl Store {
    pub fn authorize_tool(&self, device: &str, v: &Value) -> Result<()> {
        if let Some(job) = v["job"].as_str() {
            field(v, "key")?;
            ensure!(self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=? AND device=? AND claim=? AND status='running')",
                params![job, device, v["claim"].as_str()], |r| r.get::<_, bool>(0))?, "Unbound tool request");
        } else {
            ensure!(
                device == "owner",
                "Planner tools require an active assistant request"
            );
        }
        Ok(())
    }
    pub fn open(data: &Path, root: PathBuf) -> Result<Self> {
        let mut db = Connection::open(data.join("stapp.sqlite"))?;
        db.execute_batch(include_str!("../migrations/001.sql"))?;
        db.execute_batch(include_str!("../migrations/002.sql"))?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 3 {
            tx.execute_batch(include_str!("../migrations/003.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 4 {
            tx.execute_batch(include_str!("../migrations/004.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 5 {
            tx.execute_batch(include_str!("../migrations/005.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 6 {
            tx.execute_batch(include_str!("../migrations/006.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 7 {
            tx.execute_batch(include_str!("../migrations/007.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 8 {
            tx.execute_batch(include_str!("../migrations/008.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 9 {
            tx.execute_batch(include_str!("../migrations/009.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 10 {
            tx.execute_batch(include_str!("../migrations/010.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 11 {
            tx.execute_batch(include_str!("../migrations/011.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 12 {
            tx.execute_batch(include_str!("../migrations/012.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 14 {
            tx.execute_batch(include_str!("../migrations/014.sql"))?;
        }
        if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? < 15 {
            tx.execute_batch(include_str!("../migrations/015.sql"))?;
        }
        tx.commit()?;
        db.execute(
            "INSERT OR IGNORE INTO projects VALUES('assistant',?,'local')",
            [data.join("assistant").to_string_lossy().as_ref()],
        )?;
        let assets_dir = crate::notes_store::default_assets_dir(data);
        Ok(Self {
            db,
            root,
            assets_dir,
        })
    }
    pub fn call(&mut self, device: &str, v: &Value) -> Result<Value> {
        let op = field(v, "op")?;
        if op.starts_with("assistant_") || op == "voice_sync" {
            return self.assistant(device, v);
        }
        match op {
            "projects"=>Ok(json!(rows(&self.db,"SELECT name,host FROM projects ORDER BY name",[],|r|Ok(json!({"name":r.get::<_,String>(0)?,"host":r.get::<_,String>(1)?})))?)),
            "register"|"create_project"=>{
                let name=field(v,"name")?;safe_name(name)?;ensure!(name!="assistant","Reserved project name");
                let host=v["host"].as_str().unwrap_or("local");ensure!(matches!(host,"local"|"pc"),"Invalid host");
                let path=if op=="register"{
                    ensure!(device=="owner","Registration needs the local owner");let raw=field(v,"path")?;
                    if host=="local"{std::fs::canonicalize(raw)?.to_string_lossy().to_string()}else{raw.to_owned()}
                }else{
                    ensure!(host=="local","Create new projects on the Steam Machine");
                    let p=self.root.join(name); std::fs::create_dir_all(&self.root)?;
                    ensure!(!self.db.query_row("SELECT EXISTS(SELECT 1 FROM projects WHERE name=?)",[name],|r|r.get::<_,bool>(0))?,"Project already registered");
                    std::fs::create_dir(&p).context("Create new project directory")?; p.to_string_lossy().into_owned()
                };
                if host=="local"{ensure!(Path::new(&path).is_dir(),"Expected a project directory")}
                if let Err(error)=self.db.execute("INSERT INTO projects VALUES(?,?,?)",params![name,path,host]){
                    if op=="create_project"{let _=std::fs::remove_dir(&path);}
                    return Err(error.into())
                }
                Ok(json!({"name":name,"path":path,"host":host}))
            }
            "ask"=>self.ask(device,v),
            "cancel"=>{
                let id=field(v,"id")?;
                let tx=self.db.transaction()?;
                ensure!(tx.execute("UPDATE jobs SET status='cancelled',claim=NULL,updated=unixepoch() WHERE id=? AND device=? AND status IN ('queued','running','waiting')",params![id,device])?==1,"No cancellable request for this device");
                event(&tx,id,"cancelled","Stopped. Any already confirmed actions remain in effect.")?;
                tx.commit()?;Ok(json!(true))
            },
            "status"=>{
                let id=field(v,"id")?;
                let (status,thread,project):(String,Option<String>,String)=self.db.query_row("SELECT status,thread,project FROM jobs WHERE id=? AND device=?",params![id,device],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).context("Unknown request for this device")?;
                Ok(json!({"id":id,"status":status,"thread":thread,"project":project,"events":self.events(device,Some(id),0)?}))
            }
            "requests"=>{
                let limit=v["limit"].as_i64().unwrap_or(20);
                ensure!((1..=200).contains(&limit),"Limit must be 1–200");
                let project=v["project"].as_str();
                let status=v["status"].as_str();
                ensure!(status.is_none_or(|s|matches!(s,"queued"|"running"|"waiting"|"completed"|"failed"|"interrupted"|"cancelled")),"Invalid request status");
                Ok(json!(rows(&self.db,"SELECT id,prompt,project,status,thread,updated FROM jobs WHERE device=?1 AND (?2 IS NULL OR project=?2) AND (?3 IS NULL OR status=?3) ORDER BY rowid DESC LIMIT ?4",params![device,project,status,limit],|r|Ok(json!({"id":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"project":r.get::<_,String>(2)?,"status":r.get::<_,String>(3)?,"thread":r.get::<_,Option<String>>(4)?,"updated":r.get::<_,i64>(5)?})))?))
            }
            "pending"=>Ok(json!(rows(&self.db,"SELECT j.id,(SELECT body FROM events e WHERE e.job=j.id AND e.kind='question' ORDER BY seq DESC LIMIT 1) FROM jobs j WHERE device=? AND status='waiting' ORDER BY j.rowid",[device],|r|Ok(json!({"id":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?})))?)),
            "inbox"=>Ok(json!(self.events(device,None,v["after"].as_i64().unwrap_or(0))?)),
            "answer"=>{
                let id=field(v,"id")?;let answer=field(v,"text")?;
                let tx=self.db.transaction()?;
                ensure!(tx.execute("UPDATE jobs SET status='running' WHERE id=? AND device=? AND status='waiting'",params![id,device])?==1,"No waiting question for this device");
                tx.execute("INSERT OR REPLACE INTO answers VALUES(?,?)",params![id,answer])?;tx.commit()?;Ok(json!(true))
            }
            "claim_job"=>{
                let host=worker_host(device)?;let tx=self.db.transaction()?;
                // Never replay a job whose worker disappeared during a tool call.
                let stale=rows(&tx,"SELECT id FROM jobs WHERE status IN ('running','waiting') AND updated<unixepoch()-180",[],|r|r.get::<_,String>(0).map(Value::String))?;
                for x in stale{let id=x.as_str().unwrap();tx.execute("UPDATE jobs SET status='interrupted',claim=NULL WHERE id=?",[id])?;event(&tx,id,"interrupted","Worker disconnected. Check any external action before continuing.")?}
                let job:Option<(String,String,String,String,Option<String>,String,bool)>=tx.query_row("SELECT j.id,j.prompt,j.project,p.path,j.thread,j.device,j.room_voice FROM jobs j JOIN projects p ON p.name=j.project WHERE p.host=? AND j.status='queued' AND (j.thread IS NULL OR NOT EXISTS(SELECT 1 FROM jobs b WHERE b.thread=j.thread AND b.status IN ('running','waiting'))) ORDER BY j.rowid LIMIT 1",[host],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).optional()?;
                let result=if let Some((id,prompt,project,path,thread,origin,room_voice))=job{
                    let claim=Uuid::new_v4().to_string();tx.execute("UPDATE jobs SET status='running',claim=?,updated=unixepoch() WHERE id=?",params![claim,id])?;
                    json!({"id":id,"text":prompt,"project":project,"cwd":path,"thread":thread,"device":origin,"claim":claim,"room_voice":room_voice})
                }else{Value::Null};tx.commit()?;Ok(result)
            }
            "worker_event"=>{
                worker_host(device)?;let id=field(v,"id")?;let claim=field(v,"claim")?;
                let kind=field(v,"kind")?;let body=v["text"].as_str().unwrap_or("");
                let tx=self.db.transaction()?;
                ensure!(tx.execute("UPDATE jobs SET updated=unixepoch() WHERE id=? AND claim=? AND status IN ('running','waiting') AND project IN(SELECT name FROM projects WHERE host=?)",params![id,claim,worker_host(device)?])?==1,"Worker lease expired");
                let mut reply=Value::Null;
                let mut payload = v["payload"].clone();
                let mode = payload["reply_mode"].as_str().unwrap_or("closed");
                let invites = (kind=="question" && mode=="answer") || (kind=="completed" && matches!(mode,"follow_up"|"anything_else"));
                if let Some(obj) = payload.as_object_mut() { obj.remove("invite_until"); }
                if invites && tx.query_row("SELECT room_voice FROM jobs WHERE id=?", [id], |r|r.get::<_,bool>(0))? {
                    payload["invite_until"] = json!(tx.query_row("SELECT unixepoch()+60", [], |r|r.get::<_,i64>(0))?);
                }
                match kind{
                    "thread"=>{tx.execute("UPDATE jobs SET thread=? WHERE id=?",params![body,id])?;}
                    "question"=>{tx.execute("UPDATE jobs SET status='waiting' WHERE id=?",[id])?;tx.execute("INSERT INTO events(job,kind,body,payload) VALUES(?,?,?,?)",params![id,kind,body,payload.to_string()])?;}
                    "poll"=>{reply=tx.query_row("SELECT answer FROM answers WHERE job=?",[id],|r|r.get::<_,String>(0)).optional()?.map(Value::String).unwrap_or(Value::Null);tx.execute("DELETE FROM answers WHERE job=?",[id])?;}
                    "routing"|"acknowledged"=>{
                        ensure!(body.len()<=32000,"Event too large");
                        tx.execute("INSERT OR IGNORE INTO events(job,kind,body,payload) VALUES(?,?,?,?)",params![id,kind,body,v.get("payload").map(Value::to_string)])?;
                    }
                    "completed"|"failed"=>{
                        ensure!(body.len()<=64000,"Result too large");
                        tx.execute("UPDATE jobs SET status=?,claim=NULL WHERE id=?",params![kind,id])?;
                        tx.execute("INSERT INTO events(job,kind,body,payload) VALUES(?,?,?,?)",params![id,kind,body,payload.to_string()])?;
                    }
                    _=>bail!("Unknown worker event")
                }tx.commit()?;Ok(reply)
            }
            "tools"=>self.tool(device,v),
            _=>bail!("Unknown operation {op}")
        }
    }
    fn events(&self, device: &str, id: Option<&str>, after: i64) -> Result<Vec<Value>> {
        rows(&self.db,"SELECT seq,job,kind,body,payload FROM events JOIN jobs ON jobs.id=events.job WHERE device=? AND (? IS NULL OR job=?) AND seq>? ORDER BY seq LIMIT 100",params![device,id,id,after],|r|Ok(json!({"seq":r.get::<_,i64>(0)?,"id":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?,"text":r.get::<_,String>(3)?,"payload":r.get::<_,Option<String>>(4)?.and_then(|s|serde_json::from_str::<Value>(&s).ok())})))
    }
    fn ask(&mut self, device: &str, v: &Value) -> Result<Value> {
        let id = field(v, "id")?;
        Uuid::parse_str(id)?;
        let prompt = field(v, "text")?;
        ensure!(prompt.len() <= 32000, "Request too long");
        let tx = self.db.transaction()?;
        // Resolve retries before interpreting current conversation state. A lost
        // submission reply must not turn its original prompt into a later answer.
        if let Some((who, original, project, parent)) = tx
            .query_row(
                "SELECT device,prompt,project,parent FROM jobs WHERE id=?",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()?
        {
            ensure!(
                who == device
                    && original == prompt
                    && parent.as_deref() == v["parent"].as_str()
                    && (parent.is_some()
                        || project == v["project"].as_str().unwrap_or("assistant")),
                "Request ID already used"
            );
            return Ok(json!({"id":id,"device":device}));
        }
        if let Some((who, original, job)) = tx
            .query_row(
                "SELECT device,prompt,job FROM voice_answers WHERE id=?",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?
        {
            ensure!(
                who == device
                    && original == prompt
                    && v["reply_to"].as_str().is_none_or(|target| target == job),
                "Request ID already used"
            );
            return Ok(json!({"id":job,"device":device}));
        }
        let invited = v.get("reply_event").is_some();
        let targeted_answer = if invited {
            let Some(context) = crate::room_reply::invitation(&tx, device, v)? else {
                return Ok(json!({"expired":true}));
            };
            let answer = context["mode"] == "answer";
            ensure!(
                if answer {
                    v["parent"].is_null()
                } else {
                    v["parent"] == v["reply_to"]
                },
                "Invalid reply target"
            );
            answer
        } else {
            false
        };
        let spoken = v.get("wake").is_some() || v["voice"] == true;
        let lower = prompt.to_lowercase();
        let explicit_answer = lower.starts_with("answer ");
        let new_request = lower
            .strip_prefix("new request")
            .is_some_and(|rest| rest.chars().next().is_none_or(|c| !c.is_alphanumeric()));
        let pending: i64 = tx.query_row(
            "SELECT count(*) FROM jobs WHERE device=? AND status='waiting'",
            [device],
            |r| r.get(0),
        )?;
        if targeted_answer
            || (!invited && spoken && !new_request && (explicit_answer || pending > 0))
        {
            let waiting = rows(
                &tx,
                "SELECT id FROM jobs WHERE device=?1 AND status='waiting' AND (?2 IS NULL OR id=?2) ORDER BY rowid",
                params![device,v["reply_to"].as_str()],
                |r| r.get::<_, String>(0).map(Value::String),
            )?;
            ensure!(
                waiting.len() == 1,
                "A spoken answer needs one pending question. Use stctl answer with the request ID."
            );
            let job = waiting[0].as_str().unwrap();
            let answer = if explicit_answer && !targeted_answer {
                prompt[7..].trim()
            } else {
                prompt
            };
            ensure!(!answer.is_empty(), "Missing answer");
            tx.execute(
                "INSERT INTO voice_answers VALUES(?,?,?,?)",
                params![id, device, prompt, job],
            )?;
            tx.execute("UPDATE jobs SET status='running' WHERE id=?", [job])?;
            tx.execute(
                "INSERT OR REPLACE INTO answers VALUES(?,?)",
                params![job, answer],
            )?;
            tx.commit()?;
            return Ok(json!({"id":job,"device":device}));
        }
        let parent = v["parent"].as_str();
        let (project, thread) = if let Some(parent) = parent {
            tx.query_row("SELECT project,thread FROM jobs WHERE id=? AND device=? AND thread IS NOT NULL AND status IN ('completed','failed','interrupted','cancelled')",params![parent,device],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?))).context("Previous conversation is unavailable")?
        } else {
            (
                v["project"].as_str().unwrap_or("assistant").to_owned(),
                None,
            )
        };
        ensure!(
            tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE name=?)",
                [&project],
                |r| r.get::<_, bool>(0)
            )?,
            "Unknown project"
        );
        if tx.execute("INSERT INTO jobs(id,device,prompt,project,parent,status,thread,room_voice,reply_event) VALUES(?,?,?,?,?,'queued',?,?,?) ON CONFLICT(id) DO NOTHING",params![id,device,prompt,project,parent,thread,device=="room" && spoken,v["reply_event"].as_i64()])?==1{
            let ack=if prompt.to_lowercase().contains("rohl"){ "I’ll check Rohlík." }else{"Got it."};
            event(&tx,id,"accepted",ack)?;
        }else{
            ensure!(tx.query_row("SELECT device=? AND prompt=? AND project=? AND parent IS ? FROM jobs WHERE id=?",params![device,prompt,project,parent,id],|r|r.get::<_,bool>(0))?,"Request ID already used");
        }
        tx.commit()?;
        Ok(json!({"id":id,"device":device}))
    }
    pub fn set_theme(&mut self, theme: &str) -> Result<()> {
        ensure!(
            matches!(theme, "alpenglow" | "canopy" | "dune" | "bluehour"),
            "Unknown theme"
        );
        let tx = self.db.transaction()?;
        let changed = tx.execute(
            "UPDATE panel_appearance SET theme=?1 WHERE panel_id=1 AND theme<>?1",
            [theme],
        )?;
        if changed > 0 {
            tx.execute("UPDATE panel SET revision=revision+1 WHERE id=1", [])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn edit_record(&mut self, id: i64, patch: &Value) -> Result<EditResult> {
        let version = patch["version"]
            .as_i64()
            .context("Missing record version")?;
        let tx = self.db.transaction()?;
        let record = tx
            .query_row("SELECT kind, version FROM records WHERE id=?", [id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()?;
        let Some((kind, current)) = record else {
            return Ok(EditResult::Missing);
        };
        ensure!(
            matches!(kind.as_str(), "task" | "note"),
            "Only tasks and notes can be edited here"
        );
        if version != current {
            return Ok(EditResult::Conflict);
        }
        let fields = patch.as_object().context("Expected an edit")?;
        if let Some(done) = patch.get("done") {
            ensure!(
                kind == "task" && fields.len() == 2,
                "Expected task completion only"
            );
            tx.execute(
                "UPDATE records SET done=? WHERE id=?",
                params![done.as_bool().context("Expected a checkbox value")?, id],
            )?;
        } else {
            let title = field(patch, "title")?.trim();
            ensure!(title.len() <= 4000, "Title is too long");
            if let Some(body) = patch.get("body") {
                let body = body.as_str().context("Expected note text")?;
                ensure!(
                    kind == "note" && fields.len() == 3 && body.len() <= 32_000,
                    "Invalid note body"
                );
                tx.execute(
                    "UPDATE records SET title=?, body=? WHERE id=?",
                    params![title, body, id],
                )?;
            } else {
                ensure!(fields.len() == 2, "Unexpected edit fields");
                tx.execute("UPDATE records SET title=? WHERE id=?", params![title, id])?;
            }
        }
        tx.commit()?;
        Ok(EditResult::Saved)
    }

    pub fn view_selection(&self) -> Result<Value> {
        let (view, spec): (String, String) = self.db.query_row(
            "SELECT view,spec FROM panel JOIN views ON name=view WHERE panel.id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(json!({"view":view, "spec":serde_json::from_str::<Value>(&spec)?}))
    }

    pub fn snapshot(&self) -> Result<Value> {
        let (view, revision, spec, theme): (String, i64, String, String) = self.db.query_row(
            "SELECT view,revision,spec,theme FROM panel JOIN views ON name=view JOIN panel_appearance ON panel_id=panel.id WHERE panel.id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        let records = rows(
            &self.db,
            "SELECT id,kind,title,starts,zone,done,body,version FROM records WHERE kind != 'note' ORDER BY id DESC LIMIT 200",
            [],
            |r| {
                Ok(
                    json!({"id":r.get::<_,i64>(0)?,"kind":r.get::<_,String>(1)?,"title":r.get::<_,String>(2)?,"starts":r.get::<_,Option<String>>(3)?,"zone":r.get::<_,Option<String>>(4)?,"done":r.get::<_,bool>(5)?,"body":r.get::<_,String>(6)?,"version":r.get::<_,i64>(7)?}),
                )
            },
        )?;
        let last:Option<String>=self.db.query_row("SELECT body FROM events JOIN jobs ON job=jobs.id WHERE device='room' ORDER BY seq DESC LIMIT 1",[],|r|r.get(0)).optional()?;
        Ok(
            json!({"view":view,"revision":revision,"theme":theme,"house":house_settings(&self.db)?,"spec":serde_json::from_str::<Value>(&spec)?,"records":records,"room_reply":last,"views":view_names(&self.db)?}),
        )
    }
    fn tool(&mut self, device: &str, v: &Value) -> Result<Value> {
        let name = field(v, "name")?;
        let args = &v["args"];
        if name == "list_records" {
            return Ok(self.snapshot()?["records"].clone());
        }
        let tx = self.db.transaction()?;
        if let Some(job) = v["job"].as_str() {
            ensure!(tx.query_row("SELECT EXISTS(SELECT 1 FROM jobs WHERE id=? AND device=? AND claim=? AND status='running')",params![job,device,v["claim"].as_str()],|r|r.get::<_,bool>(0))?,"Unbound tool request");
            let key = field(v, "key")?;
            if let Some(cached) = tx
                .query_row(
                    "SELECT result FROM operations WHERE job=? AND op_key=?",
                    params![job, key],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
            {
                return Ok(serde_json::from_str(&cached)?);
            }
        }
        if name == "start_project_task" {
            let project = field(args, "project")?;
            safe_name(project)?;
            let prompt = field(args, "text")?;
            ensure!(prompt.len() <= 32000, "Request too long");
            let parent = field(v, "job")?;
            let key = field(v, "key")?;
            let create = args["create"].as_bool().unwrap_or(false);
            let path = self.root.join(project);
            if create {
                ensure!(project != "assistant", "Reserved project");
                tx.execute(
                    "INSERT INTO projects VALUES(?,?,'local')",
                    params![project, path.to_string_lossy()],
                )?;
                std::fs::create_dir_all(&self.root)?;
                std::fs::create_dir(&path).context("Create new project folder")?;
            }
            let enqueue = || -> Result<Value> {
                let id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO jobs(id,device,prompt,project,status) VALUES(?,?,?,?,'queued')",
                    params![id, device, prompt, project],
                )?;
                event(&tx, &id, "accepted", "Got it.")?;
                let reply = json!({"id":id,"project":project,"device":device});
                tx.execute(
                    "INSERT INTO operations VALUES(?,?,?)",
                    params![parent, key, reply.to_string()],
                )?;
                tx.commit()?;
                Ok(reply)
            };
            let result = enqueue();
            if create && result.is_err() {
                let _ = std::fs::remove_dir(path);
            }
            return result;
        }
        let result = match name {
            "save_record" => {
                let kind = field(args, "kind")?;
                let title = field(args, "title")?;
                ensure!(
                    ["task", "event", "note"].contains(&kind) && title.len() <= 4000,
                    "Invalid record"
                );
                let body = args
                    .get("body")
                    .map(|v| v.as_str().context("Expected note text"))
                    .transpose()?;
                ensure!(
                    body.is_none_or(|body| kind == "note" && body.len() <= 32_000),
                    "Invalid note body"
                );
                let starts = args["starts"].as_str();
                let zone = args["zone"].as_str();
                if kind == "event" {
                    field(args, "starts")?;
                    field(args, "zone")?;
                }
                let id = if let Some(id) = args["id"].as_i64() {
                    ensure!(tx.execute("UPDATE records SET title=?,starts=?,zone=?,done=coalesce(?,done),body=coalesce(?,body) WHERE id=? AND kind=?",params![title,starts,zone,args["done"].as_bool(),body,id,kind])?==1,"Unknown record");
                    id
                } else {
                    tx.execute(
                        "INSERT INTO records(kind,title,starts,zone,done,body) VALUES(?,?,?,?,?,?)",
                        params![
                            kind,
                            title,
                            starts,
                            zone,
                            args["done"].as_bool().unwrap_or(false),
                            body.unwrap_or("")
                        ],
                    )?;
                    tx.last_insert_rowid()
                };
                json!({"id":id,"title":title})
            }
            "publish_app" => {
                let title = field(args, "name")?;
                safe_name(title)?;
                editable_view(&tx, title)?;
                let html = field(args, "html")?;
                ensure!(html.len() <= 1_000_000, "HTML exceeds 1 MB");
                tx.execute("INSERT INTO apps VALUES(?,?) ON CONFLICT(name) DO UPDATE SET html=excluded.html",params![title,html])?;
                let spec = json!({"kind":"app","asset":title});
                tx.execute("INSERT INTO views VALUES(?,?) ON CONFLICT(name) DO UPDATE SET spec=excluded.spec",params![title,spec.to_string()])?;
                json!({"view":title})
            }
            "save_view" => {
                let title = field(args, "name")?;
                safe_name(title)?;
                editable_view(&tx, title)?;
                let spec = &args["spec"];
                match field(spec, "kind")? {
                    "dashboard" => {
                        let widgets = spec["widgets"].as_array().context("Missing widgets")?;
                        ensure!(
                            !widgets.is_empty()
                                && widgets.len() <= 6
                                && widgets.iter().all(|v| matches!(
                                    v.as_str(),
                                    Some("calendar" | "tasks" | "notes" | "clock")
                                )),
                            "Unknown widget"
                        );
                    }
                    "photo" | "app" => {
                        safe_name(field(spec, "asset")?)?;
                    }
                    _ => bail!("Unsupported view"),
                }
                tx.execute("INSERT INTO views VALUES(?,?) ON CONFLICT(name) DO UPDATE SET spec=excluded.spec",params![title,spec.to_string()])?;
                json!({"view":title})
            }
            "list_views" => json!({"view":selected_view(&tx)?, "views":view_names(&tx)?}),
            "get_house" => house_settings(&tx)?,
            "set_house" => set_house(&tx, args)?,
            "show_view" => show_view(&tx, field(args, "name")?)?,
            "cycle_view" => {
                let names = view_names(&tx)?;
                let current = selected_view(&tx)?;
                let index = names
                    .iter()
                    .position(|name| *name == current)
                    .context("Selected view is missing")?;
                let target = match field(args, "direction")? {
                    "next" => (index + 1) % names.len(),
                    "previous" => (index + names.len() - 1) % names.len(),
                    _ => bail!("Expected next or previous"),
                };
                show_view(&tx, &names[target])?
            }
            _ => return Err(anyhow!("Unknown tool")),
        };
        if let Some(job) = v["job"].as_str() {
            tx.execute(
                "INSERT INTO operations VALUES(?,?,?)",
                params![job, field(v, "key")?, result.to_string()],
            )?;
        }
        tx.commit()?;
        Ok(result)
    }
}
fn worker_host(device: &str) -> Result<&'static str> {
    match device {
        "owner" => Ok("local"),
        "pc" => Ok("pc"),
        _ => bail!("No worker for device"),
    }
}
