# Compressor: design

Status: approved
Date: 2026-12-30

## Why

Videos are often too large to send on WhatsApp, and the current fix is paying a
website to compress them. This app does the same job on your own Mac, for free.

## Goals

- Pick a video, get back one that fits WhatsApp, with no settings needed.
- Resize images too.
- Work from the Mac, and from a phone on the same Wi-Fi.
- Files never leave the home network.

## Not included

- Accounts, hosting, or use away from home.
- Trimming, cropping, filters or other editing.
- Sending to WhatsApp directly. You save the result and attach it yourself.

It has failed if the output is over the chosen size, will not play in WhatsApp,
or if an original file is ever changed.

## Approaches

1. **Node + ffmpeg on the Mac, used through the browser (chosen).** Fast and
   simple, and a phone can reach it. The Mac has to be on.
2. **Mac desktop app (Tauri + ffmpeg).** A Dock icon, but more work and no phone.
3. **Website that compresses inside the browser.** Works anywhere, but long or
   large videos are more likely to be slow or fail.

Go and Rust were considered in place of Node. ffmpeg does the heavy work in every
case, so they would not be noticeably faster. Node was chosen.

## What you see

    +--------------------------------------------------+
    |  Compressor                      [Use on phone]  |
    |                                                  |
    |      Drop videos or images here, or choose       |
    |                                                  |
    |  Video size   (o) WhatsApp, under 64 MB          |
    |               ( ) Custom [    ] MB               |
    |  Image size   Longest side [ 1600 ] px           |
    |                                                  |
    |  holiday.mov   412 MB -> 58 MB   720p   [Save]   |
    |  party.mp4     compressing  63%         [Cancel] |
    |  menu.heic     4.1 MB -> 0.4 MB         [Save]   |
    +--------------------------------------------------+

## Video

- Output is MP4 with H.264 video and AAC audio, for the widest compatibility.
- The WhatsApp setting aims for 60 MB, leaving room below 64 MB. WhatsApp's own
  help pages disagree (64 MB or 100 MB), so this uses the lower figure.
- The app works out the quality from the size and the video's length, then
  encodes in two passes with the software encoder on "medium".
- It picks 1080p, 720p or 480p to suit, and never enlarges a video.
- Short videos are not padded out to 60 MB. Quality has a ceiling.
- The finished size is checked. If it is over, it is encoded again, smaller.
- A video that already fits and is already H.264/AAC MP4 is left alone, and the
  app says so.
- If a video is so long that it would look bad, the app warns first and suggests
  a larger size, or sending it as a WhatsApp Document (up to 2 GB).
- iPhone HDR video is converted to normal colour so it does not look washed out.
  Use ffmpeg's `scale` filter with bt709 output. Checked against standard HLG
  levels, it keeps normal brightness correct and clips only highlights brighter
  than white. The Mac filter, `scale_vt`, came out too dark. Check the result on
  a real iPhone video.
- Videos are compressed one at a time, since ffmpeg already uses every core.

## Images

- Set the longest side in pixels. The shape is kept, and images are never enlarged.
- JPEG, PNG and WebP keep their format. HEIC becomes JPEG.
- Photos stay the right way up, and location data is removed.

## Phone access

"Use on phone" shows a QR code to scan. Its link contains a random key that
changes each time the app starts, and phones without the key are refused. Until
that button is pressed, the app only answers the Mac itself.

The connection is plain HTTP inside the home network, so this is for trusted
Wi-Fi only.

## Files

Each file is copied to a temporary folder to be worked on. Copies and results are
deleted after an hour, or when the app closes. Originals are never touched.

## How it is built

- Node 24 and TypeScript, with Fastify as the web server.
- ffmpeg and ffprobe for video, run as separate programs.
- sharp for images, with macOS's built-in `sips` reading HEIC.
- One plain HTML, CSS and JavaScript page, with no framework or build step.
- Uploads are written straight to disk, so large videos do not fill memory.
- Started with `npm start`, which opens the page.

Parts: server and routes, job queue, video planning (size to quality and
resolution), video encoding, image resizing, phone access, the page.

## Errors

Unreadable files, a full disk, a missing ffmpeg and a cancelled job each show a
plain message beside the file. One failure does not stop the others.

## Testing

- Unit tests for the video planning sums: short, long, small and huge inputs.
- Tests that run real ffmpeg on small generated clips and check size, format,
  sound, rotation and HDR conversion.
- Image tests for size, rotation, HEIC and removed location data.
- Phone access tests: refused without the key, allowed with it.
- A final check by hand with a real phone video sent through WhatsApp.

## Left to the builder

Exact quality thresholds, retry amounts, visual styling and wording.
