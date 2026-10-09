# Synthetic V1 media fixtures

These headers exercise storage, job binding and authorized visibility, without customer data.
They contain no playable video frames or speech and do not prove playback.

| File                           | Content                                                                                         | Source                                                                                               | Licence                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------- |
| `synthetic-customer-video.mp4` | Synthetic 24-byte MP4 ftyp box for storage, binding and authorization tests; no playable frames | Generated with Python struct.pack: `>I4s4sI4s4s`, 24, ftyp, isom, 0, isom, mp42; no source recording | CC0 1.0, public domain dedication |
| `synthetic-voice-note.ogg`     | Synthetic Ogg header for the unsupported voice-note fallback; no speech                         | Generated as OggS followed by 24 zero bytes; no source recording                                     | CC0 1.0, public domain dedication |
