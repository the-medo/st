import json
from pathlib import Path
import stat
import tempfile
import unittest

from integrations.ovis.bridge import lifecycle, organization

HOUR = 3600


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def life(self, done=None, opened=None):
        return {'done': done or {}, 'opened': opened or {}}

    def test_marking_done_closes_after_the_grace_period(self):
        life = self.life(done={'c': 1000})
        self.assertEqual(lifecycle.close_after('c', life, last_activity=900), 1000 + lifecycle.GRACE)

    def test_reopening_or_using_a_done_conversation_keeps_it_for_a_day(self):
        life = self.life(done={'c': 1000}, opened={'c': 2000})
        self.assertEqual(lifecycle.close_after('c', life, 900), 2000 + lifecycle.KEEP)
        # A message sent after marking done counts like an open, from its own time.
        self.assertEqual(lifecycle.close_after('c', self.life(done={'c': 1000}), 5000), 5000 + lifecycle.KEEP)

    def test_opens_before_the_mark_do_not_postpone_closing(self):
        life = self.life(done={'c': 1000}, opened={'c': 500})
        self.assertEqual(lifecycle.close_after('c', life, 800), 1000 + lifecycle.GRACE)

    def test_older_marks_without_a_time_wait_a_day_after_the_last_activity(self):
        self.assertEqual(lifecycle.close_after('c', self.life(), 10 * HOUR), 10 * HOUR + lifecycle.KEEP)
        self.assertEqual(lifecycle.close_after('c', self.life(), None), 0)

    def test_only_a_quiet_idle_terminal_is_closable(self):
        now = 100 * HOUR
        quiet = (now - lifecycle.QUIET) * 1000
        for state, changed, expected in [('idle', quiet, True), ('done', quiet, True), ('idle', None, True),
                                         ('idle', quiet + 1000, False), ('working', quiet, False),
                                         ('blocked', quiet, False), (None, quiet, False)]:
            with self.subTest(state=state, changed=changed):
                terminal = {'status': {'state': state} if state else None, 'status_ms': changed}
                self.assertIs(lifecycle.closable(terminal, now), expected)

    def test_times_are_saved_privately_and_forgotten_when_undone(self):
        lifecycle.mark(self.root, 'c', True, now=10)
        lifecycle.opened(self.root, 'c', now=20)
        lifecycle.mark(self.root, 'd', True, now=30)
        self.assertEqual(lifecycle.load(self.root), {'done': {'c': 10, 'd': 30}, 'opened': {'c': 20}})
        self.assertEqual(stat.S_IMODE((self.root / lifecycle.FILE).stat().st_mode), 0o600)
        lifecycle.mark(self.root, 'c', False)
        self.assertEqual(lifecycle.load(self.root), {'done': {'d': 30}, 'opened': {}})
        lifecycle.forget_except(self.root, set())
        self.assertEqual(lifecycle.load(self.root), {'done': {}, 'opened': {}})

    def test_invalid_saved_times_are_ignored(self):
        (self.root / lifecycle.FILE).write_text(json.dumps({'done': {'c': 'soon', 'd': 5}, 'opened': None}))
        self.assertEqual(lifecycle.load(self.root), {'done': {'d': 5}, 'opened': {}})

    def test_setting_done_records_and_clears_its_time(self):
        change = dict(operation='set-done', projectId='a', threadId='c', done=True)
        organization.update(self.root, ['a'], {'c': 'a'}, change)
        self.assertIn('c', lifecycle.load(self.root)['done'])
        organization.update(self.root, ['a'], {'c': 'a'}, {**change, 'done': False})
        self.assertNotIn('c', lifecycle.load(self.root)['done'])


if __name__ == '__main__':
    unittest.main()
