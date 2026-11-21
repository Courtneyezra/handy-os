# E2E media

- `synthetic-pattern.mp4`: a two-second test pattern (ffmpeg's `testsrc2`) with a 440 Hz tone, made
  for this lane with `ffmpeg -f lavfi -i testsrc2=size=320x180:rate=15 -f lavfi -i
sine=frequency=440:sample_rate=22050 -t 2`. Drawn by software: no person, place or customer in it.
  The handyman journey's job carries it as the customer's video, so the speaker on a video is proved
  on the offer and the job page.
- `synthetic-pattern.poster.jpg`, `synthetic-pattern.playback.mp4`: that pattern's still image and
  its copy for phones, made once by the worker's decoder (`ffmpegVideoPreparer` in
  `apps/worker/src/video-prep.ts`) so the fixture server, which hosts neither the worker nor ffmpeg,
  can give every fixture video the variants the queued job would. Remake them if the pattern changes.
