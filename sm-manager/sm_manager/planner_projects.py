"""ST task-list associations. DAVe retains ownership of the lists and their tasks."""
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from .artifact_context import Projects
from .artifacts import read_settings

DEFAULT_PROJECT = "st"


def catalog(config):
    settings = config
    if not config.get("agents_data_dir"):
        try:
            settings = read_settings(config.get("artifacts_config_path"))
        except (OSError, ValueError):
            pass
    return Projects(settings)


def associations(config, calendar_url=None, project_id=None):
    with closing(sqlite3.connect(Path(config["data_dir"]) / "planner-projects.sqlite")) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS task_projects (calendar_url TEXT PRIMARY KEY, project_id TEXT NOT NULL)")
        if calendar_url is not None:
            if project_id is None:
                db.execute("DELETE FROM task_projects WHERE calendar_url=?", (calendar_url,))
            else:
                db.execute("INSERT OR REPLACE INTO task_projects VALUES (?, ?)", (calendar_url, project_id))
        return dict(db.execute("SELECT calendar_url, project_id FROM task_projects"))


def handle(handler, config, dave, body):
    projects = catalog(config)
    if projects.error:
        return handler.respond(503, {"error": "Agents projects are unavailable."})
    if handler.command not in ("GET", "PUT"):
        return handler.respond(405, {"error": "Use GET or PUT."})
    if handler.command == "GET":
        return respond_links(handler, config, projects)
    try:
        payload = json.loads(body)
        url, project = payload["calendarUrl"], payload["projectId"]
        if not isinstance(url, str) or (project is not None and project not in {p["id"] for p in projects.items}):
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        return handler.respond(400, {"error": "Choose a task list and an existing Agents project."})
    status, _, data = dave.request("GET", "/api/calendars")
    if status != 200:
        return handler.respond(503, {"error": "Planner collections are unavailable."})
    try:
        found = any(c["url"] == url and "VTODO" in c["components"] for c in json.loads(data))
    except (ValueError, KeyError, TypeError):
        return handler.respond(503, {"error": "Planner collections are unavailable."})
    if not found:
        return handler.respond(404, {"error": "Task list not found."})
    return respond_links(handler, config, projects, url, project)


def respond_links(handler, config, projects, url=None, project=None):
    try:
        links = associations(config, url, project)
    except sqlite3.Error:
        return handler.respond(503, {"error": "Task list links are unavailable."})
    # Agents conversations about a task in an unlinked list start in S.T.'s own project.
    default = projects.resolve(DEFAULT_PROJECT, strict=False)
    return handler.respond(200, {"projects": projects.items, "links": links, "defaultProject": default})
