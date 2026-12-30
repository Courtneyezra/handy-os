# Recorded provider exchanges

What a provider sent us, kept so a V1 journey can play it back with no network and no credential
(`ben_call` and `ben_record_call` beats). Each directory is one exchange.

| File            | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `twilio.json`   | `parentCallSid`, and `callbacks`: each with `at` (seconds after the call was placed), `route` (the bridge webhook it reached: `answer`, `accept`, `customer`, `notice`, `dialled`, `status`, `recording-status`) and `fields` (the form fields Twilio posted). `transcribedAt` and `handedToDeskAt` are when the recording's transcript came back and when the desk's queue next ran, in the same seconds. A call nobody answered has no recording, so neither, and no `deepgram.json`. |
| `deepgram.json` | `response`: the body Deepgram's prerecorded endpoint returned for the recording (Nova-3, `en-GB`, multichannel, diarised).                                                                                                                                                                                                                                                                                                                                                              |

## Data

Every exchange here is invented (`source: invented`): no real person, number, postcode or recording.
Phone numbers are in Ofcom's drama ranges, call and recording ids are made up, and the words were
written for the journey. An exchange recorded from a real call would first pass the fixture pipeline in
`packages/compliance`, as `AGENTS.md` requires.

| Directory                | Journey                                                            | Source   |
| ------------------------ | ------------------------------------------------------------------ | -------- |
| `call-first-lead/`       | `call-first-lead-reaches-chat-scoping.json`, `r15-*.json`          | invented |
| `call-first-unanswered/` | `r15-q05-race-call-first.json`, `r15-q05-race-customer-first.json` | invented |
