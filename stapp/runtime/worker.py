"""Durable assistant coordinator: Clef Flash context hints, reusable Codex workers."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import tempfile
from agent import execute, reap_idle
from routing import ROUTER, load_catalog
from transport import rpc


def greeting_routine(job):
    if job['project'] != 'assistant' or job.get('thread'):
        return None
    phrase = job['text'].casefold().strip().rstrip('.!?').strip()
    phrase = re.sub(r'^(?:hey|okay|ok)\s+(?:st|s[.\s]+t)\b[.,!\s]*', '', phrase)
    if phrase in ('good night', 'goodnight'):
        return True, 'en', 'Good night. Night mode is on.'
    return {
        'good morning': (False, 'en', 'Good morning. The faceplate is awake.'),
        'dobrou noc': (True, 'cs', 'Dobrou noc. Noční režim je zapnutý.'),
        'dobré ráno': (False, 'cs', 'Dobré ráno. Displej je vzhůru.'),
    }.get(phrase)


def save_health(value, name="router-health.json"):
    data=Path(os.getenv('STAPP_DATA',Path.home()/'.local/share/stapp'))
    data.mkdir(parents=True,exist_ok=True,mode=0o700)
    with tempfile.NamedTemporaryFile(mode='w',dir=data,prefix='.router-health-',delete=False) as stream:
        json.dump(value,stream);temp=Path(stream.name)
    temp.replace(data/name)


def run(job):
    def emit(kind,text='',payload=None):
        return rpc({'op':'worker_event','kind':kind,'text':text,'payload':payload,'id':job['id'],'claim':job['claim']})
    if routine := greeting_routine(job):
        night, language, speech = routine
        emit('routing', '', {'effective_route':'display', 'reason':'greeting_routine', 'provider':'local'})
        ack = 'Zkontroluji displej.' if language == 'cs' else 'I’ll check the faceplate.'
        emit('acknowledged', ack, {'speech_text':ack})
        try:
            result = rpc({'op':'tools', 'name':'set_night_mode', 'args':{'enabled':night},
                          'job':job['id'], 'claim':job['claim'], 'key':'greeting'}, job['device'])
            if result.get('night_mode') is not night:
                raise ValueError('Faceplate power was not confirmed')
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            speech = 'Displej změnu nepotvrdil.' if language == 'cs' else 'The faceplate didn’t confirm the change.'
            return emit('failed', f'{speech} {error}', {'speech_text':speech, 'reply_mode':'closed'})
        return emit('completed', speech, {'speech_text':speech, 'reply_mode':'closed', 'night_mode':night})
    if os.getenv('STAPP_ASSISTANT_PROFILE','clef')=='legacy':
        from worker_legacy import run as legacy
        return legacy(job)
    try:
        catalog=load_catalog()
    except (OSError,ValueError,KeyError):
        # A broken install still provides the original text to a general agent.
        catalog={'catalog_version':'unavailable','instructions':'','routes':[{'id':'other','description':'General assistant','status':'fallback','manuals':[],'tools':[]} ]}
        decision={'effective_route':'other','reason':'catalog_unavailable','role':'advisory'}
    else:decision=ROUTER.decide(job,catalog)
    if decision['reason'] not in ('continuation', 'project'):
        save_health({'status':decision['reason'],'checked_at':time.time(),'provider':'cloudflare','model':'clef-flash'})
    emit('routing','',decision)
    emit('acknowledged','I’ll take a look.',{'speech_text':'I’ll take a look.'})
    return execute(job,decision,catalog,emit)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check-router',action='store_true',help='Classify one synthetic phrase; no agents or jobs')
    args=parser.parse_args()
    if args.check_router:
        result=ROUTER.decide({'project':'assistant','text':'Check the system memory usage.'},load_catalog())
        print(json.dumps(result));return 0 if result['reason']=='classified' else 1
    try:ROUTER.credentials();credential_status='configured_not_yet_called'
    except (OSError,KeyError,ValueError,TypeError):credential_status='missing_or_invalid_credentials'
    save_health({'status':credential_status,'checked_at':time.time(),'provider':'cloudflare','model':'clef-flash'})
    def work(job):
        try:run(job)
        except Exception as exc:
            with suppress(Exception):rpc({'op':'worker_event','kind':'failed','id':job['id'],'claim':job['claim'],'text':str(exc)[:2000],'payload':{'speech_text':'The request failed. Please check its details.'}})
    with ThreadPoolExecutor(max_workers=2,thread_name_prefix='st-agent') as pool:
        active=set()
        checked=0
        while True:
            if time.monotonic()-checked>5:
                save_health({"checked_at":time.time()}, "worker-health.json");checked=time.monotonic()
            active={t for t in active if not t.done()}
            if not active:reap_idle()
            if len(active)>=2:time.sleep(.25);continue
            try:
                job=rpc({'op':'claim_job'})
                if job:active.add(pool.submit(work,job))
                else:time.sleep(3 if os.getenv('STAPP_SSH') else .3)
            except (ValueError,OSError,subprocess.SubprocessError) as exc:
                print('Worker unavailable:',type(exc).__name__,file=sys.stderr,flush=True);time.sleep(3)


if __name__=='__main__':raise SystemExit(main())
