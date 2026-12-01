# Voice assistant future work

The current implementation plan is [here](../IMPLEMENTATION.md).

## Android microphone widget

The [Android widget companion](../../widgets/README.md) uses the system speech recognition activity, keeps request IDs across retries, and speaks replies on the originating phone. The listening dialog follows the speech provider installed on the device. Remaining phone work:

- Verify physical microphone accuracy, lock-screen transitions and offline language support on Nothing OS.
- Compare on-device recognition with bounded home-server transcription for battery, latency and recognition accuracy.
- Evaluate continuing capture outside the visible activity with Android’s microphone foreground-service rules, if longer dictation needs it.

## Additional forms and improvements

- [ ] Browser-owned microphone capture; the console already triggers dictation on paired native clients.
- [ ] Headset/controller button activation on desktop.
- [ ] Echo cancellation and spoken interruption during TTS.
- [ ] Further endpoint languages and voices, selected using actual recordings.
- [ ] Multi-intent or hierarchical routing when measurements justify it.
- [ ] Optional cloud speech/continuous voice frontend, configured independently
  from local classification and subscription-backed agent execution.

## Completed follow-up work

Herdr assistant follow-ups, question answers and cancellation now use the ST
coordinator. The console includes device settings/status, microphone and speaker
tests, and button-triggered dictation. See the [native guide](assistant-native.md).
