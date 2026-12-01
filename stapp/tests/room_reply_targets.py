"""Room invitation decisions and same-thread submission against an isolated daemon."""

import json
import os
from pathlib import Path
import unittest
import uuid
from unittest.mock import Mock, patch
import integration
import agent
import room_reply as decisions


class Decisions(unittest.TestCase):
    @patch.dict(os.environ, STAPP_ROUTER="clef-flash")
    def test_all_spoken_replies_use_the_provider_decision(self):
        for mode, words in [
            ("answer", "No."),
            ("follow_up", "Yes"),
            ("anything_else", "No, thanks."),
            ("answer", "Okay, that’s all."),
            ("anything_else", "No, add eggs instead."),
            ("answer", "Ne."),
            ("anything_else", "Ne, díky."),
            ("answer", "To je všechno."),
        ]:
            with self.subTest(words=words, mode=mode):
                router = Mock()
                router.choose.return_value = "background"
                self.assertEqual(
                    decisions.decide(mode, "Previous question?", words, router), "background"
                )
                router.choose.assert_called_once()
                key, context = router.choose.call_args.args[:2]
                self.assertEqual(key, "reply")
                self.assertEqual(
                    json.loads(context),
                    {"mode": mode, "invitation": "Previous question?", "reply": words},
                )

    def test_silence_and_disabled_provider_close_without_classification(self):
        for provider, words in [
            ("clef-flash", "  "),
            ("disabled", "Yes"),
            ("disabled", "No thanks"),
        ]:
            with (
                self.subTest(provider=provider, words=words),
                patch.dict(os.environ, STAPP_ROUTER=provider),
            ):
                router = Mock()
                self.assertEqual(
                    decisions.decide("follow_up", "Want the list?", words, router), "background"
                )
                router.choose.assert_not_called()

    def test_uncertain_or_unavailable_decisions_close_capture(self):
        for reason in ("uncertain", "timeout", "input_budget", "missing_or_invalid_credentials"):
            with self.subTest(reason=reason):
                router = Mock()

                def fallback(key, state, instructions, choices, policy, finish):
                    return finish(reason, raw_choice="continue")

                router.choose.side_effect = fallback
                with patch.dict(os.environ, STAPP_ROUTER="clef-flash"):
                    outcome = decisions.decide(
                        "follow_up", "Want the list?", "Some dialogue.", router
                    )
                self.assertEqual(outcome, "background")


class Targets(unittest.TestCase):
    def setUp(self):
        self.server = integration.isolated_room(
            self, {"Include tomorrow?": "continue", "Anything else?": "close"}
        )

    def new(self, voice=True):
        self.server.ask("room", "A synthetic request", voice=voice)
        return self.server.rpc({"op": "claim_job"}, "owner")

    def event(self, job, kind, text, mode):
        self.server.rpc(
            {
                "op": "worker_event",
                "id": job["id"],
                "claim": job["claim"],
                "kind": kind,
                "text": text,
                "payload": {"speech_text": text, "reply_mode": mode},
            },
            "owner",
        )
        event = self.server.rpc({"op": "status", "id": job["id"]}, "room")["events"][-1]
        return dict(reply_to=job["id"], reply_event=event["seq"])

    def test_worker_requests_and_delivers_a_spoken_invitation(self):
        job = self.new()
        Path(job["cwd"]).mkdir(exist_ok=True, parents=True)
        catalog = json.loads((integration.root / "assistant/routing/catalog.json").read_text())
        thread = "test-spoken-turn"
        answer = {
            "display_text": "The list is ready.",
            "speech_text": "Do you want me to read it?",
            "status": "completed",
            "reply_mode": "follow_up",
        }
        connection = Mock(next_id=0)
        connection.request.return_value = {"thread": {"id": thread}}
        connection.receive.side_effect = [
            {
                "method": "item/completed",
                "params": {
                    "threadId": thread,
                    "item": {"type": "agentMessage", "text": json.dumps(answer)},
                },
            },
            {
                "method": "turn/completed",
                "params": {"threadId": thread, "turn": {"status": "completed"}},
            },
        ]

        def emit(kind, text="", payload=None):
            return self.server.rpc(
                {
                    "op": "worker_event",
                    "id": job["id"],
                    "claim": job["claim"],
                    "kind": kind,
                    "text": text,
                    "payload": payload,
                },
                "owner",
            )

        with patch.object(agent, "connection", return_value=connection):
            agent.execute(job, {"effective_route": "other"}, catalog, emit)
        turn = connection.send.call_args.args[0]
        self.assertIn("reply_mode", turn["params"]["outputSchema"]["required"])
        event = self.server.rpc({"op": "status", "id": job["id"]}, "room")["events"][-1]
        self.assertEqual(event["payload"]["speech_text"], answer["speech_text"])
        self.assertEqual(event["payload"]["reply_mode"], "follow_up")
        self.assertTrue(
            self.server.rpc(
                {"op": "room_reply_available", "reply_to": job["id"], "reply_event": event["seq"]},
                "room",
            )
        )

    def test_exact_question_even_when_two_jobs_are_waiting(self):
        a, b = self.new(), self.new()
        self.event(a, "question", "What color?", "answer")
        target = self.event(b, "question", "Include tomorrow?", "answer")
        with self.assertRaises(ValueError):
            self.server.rpc(dict(target, op="room_reply_available"), "pc")
        self.assertEqual(
            self.server.rpc(dict(target, op="room_reply_intent", text="No."), "room"), "continue"
        )
        req = dict(target, op="ask", text="No.", voice=True, id=str(uuid.uuid4()))
        self.assertEqual(self.server.rpc(req, "room")["id"], b["id"])
        self.assertEqual(self.server.rpc(req, "room")["id"], b["id"])
        self.server.event(b, "poll")
        self.event(b, "question", "And next week?", "answer")
        self.assertFalse(self.server.rpc(dict(target, op="room_reply_available"), "room"))
        self.assertTrue(self.server.rpc(dict(req, id=str(uuid.uuid4())), "room")["expired"])
        self.assertIsNone(self.server.event(b, "poll"))
        self.assertIsNone(self.server.event(a, "poll"))

    def test_completed_invitation_keeps_thread_and_cannot_be_consumed_twice(self):
        pending, finished = self.new(), self.new()
        self.event(pending, "question", "What color?", "answer")
        self.server.event(finished, "thread", "thread-1")
        target = self.event(finished, "completed", "Anything else?", "anything_else")
        self.assertEqual(
            self.server.rpc(dict(target, op="room_reply_intent", text="No thanks."), "room"),
            "close",
        )
        req = dict(
            target,
            op="ask",
            id=str(uuid.uuid4()),
            text="Add eggs.",
            voice=True,
            parent=finished["id"],
        )
        self.assertEqual(self.server.rpc(req, "room"), self.server.rpc(req, "room"))
        self.assertTrue(self.server.rpc(dict(req, id=str(uuid.uuid4())), "room")["expired"])
        self.assertEqual(self.server.rpc({"op": "claim_job"}, "owner")["thread"], "thread-1")
        self.assertIsNone(self.server.event(pending, "poll"))

    def test_web_continuation_retires_earlier_completed_invitation(self):
        job = self.new()
        self.server.event(job, "thread", "thread-1")
        target = self.event(job, "completed", "Would you like the list?", "follow_up")
        self.assertTrue(self.server.rpc(dict(target, op="room_reply_available"), "room"))
        self.server.ask("room", "A later web follow-up", parent=job["id"])
        self.assertFalse(self.server.rpc(dict(target, op="room_reply_available"), "room"))

    def test_text_origin_and_permission_questions_keep_wake_gate(self):
        text_job = self.new(voice=False)
        spoken = self.new()
        for target in [
            self.event(text_job, "question", "Want more?", "answer"),
            self.event(spoken, "question", "Approve access?", "closed"),
        ]:
            self.assertFalse(self.server.rpc(dict(target, op="room_reply_available"), "room"))


if __name__ == "__main__":
    unittest.main()
