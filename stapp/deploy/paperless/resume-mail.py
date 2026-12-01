#!/usr/bin/env python3
"""Resume a mail rule after an initial import and its mail-action queue drain.

Invoked by a temporary systemd timer. The already-running mail fetch retains
its loaded rule; disabling the database rule only prevents subsequent fetches.
"""

import json
from pathlib import Path
import subprocess
import time

ROOT = Path.home() / ".local/share/stapp-paperless"
STATE = ROOT / "gmail-import-resume.json"
TIMER = "stapp-paperless-import-resume.timer"

CHECK = r'''
import os,json
os.environ.setdefault('DJANGO_SETTINGS_MODULE','paperless.settings')
import django; django.setup()
from celery import current_app
from django.db.models import Q
from documents.models import PaperlessTask
from paperless_mail.models import MailRule
from redis import Redis
state=json.loads(os.environ['ST_IMPORT_RESUME_STATE'])
active=PaperlessTask.objects.filter(
    Q(date_created__gte=state['started_at']) | Q(task_id=state['task_id']),
    status__in=[PaperlessTask.Status.PENDING,PaperlessTask.Status.STARTED],
).count()
queue=current_app.conf.task_default_queue or 'celery'
broker=Redis.from_url(current_app.conf.broker_url)
queued=sum(broker.llen(queue if priority==0 else queue+'\x06\x16'+str(priority))
           for priority in [0,3,6,9])
ready=active==0 and queued==0
if ready and state.get('idle_once'):
    MailRule.objects.filter(pk=state['rule_id']).update(enabled=True)
print(json.dumps({'active_or_pending':active,'broker_queued':queued,'ready':ready,
                  'resumed':ready and bool(state.get('idle_once'))}))
'''


def main():
    state = json.loads(STATE.read_text())
    if state.get("completed_at"):
        subprocess.run(["systemctl", "--user", "disable", "--now", TIMER], check=True)
        return
    command = [str(Path.home() / ".local/bin/docker"), "compose", "--project-directory", str(ROOT),
               "-f", str(ROOT / "compose.yml"), "exec", "-T",
               "-e", "ST_IMPORT_RESUME_STATE=" + json.dumps(state),
               "webserver", "python", "-"]
    result = subprocess.run(command, input=CHECK, text=True, capture_output=True, check=True, timeout=50)
    status = json.loads(result.stdout)
    state["idle_once"] = status["ready"]
    state["last_check"] = time.time()
    state["last_status"] = status
    if status["resumed"]:
        state["completed_at"] = time.time()
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(state, indent=2) + "\n")
    temporary.chmod(0o600)
    temporary.replace(STATE)
    print(json.dumps(status))
    if status["resumed"]:
        subprocess.run(["systemctl", "--user", "disable", "--now", TIMER], check=True)
        subprocess.run(["systemctl", "--user", "start", "--no-block",
                        "stapp-paperless-backup.service"], check=True)


if __name__ == "__main__":
    main()
