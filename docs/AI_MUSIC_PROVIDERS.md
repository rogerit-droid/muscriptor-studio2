# AuraSonic AI music providers

## ACE-Step 1.5 (primary)

- The Preview deployment uses the hosted ACE-Step API configured by `ACESTEP_API_URL`.
- The adapter supports the Native REST `/release_task` + `/query_result` API and the hosted REST `/v1/music/generate` + `/v1/jobs/{job_id}` API.
- ACE-Step's upstream service owns the generation queue. The Vercel function submits one task, polls its status, and downloads the returned audio.
- Instrumental requests explicitly send `[Instrumental]`; vocal-song requests send the user's lyrics and selected vocal language. Gender is a prompt hint, not a guaranteed voice identity control.
- No browser speech synthesis, Edge-TTS, or formant fallback is accepted as a completed sung song.
- If the provider is unavailable, the API returns an error and refunds the deducted application tokens.

### Preview-only environment

```dotenv
ACESTEP_API_URL=https://ace-music-ace-step-v1-5.hf.space
ACESTEP_MODEL=acestep-v15-turbo
```

These variables must remain scoped to the Preview branch. Do not copy them to Production until the end-to-end tests pass.

## Free-tier and queue limitations

- The upstream hosted Space controls its own GPU quota, queue, sleep/wake behavior, and availability. AuraSonic cannot promise unlimited free inference or a fixed wait time.
- AuraSonic enforces an initial quota of 2 successful generation reservations per user per UTC day through Firestore collection `aurasonic_music_daily_quota`. Configure `AURASONIC_FREE_DAILY_GENERATIONS` per environment to change the limit.
- Generation requests use the provider queue and currently poll the provider within the Vercel request. This is a Preview implementation; if queue wait exceeds the function execution window, move to a durable asynchronous job/status flow before broad production release.
- Successful generation does not deduct application tokens. Failed provider calls release the Firestore quota reservation; a timeout may still mean the upstream job is running, so do not retry repeatedly until its status is checked.

## YuE (secondary evaluation)

- Evaluate YuE as a separate provider adapter only after ACE-Step has passed vocal quality, language, failure, and queue tests.
- The current YuE2 upstream project documents a BF16-capable NVIDIA GPU with approximately 24 GB VRAM as the supported starting point. That makes direct execution inside Vercel Functions unsuitable; use a separate GPU service if it is adopted.
- Keep YuE disabled by default until a free/low-cost hosted endpoint, license/model terms, concurrency limits, and output quality are verified.
- Official project: https://github.com/multimodal-art-projection/YuE

## Acceptance tests

1. Instrumental request returns real audio and no lyrics/vocal metadata.
2. Vocal request with Vietnamese lyrics returns audio from ACE-Step and preserves lyrics/language metadata.
3. No provider configured or provider failure returns a clear error; it must never return the local synthetic voice.
4. Failed provider jobs refund application tokens.
5. The same test suite must run on Preview before any Production environment changes.
