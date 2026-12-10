"""Local stdio MCP adapter. Tool mutations are bound to one active Codex request."""

import hashlib
import json
import os
import sys
import uuid
from transport import rpc


def property_(kind, **extra):
    return {"type": kind, **extra}


S = {"type": "string"}
I = {"type": "integer"}
RID = {"anyOf": [I, S]}
NULLABLE_S = {"type": ["string", "null"]}
RECURRENCE = {
    "type": ["object", "null"],
    "properties": {
        "frequency": {"type": "string", "enum": ["daily", "weekly", "monthly", "yearly"]},
        "interval": {"type": "integer", "minimum": 1, "maximum": 100},
        "mode": {"type": "string", "enum": ["due", "completion"]},
        "weekdays": {"type": "array", "items": {"type": "string", "pattern": "^(?:-?[1-5])?(?:MO|TU|WE|TH|FR|SA|SU)$"}},
        "count": {"type": "integer", "minimum": 1},
        "until": S,
        "months": {"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 12}},
        "monthdays": {"type": "array", "items": {"type": "integer", "enum": [-1, *range(1, 32)]}},
    },
    "required": ["frequency"],
    "additionalProperties": False,
}


def tool(tool_name, description, required, **props):
    return {
        "name": tool_name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "required": required,
            "properties": props,
            "additionalProperties": False,
        },
    }


TOOLS = [
    tool("set_night_mode", "Set night mode on the shared physical faceplate. Enabled sleeps the screen and unloads its view. Disabled wakes it.", ["enabled"], enabled={"type":"boolean"}),
    tool("photos_status", "Check the private Immich photo backend and get its browser URL.", []),
    tool("photos_albums", "List albums accessible to the configured S.T. Immich account.", []),
    tool("photos_recent", "List recent timeline photos from the configured S.T. account, with links.", [], limit=I, page=I),
    tool("photos_search", "Search Immich by filename, or image content when semantic=true. Only the configured account's accessible library is searched.", ["query"], query=S, semantic=property_("boolean"), limit=I, page=I),
    tool("photos_show", "Show a chosen Immich photo preview on the shared living-room faceplate, only when the user explicitly requests it. The preview remains cached in S.T.", ["id"], id=S),
    tool(
        "ask_user",
        "Ask the originating device a clarification and wait for its answer.",
        ["question"],
        question=S,
    ),
    tool("list_records", "Read planner tasks and calendar events.", []),
    tool("list_notebooks", "List personal note notebooks and active note counts.", []),
    tool(
        "search_notes",
        "Search or list personal notes by full-text query, notebook name, or tag.",
        [],
        q=S,
        notebook=S,
        tag=S,
        pinned=property_("boolean"),
        limit=I,
    ),
    tool("get_note", "Read a personal note's full content, tags, attachments, and current version.", ["id"], id=I),
    tool(
        "save_note",
        "Create or edit a personal note in S.T. Notes. Include id and version when editing an existing note.",
        ["title"],
        id=I,
        version=I,
        title=S,
        body=S,
        content_md=S,
        notebook=S,
        notebook_id=I,
        tags={"type": "array", "items": S},
        is_pinned=property_("boolean"),
    ),
    tool("list_devices", "List owned devices with model, purchase, warranty and linked Paperless documents. Filter by text, category or status.", [],
         q=S, category=S, status=S),
    tool("get_device", "Read one device: its details, Paperless documents (manuals, invoices) and the full text of its device note.", ["id"], id=I),
    tool(
        "save_device",
        "Create a device, or edit one with id and its current version. Its note in the Devices notebook is created and kept in sync. Dates are YYYY-MM-DD; null clears a field.",
        [],
        id=I,
        version=I,
        name=S,
        brand=NULLABLE_S,
        model=NULLABLE_S,
        category=NULLABLE_S,
        status=property_("string", enum=["planned", "ordered", "owned", "rented", "returned", "sold", "retired"]),
        summary=NULLABLE_S,
        location=NULLABLE_S,
        serial_number=NULLABLE_S,
        shop=NULLABLE_S,
        order_number=NULLABLE_S,
        purchased_on=NULLABLE_S,
        price={"type": ["number", "null"], "minimum": 0},
        currency=NULLABLE_S,
        warranty_until=NULLABLE_S,
        product_url=NULLABLE_S,
        support_url=NULLABLE_S,
        body=property_("string", description="Personal note text for a new device, below the managed details."),
    ),
    tool("attach_device_document", "Link a Paperless document (by its Paperless ID) to a device, or update that link. Does not upload files.", ["device_id", "paperless_id", "title"],
         device_id=I, paperless_id=I, title=S, version=I,
         kind=property_("string", enum=["manual", "quick_start", "invoice", "warranty", "datasheet", "other"]),
         language=NULLABLE_S, source_url=NULLABLE_S),
    tool("log_device_note", "Append a dated entry, such as a fix or an answered question, to a device's note without rewriting it.", ["device_id", "text"],
         device_id=I, text=S),
    tool(
        "save_record",
        "Create or update a planner task or calendar event. For existing planner records send their current version. Use complete_task to advance recurrence. Events require starts and zone; ends is exclusive for all-day events.",
        ["kind", "title"],
        kind=property_("string", enum=["task", "event"]),
        title=S,
        body=S,
        id=RID,
        version=RID,
        starts=S,
        ends=NULLABLE_S,
        zone=S,
        due=NULLABLE_S,
        deadline=NULLABLE_S,
        parse_dates=property_("boolean", description="Recognize an English schedule in the task title when due and recurrence are omitted. Set false to keep a literal title."),
        project_id=NULLABLE_S,
        parent_id=NULLABLE_S,
        priority={"type": "integer", "minimum": 0, "maximum": 9, "description": "1 is highest, 0 is unset"},
        labels={"type": "array", "items": S},
        recurrence=RECURRENCE,
        done=property_("boolean"),
    ),
    tool("get_record", "Read a planner record and its current version before editing.", ["id"], id=S),
    tool("list_task_projects", "List personal task projects; these are separate from coding workspaces.", []),
    tool("save_task_project", "Create or edit a personal task project. Existing projects require their current version. Color is #RRGGBB. visible_on_screen controls its tasks on all faceplates; hidden tasks remain available to the assistant.", ["title"], title=S, body=S, id=S, version=S,
         color={"type": "string", "pattern": "^#[0-9a-fA-F]{6}$"}, visible_on_screen=property_("boolean")),
    tool("complete_task", "Complete one occurrence. The backend records history and advances a recurring task. Send the current version; do not repeat with a new version unless the next occurrence was also completed.", ["id", "version"], id=S, version=S),
    tool("delete_record", "Delete a planner task, event or empty task project. Requires its current version.", ["id", "version"], id=S, version=S),
    tool(
        "save_view",
        "Save a named layout. Dashboard widgets may be calendar, tasks, notes or clock. Photo/app views require an installed asset ID.",
        ["name", "spec"],
        name=S,
        spec={"type": "object"},
    ),
    tool(
        "show_view",
        "Show an existing view on the living-room panel only when the user requests display there.",
        ["name"],
        name=S,
    ),
    tool(
        "publish_app",
        "Install a self-contained HTML faceplate app. Use inline CSS and JavaScript; external resources are blocked.",
        ["name", "html"],
        name=S,
        html=S,
    ),
    tool("droid_catalogue", "List virtual house products with stable IDs and recent delivery receipts.", []),
    tool("droid_order", "Dispatch an electric van with one catalogue item for the virtual house. The receipt gives its ETA. No money changes hands.", ["item"], item=S),
    tool("droid_query", "Send this request's exact original transcript to the virtual home builder. The returned job ID confirms enrollment. Work continues in the background.", [],
         reply_language={"type": "string", "description": "Language of the user's request, e.g. en or cs, for the spoken enrollment receipt."}),
    tool("droid_objects", "List interactive objects in ST the droid's virtual home, or inspect one exact object ID. Includes allowed states, placements and version.", [], object=S),
    tool("droid_set_object", "Change a published virtual object in ST's home. Read its allowed states, placements and version first. Supply a state, placement, or both.", ["object"],
         object=S, state=S, placement=S, expectedVersion={"type":"integer","minimum":0}),
    tool("droid_steer", "Send the user's exact words as feedback to an existing droid home build. Omit the job ID for the active build on this device.", [], id=S),
    tool("droid_replay", "Get an independent link to replay what ST built. Omit the job ID for the most recent recording.", [], id=S),
    tool("droid_status", "Check progress on a droid home change. Omit the job ID for the current build, or the latest when idle.", [], id=S),
    tool("list_projects", "List registered projects and execution hosts.", []),
    tool(
        "start_project_task",
        "Start a new conversation in a registered project. Optionally create a new project before starting.",
        ["project", "text"],
        project=S,
        text=S,
        create=property_("boolean"),
    ),
]


def dispatch(method, params, call_id):
    if method == "initialize":
        return {
            "protocolVersion": params.get("protocolVersion", "2024-11-05"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "stapp", "version": "0.1.0"},
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": TOOLS}
    if method != "tools/call":
        raise KeyError(method)
    name = params["name"]
    args = params.get("arguments", {})
    if name not in {t["name"] for t in TOOLS}:
        raise ValueError("Unknown tool")
    operation = hashlib.sha256(
        json.dumps([name, args], sort_keys=True).encode()
    ).hexdigest()
    if name == "ask_user":
        request_id = "question-" + str(uuid.uuid4())
        question = {
            "message": args["question"],
            "requestedSchema": {
                "type": "object",
                "properties": {"answer": {"type": "string"}},
                "required": ["answer"],
            },
        }
        print(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "method": "elicitation/create",
                    "params": question,
                }
            ),
            flush=True,
        )
        for line in sys.stdin:
            response = json.loads(line)
            if response.get("id") == request_id:
                if response.get("result", {}).get("action") != "accept":
                    raise ValueError("Question closed")
                res = response["result"]["content"]["answer"]
                break
        else:
            raise ValueError("Assistant disconnected")
    elif name == "list_projects":
        res = rpc({"op": "projects"})
    else:
        res = rpc(
            {
                "op": "tools",
                "name": name,
                "args": args,
                "job": os.environ["STAPP_JOB"],
                "claim": os.environ["STAPP_CLAIM"],
                "key": operation,
            }
        )
    return {"content": [{"type": "text", "text": json.dumps(res, ensure_ascii=False)}]}


def main():
    for line in sys.stdin:
        msg = {}
        try:
            msg = json.loads(line)
            if "id" not in msg:
                continue
            result = dispatch(msg["method"], msg.get("params", {}), msg["id"])
            reply = {"result": result}
        except Exception as exc:
            reply = (
                {
                    "result": {
                        "isError": True,
                        "content": [{"type": "text", "text": str(exc)}],
                    }
                }
                if msg.get("method") == "tools/call"
                else {"error": {"code": -32601, "message": str(exc)}}
            )
        print(json.dumps(dict(reply, jsonrpc="2.0", id=msg.get("id"))), flush=True)


if __name__ == "__main__":
    main()
