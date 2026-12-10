"""Classifier failures, context isolation, and durable speech/cancellation semantics."""
import io
import json
import os
import socketserver
import threading
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.request

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'runtime'))
from routing import Router,build_context
from agent import output
import integration
from transport import rpc

CATALOG=json.loads((Path(__file__).resolve().parents[1]/'assistant/routing/catalog.json').read_text())
class FakeResponse(io.BytesIO):
    def __enter__(self):return self
    def __exit__(self,*args):self.close()
class Provider:
    def __init__(self,choice='planner',error=None,delay=0):self.choice=choice;self.error=error;self.delay=delay;self.calls=[]
    def open(self,request,timeout):
        self.calls.append(request);time.sleep(self.delay)
        if self.error:raise self.error
        criteria=json.loads(request.data)['questions']['route']['criteria']
        answer={'choice':self.choice,'probabilities':{k:1.0 if k==self.choice else 0.0 for k in criteria}}
        return FakeResponse(json.dumps({'success':True,'result':{'answers':{'route':answer}}}).encode())
class Routing(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
        (self.root/'token').write_text('synthetic-token')
        self.config=self.root/'config.json';self.config.write_text(json.dumps({'account_id':'a'*32,'api_token_file':'token'}))
        self.job={'text':'Create a task','id':'synthetic','device':'room','project':'assistant','cwd':str(self.root)}
    def router(self,provider,deadline=.1):
        router=Router(self.config,provider,deadline);self.addCleanup(router.pool.shutdown);return router
    def test_only_transcript_and_criteria_leave_machine(self):
        provider=Provider();r=self.router(provider).decide(self.job,CATALOG)
        self.assertEqual(r['effective_route'],'planner')
        data=json.loads(provider.calls[0].data)
        self.assertEqual(data['state'],self.job['text']);self.assertEqual(set(data),{'model','state','questions'})
        self.assertNotIn('manuals',str(data));self.assertNotIn('synthetic-token',str(r))
    def test_followup_and_oversized_request_bypass_network(self):
        p=Provider();r=self.router(p)
        self.assertEqual(r.decide(dict(self.job,thread='existing'),CATALOG)['reason'],'continuation')
        self.assertEqual(r.decide(dict(self.job,text='č'*20000),CATALOG)['reason'],'input_budget')
        self.assertFalse(p.calls)
    def test_bad_key_stops_retries_until_replaced(self):
        p=Provider(error=urllib.error.HTTPError('https://example.invalid',403,'Forbidden',{},None));r=self.router(p)
        self.assertEqual(r.decide(self.job,CATALOG)['reason'],'authentication')
        r.decide(self.job,CATALOG);self.assertEqual(len(p.calls),1)
        (self.root/'token').write_text('replacement');p.error=None
        self.assertEqual(r.decide(self.job,CATALOG)['effective_route'],'planner');self.assertEqual(len(p.calls),2)
    def test_rate_limit_backoff(self):
        p=Provider(error=urllib.error.HTTPError('https://example.invalid',429,'Rate limited',{'Retry-After':'60'},None));r=self.router(p)
        self.assertEqual(r.decide(self.job,CATALOG)['reason'],'rate_limit')
        self.assertEqual(r.decide(self.job,CATALOG)['reason'],'backoff');self.assertEqual(len(p.calls),1)
    def test_deadline_does_not_spawn_unbounded_background_calls(self):
        p=Provider(delay=.15);r=self.router(p,deadline=.02);start=time.monotonic()
        self.assertEqual(r.decide(self.job,CATALOG)['reason'],'timeout');self.assertLess(time.monotonic()-start,.1)
        for _ in range(5):r.decide(self.job,CATALOG)
        self.assertEqual(len(p.calls),1)
    def test_unknown_choice_cannot_become_tool_or_path(self):
        r=self.router(Provider(choice='../../private'))
        self.assertEqual(r.decide(self.job,CATALOG)['effective_route'],'other')
    def test_context_never_follows_catalog_symlink_outside_manuals(self):
        manuals=self.root/'manuals';manuals.mkdir();secret=self.root/'secret';secret.write_text('DO NOT LOAD')
        (manuals/'escape.md').symlink_to(secret)
        catalog={'routes':[{'id':'other','description':'Other','status':'fallback','manuals':['escape.md','../secret.md'],'tools':[]}]}
        result=build_context(self.job,{'effective_route':'other'},catalog)
        self.assertEqual(result['initial_context'],[]);self.assertEqual(result['transcript'],self.job['text'])
    def test_structured_output_does_not_read_code_or_claim_missing_success(self):
        self.assertEqual(output('broken')['status'],'failed')
        r=output(json.dumps({'display_text':'Full result','speech_text':'``` private logs ```','status':'completed'}))
        self.assertNotIn('private',r['speech_text']);self.assertEqual(r['display_text'],'Full result')

    def test_only_standalone_greetings_run_directly_and_failures_are_reported(self):
        from worker import greeting_routine, run
        job = dict(self.job, claim='fixture', text='Good morning!')
        for text in ('Translate good morning', 'Good morning, what time is it?', 'Say good night to Dad'):
            self.assertIsNone(greeting_routine(dict(job, text=text)))
        self.assertIsNone(greeting_routine(dict(job, thread='ongoing')))
        self.assertIsNone(greeting_routine(dict(job, project='software')))
        events = []
        def fake_rpc(request, device=None):
            if request['op'] == 'tools':
                self.assertEqual((device, request['args']), ('room', {'enabled':False}))
                raise ValueError('The paired display is disconnected.')
            events.append(request)
        with patch('worker.rpc', side_effect=fake_rpc):
            run(job)
        self.assertEqual([e['kind'] for e in events], ['routing','acknowledged','failed'])
        self.assertIn('disconnected', events[-1]['text'])

    def test_short_design_followup_context_is_scoped_to_its_device(self):
        from agent import current_design
        path=self.root/'droid-world';path.mkdir()
        active={'id':'synthetic','phase':'designing'}
        (path/'state.json').write_text(json.dumps({'job':active}))
        with patch.dict(os.environ, STAPP_WEB=str(self.root)):
            denied=Mock(side_effect=ValueError('Unknown droid job'))
            self.assertIsNone(current_design(denied))
            own=Mock(return_value={'id':'synthetic','status':'designing','prompt':'private'})
            self.assertEqual(current_design(own),'synthetic')
            (path/'state.json').write_text(json.dumps({'job':None}))
            self.assertIsNone(current_design(own))
            own.assert_called_once_with('droid_status', {'id':'synthetic'}, 'house-context')

    def test_voice_object_edits_bind_to_device_and_report_partial_failure(self):
        from agent import execute, selected_tools
        job = dict(self.job, claim='temporary-lease', text='Switch on both lamps inside your virtual home.')
        schemas = {tool['name'] for tool in selected_tools({'effective_route':'droid_house'}, CATALOG)}
        self.assertTrue({'droid_objects', 'droid_set_object'} <= schemas)
        self.assertNotIn('droid_set_object', {tool['name'] for tool in selected_tools({'effective_route':'display'}, CATALOG)})
        def invoke(request, device):
            self.assertEqual((device, request['job'], request['claim']), ('room', job['id'], job['claim']))
            if request['name'] == 'droid_objects':
                return {'objects':[{'id':'desk','states':['on','off'],'version':1}]}
            if request['args']['object'] == 'desk':
                return {'object':{'id':'desk','state':'on','version':2}}
            raise ValueError('Object changed')
        conn = Mock(next_id=0)
        conn.request.return_value = {'thread':{'id':'voice'}}
        calls = [('droid_objects',{}), ('droid_set_object',{'object':'desk','state':'on','expectedVersion':1}),
                 ('droid_set_object',{'object':'porch','state':'on','expectedVersion':2})]
        conn.receive.side_effect = [
            {'method':'item/tool/call','id':10+i,'params':{'threadId':'voice','tool':name,'arguments':args,'callId':str(i)}}
            for i, (name,args) in enumerate(calls)
        ] + [
            {'method':'item/completed','params':{'threadId':'voice','item':{'type':'agentMessage',
             'text':json.dumps({'speech_text':'Both lamps are on.', 'display_text':'Both lamps are on.', 'status':'completed'})}}},
            {'method':'turn/completed','params':{'threadId':'voice','turn':{'status':'completed'}}}
        ]
        with patch('agent.connection', return_value=conn), patch('agent.rpc', side_effect=invoke), patch('agent.current_design', return_value=None):
            result = execute(job, {'effective_route':'droid_house'}, CATALOG, lambda *args: None)
        self.assertEqual(result['status'],'failed')
        self.assertEqual([x['tool'] for x in result['confirmed_tools']], ['droid_objects','droid_set_object'])

    def test_shopping_confirms_only_a_successful_rohlik_call_in_this_turn(self):
        from agent import execute
        call = {'type': 'mcpToolCall', 'id': 'lookup', 'server': 'rohlik',
                'tool': 'batch_search_products', 'status': 'completed', 'result': {'content': []}}
        answer = {'display_text': 'Oats', 'speech_text': 'Oats', 'status': 'completed'}
        for turn, changes, expected in (
            ('current', {}, True),
            ('current', {'status': 'failed', 'error': {'message': 'Login required'}}, False),
            ('current', {'result': None}, False),
            ('current', {'server': 'unrelated'}, False),
            ('previous', {}, False),
        ):
            with self.subTest(turn=turn, changes=changes):
                conn = Mock(next_id=0)
                conn.request.return_value = {'thread': {'id': 'shopping-thread'}}
                conn.receive.side_effect = [
                    {'id': 1, 'result': {'turn': {'id': 'current'}}},
                    {'method': 'item/completed', 'params': {'threadId': 'shopping-thread',
                     'turnId': turn, 'item': dict(call, **changes)}},
                    {'method': 'item/completed', 'params': {'threadId': 'shopping-thread',
                     'turnId': 'current', 'item': {'type': 'agentMessage', 'text': json.dumps(answer)}}},
                    {'method': 'turn/completed', 'params': {'threadId': 'shopping-thread',
                     'turn': {'id': 'current', 'status': 'completed'}}},
                ]
                with patch('agent.connection', return_value=conn):
                    result = execute(dict(self.job, text='Find oats'), {'effective_route': 'shopping'},
                                     CATALOG, lambda *args: None)
                self.assertEqual(result['status'], 'completed' if expected else 'failed')
                self.assertEqual(result['confirmed_tools'], [
                    {'tool': 'rohlik.batch_search_products', 'call_id': 'lookup'}
                ] if expected else [])

    def test_tv_requests_are_answered_in_english(self):
        from agent import execute
        def instructions(device):
            conn = Mock(next_id=0)
            conn.request.return_value = {'thread':{'id':'tv'}}
            conn.receive.side_effect = [
                {'method':'item/completed','params':{'threadId':'tv','item':{'type':'agentMessage',
                 'text':json.dumps({'speech_text':'Done.', 'display_text':'Done.', 'status':'completed'})}}},
                {'method':'turn/completed','params':{'threadId':'tv','turn':{'status':'completed'}}}
            ]
            with patch('agent.connection', return_value=conn), patch('agent.current_design', return_value=None):
                execute(dict(self.job, device=device, text='Однабле.'), {'effective_route':'other'}, CATALOG, lambda *args: None)
            return conn.request.call_args_list[0].args[1]['developerInstructions']
        tv = instructions('tv')
        self.assertIn('in English', tv)
        self.assertIn('whatever language the transcript is in', tv)
        self.assertNotIn('the user language', tv)
        room = instructions('room')
        self.assertIn('in the user language', room)
        self.assertNotIn('living-room TV', room)


class Events(integration.Daemon):
    def test_voice_and_app_share_faceplate_power_and_restore_after_restart(self):
        from worker import run
        pairing = "a" * 64
        (self.data / "monitor.json").write_text(json.dumps({
            "faceplate_edid_sha256":pairing, "data_dir":str(self.data)}))
        preference = self.data / "faceplate-night-mode.json"
        def remember(enabled, fingerprint=pairing):
            temp = preference.with_suffix(".tmp")
            temp.write_text(json.dumps({"fingerprint":fingerprint, "night_mode":enabled}))
            temp.replace(preference)
        remember(True, "b" * 64)  # A previous pairing must not put this one to sleep.
        commands = []
        class Helper(socketserver.StreamRequestHandler):
            def handle(self):
                command = self.rfile.readline()
                commands.append(command)
                enabled = command == b"on\n"
                remember(enabled)
                self.wfile.write(json.dumps({"available":True, "night_mode":enabled,
                                             "night_mode_requested":enabled, "error":None}).encode())
        runtime = self.data / "sm-manager"
        runtime.mkdir()
        helper = socketserver.UnixStreamServer(str(runtime / "faceplate.sock"), Helper)
        self.addCleanup(helper.server_close)
        threading.Thread(target=helper.serve_forever, daemon=True).start()
        self.addCleanup(helper.shutdown)
        path = "/api/faceplate-power"
        with self.assertRaises(urllib.error.HTTPError) as denied:
            self.http(path)
        denied.exception.close()
        self.assertEqual(denied.exception.code, 401)
        request = urllib.request.Request(self.url + path, headers={"Authorization":"Bearer test-panel"})
        def states(stream):
            return (json.loads(line[5:]) for line in stream if line.startswith(b"data:"))
        with urllib.request.urlopen(request, timeout=5) as stream:
            changes = states(stream)
            self.assertFalse(next(changes))
            for phrase, target in [("Hey S.T., good night!", True), ("Good morning.", False)]:
                self.ask("room", phrase, voice=True)
                job = self.rpc({"op":"claim_job"}, "owner")
                with patch("worker.ROUTER.decide", side_effect=AssertionError("routine needs no cloud")):
                    run(job)
                events = self.rpc({"op":"status", "id":job["id"]}, "room")["events"]
                self.assertEqual(events[-1]["kind"], "completed")
                self.assertEqual(next(changes), target)
            # The existing app/CLI helper can change the preference independently.
            remember(True)
            self.assertTrue(next(changes))
        self.assertEqual(commands, [b"on\n", b"off\n"])
        self.stop()
        self.start()
        with urllib.request.urlopen(request, timeout=5) as stream:
            self.assertTrue(next(states(stream)))
        with self.assertRaisesRegex(ValueError, "active assistant request"):
            self.rpc({"op":"tools", "name":"set_night_mode", "args":{"enabled":False}}, "room")
        self.assertEqual(len(commands), 2)

    def test_phone_has_its_own_durable_request_and_spoken_reply(self):
        import uuid
        message = {'op': 'ask', 'id': str(uuid.uuid4()), 'text': 'Synthetic phone question', 'voice': True}
        first = rpc(message, 'phone')
        self.assertEqual(rpc(message, 'phone'), first)
        job = rpc({'op': 'claim_job'}, 'owner')
        self.assertEqual(job['device'], 'phone')
        self.event(job, 'completed', 'Phone reply')
        self.assertEqual(rpc({'op': 'status', 'id': first['id']}, 'phone')['events'][-1]['text'], 'Phone reply')
        self.assertEqual(rpc({'op': 'inbox', 'after': 0}, 'room'), [])

    def test_new_migration_preserves_cli_notes_and_deduplicates_ack(self):
        self.ask('room','Synthetic question');job=rpc({'op':'claim_job'},'owner')
        for _ in range(2):self.event(job,'acknowledged','I will check.')
        rpc({'op':'worker_event','id':job['id'],'claim':job['claim'],'kind':'completed','text':'Complete display','payload':{'speech_text':'Short speech'}},'owner')
        events=rpc({'op':'inbox','after':0},'room')
        self.assertEqual(sum(e['kind']=='acknowledged' for e in events),1)
        self.assertEqual(events[-1]['payload']['speech_text'],'Short speech')
        self.assertEqual(rpc({'op':'inbox','after':0},'pc'),[])
        self.stop();self.start()
        self.assertEqual(rpc({'op':'inbox','after':events[-2]['seq']},'room')[-1]['text'],'Complete display')
    def test_cancel_invalidates_claim_and_is_device_scoped(self):
        self.ask('room','Synthetic cancellable');job=rpc({'op':'claim_job'},'owner')
        with self.assertRaises(ValueError):rpc({'op':'cancel','id':job['id']},'pc')
        rpc({'op':'cancel','id':job['id']},'room')
        with self.assertRaises(ValueError):self.event(job,'completed','Wrong completion')
        self.assertEqual(rpc({'op':'status','id':job['id']},'room')['status'],'cancelled')

    def test_bare_spoken_answer_retries_are_durable_and_device_scoped(self):
        import uuid
        self.ask('room','Ask for a choice');job=rpc({'op':'claim_job'},'owner')
        self.event(job,'question','Which color?')
        req={'op':'ask','id':str(uuid.uuid4()),'text':'blue','voice':True}
        first=rpc(req,'room');again=rpc(req,'room')
        self.assertEqual(first,again);self.assertEqual(first['id'],job['id'])
        self.assertEqual(self.event(job,'poll'),'blue')
        with self.assertRaises(ValueError):rpc(req,'pc')

    def test_spoken_submission_retry_does_not_answer_its_question(self):
        submitted=self.ask('room','Create a task',voice=True);job=rpc({'op':'claim_job'},'owner')
        self.event(job,'question','What title?')
        self.assertEqual(rpc(submitted,'room')['id'],job['id'])
        self.assertEqual(rpc({'op':'status','id':job['id']},'room')['status'],'waiting')
        self.assertIsNone(self.event(job,'poll'))
        other=self.ask('room','New request. Explain the sky',voice=True)
        self.assertNotEqual(other['id'],job['id'])
        self.assertEqual(rpc({'op':'status','id':job['id']},'room')['status'],'waiting')

    def test_native_stop_marks_unsent_capture_and_cancels_active_job(self):
        import subprocess,uuid
        self.ask('room','Cancellable native request');job=rpc({'op':'claim_job'},'owner')
        state=self.data/'client';(state/'outbox').mkdir(parents=True)
        pending=str(uuid.uuid4());capturing=str(uuid.uuid4())
        (state/'last-request.json').write_text(json.dumps({'id':job['id']}))
        (state/'active-capture.json').write_text(json.dumps({'id':capturing}))
        (state/'outbox/pending.json').write_text(json.dumps({'op':'ask','id':pending,'text':'Unsent'}))
        binary=Path(__file__).resolve().parents[1]/'target/release/st-voice'
        subprocess.run([str(binary),'--state',str(state),'--device','room','--control','stop'],check=True,capture_output=True)
        for ident in [job['id'],pending,capturing]:self.assertTrue((state/'cancelled'/ident).exists())
        self.assertEqual(rpc({'op':'status','id':job['id']},'room')['status'],'cancelled')

    def test_release_wake_is_bound_to_authenticated_device(self):
        import uuid
        first=str(uuid.uuid4());second=str(uuid.uuid4())
        self.assertTrue(rpc({'op':'wake','id':first},'room')['accepted'])
        rpc({'op':'release_wake','id':first},'pc')
        self.assertFalse(rpc({'op':'wake','id':second},'pc')['accepted'])
        rpc({'op':'release_wake','id':first},'room')
        self.assertTrue(rpc({'op':'wake','id':second},'pc')['accepted'])

    def test_droid_voice_reports_enrollment_to_origin(self):
        from agent import execute
        self.stop()
        self.env["STAPP_DROID_HELPER"] = str(integration.root / "tests/fixtures/droid_rpc.py")
        self.start()
        self.ask('phone', 'Build a synthetic reading nook')
        job = self.rpc({'op': 'claim_job'}, 'owner')
        Path(job['cwd']).mkdir(parents=True, exist_ok=True)
        conn = Mock(next_id=0)
        conn.request.return_value = {'thread': {'id': 'droid-thread'}}
        conn.receive.side_effect = [
            {'method':'item/tool/call', 'id':55, 'params':{'threadId':'droid-thread',
             'tool':'call_capability_tool', 'arguments':{'name':'droid_query','arguments':{
             'prompt':'Add a synthetic reading nook', 'reply_language':'en'}}, 'callId':'house-build'}},
            {'method':'item/completed', 'params':{'threadId':'droid-thread','item':{'type':'agentMessage',
             'text':json.dumps({'display_text':'The room is built.', 'speech_text':'The room is built.', 'status':'completed'})}}},
            {'method':'turn/completed', 'params':{'threadId':'droid-thread','turn':{'status':'completed'}}}
        ]
        def emit(kind, text='', payload=None):
            return self.rpc({'op':'worker_event','id':job['id'],'claim':job['claim'],
                             'kind':kind,'text':text,'payload':payload}, 'owner')
        with patch('agent.connection', return_value=conn):
            result = execute(job, {'effective_route':'other'}, CATALOG, emit)
        self.assertEqual(result['speech_text'], 'I’ve received the request for my house.')
        self.assertIn(job['id'], result['display_text'])
        self.assertEqual(result['droid_job'], {'id':job['id'],'status':'queued'})
        self.assertEqual(self.rpc({'op':'inbox'}, 'room'), [])
        last = self.rpc({'op':'inbox'}, 'phone')[-1]
        self.assertEqual(last['payload']['droid_job'], result['droid_job'])

    def test_failed_house_tool_after_discovery_cannot_report_success(self):
        from agent import execute
        self.stop()
        self.env["STAPP_DROID_HELPER"] = str(integration.root / "tests/fixtures/droid_rpc.py")
        self.start()
        self.ask('room', 'Reject this synthetic request')
        job = self.rpc({'op': 'claim_job'}, 'owner')
        Path(job['cwd']).mkdir(parents=True, exist_ok=True)
        conn = Mock(next_id=0)
        conn.request.return_value = {'thread': {'id': 'native'}}
        conn.receive.side_effect = [
            {'method':'item/tool/call','id':51,'params':{'threadId':'native','tool':'discover_capability',
             'arguments':{'route':'droid_house'},'callId':'context'}},
            {'method':'item/tool/call','id':52,'params':{'threadId':'native','tool':'call_capability_tool',
             'arguments':{'name':'droid_query','arguments':{'prompt':'Reject this synthetic request'}},
             'callId':'failed-build'}},
            {'method':'item/completed','params':{'threadId':'native','item':{'type':'agentMessage',
             'text':json.dumps({'speech_text':'Done.', 'display_text':'Done.', 'status':'completed'})}}},
            {'method':'turn/completed','params':{'threadId':'native','turn':{'status':'completed'}}}
        ]
        with patch('agent.connection', return_value=conn):
            result = execute(job, {'effective_route':'other'}, CATALOG, lambda *args: None)
        self.assertEqual(result['status'], 'failed')
        self.assertNotIn('droid_job', result)

    def test_dynamic_tools_bind_to_job_and_release_thread(self):
        from agent import execute,OUTPUT_SCHEMA
        import sqlite3
        case=self
        class Fake:
            def __init__(self):self.next_id=0;self.messages=[];self.requests=[]
            def project(self,cwd,heartbeat):return 'project'
            def request(self,method,params,heartbeat=None):
                self.requests.append((method,params))
                return {'thread':{'id':'native-thread'}}
            def send(self,msg):
                self.messages.append(msg)
                if msg.get('method')=='turn/start':
                    case.assertEqual(msg['params']['model'],'gpt-6-luna')
                    case.assertEqual(msg['params']['effort'],'low')
                    case.assertEqual(msg['params']['input'][0]['text'],'Save my synthetic note')
                    case.assertEqual(msg['params']['outputSchema'],OUTPUT_SCHEMA)
            def receive(self,timeout):return events.pop(0)
            def close(self):pass
        fake=Fake()
        events=[{'method':'item/permissions/requestApproval','id':97,'params':{'threadId':'native-thread','permissions':{'network':{'enabled':True}},'reason':'Synthetic spoken approval'}},
            {'method':'item/permissions/requestApproval','id':98,'params':{'threadId':'native-thread','permissions':{'network':{'enabled':True}},'reason':'Synthetic access check'}},
            {'method':'item/tool/call','id':99,'params':{'threadId':'native-thread','tool':'save_note','arguments':{'title':'Contract test','body':'Isolated'},'callId':'call-1'}},
            {'method':'item/completed','params':{'threadId':'native-thread','item':{'type':'agentMessage','text':json.dumps({'display_text':'Saved','speech_text':'Saved','status':'completed'})}}},
            {'method':'turn/completed','params':{'threadId':'native-thread','turn':{'status':'completed'}}}]
        self.ask('room','Save my synthetic note');job=rpc({'op':'claim_job'},'owner')
        Path(job['cwd']).mkdir(parents=True,exist_ok=True)
        answers=iter(['Approve.','Decline.'])
        def emit(kind,text='',payload=None):
            result=rpc({'op':'worker_event','id':job['id'],'claim':job['claim'],'kind':kind,'text':text,'payload':payload},'owner')
            if kind=='question':rpc({'op':'answer','id':job['id'],'text':next(answers)},'room')
            return result
        with patch('agent.connection',return_value=fake):
            result=execute(job,{'effective_route':'notes'},CATALOG,emit)
        with sqlite3.connect(self.data/'stapp.sqlite') as db:
            self.assertEqual(db.execute('SELECT title,content_text FROM notes').fetchall(),[('Contract test','Isolated')])
        self.assertEqual(result['confirmed_tools'][0]['call_id'],'call-1')
        self.assertEqual(fake.requests[-1],('thread/unsubscribe',{'threadId':'native-thread'}))
        self.assertTrue(next(x for x in fake.messages if x.get('id')==99)['result']['success'])
        self.assertEqual(next(x for x in fake.messages if x.get('id')==97)['result'],{'permissions':{'network':{'enabled':True}},'scope':'turn'})
        self.assertEqual(next(x for x in fake.messages if x.get('id')==98)['result'],{'permissions':{},'scope':'turn'})

if __name__=='__main__':unittest.main()
