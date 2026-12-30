<p align="center">
  <img src="docs/images/banner.png" alt="Compressor. Big videos in. WhatsApp-sized videos out.">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-1f1a3d?style=flat-square&logo=apple&logoColor=ffc62e" alt="Runs on macOS">
  <img src="https://img.shields.io/badge/Node-24%2B-1f1a3d?style=flat-square&logo=nodedotjs&logoColor=ffc62e" alt="Needs Node 24 or newer">
  <img src="https://img.shields.io/badge/ffmpeg-1f1a3d?style=flat-square&logo=ffmpeg&logoColor=ffc62e" alt="Uses ffmpeg">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f1a3d?style=flat-square" alt="MIT license"></a>
</p>

WhatsApp won't send a large video, and the websites that shrink one often charge for it. Compressor does the job on your own Mac, for free. Drop a video in, and get back one that fits.

<p align="center">
  <img src="docs/images/app.png" width="640" alt="The Compressor page. A 134 MB video is now 47 MB, a photo went from 7.1 MB to 750 KB, and a 30-minute video is waiting for a decision.">
</p>

## Get started

You need a Mac, [Node 24 or newer](https://nodejs.org) and [ffmpeg](https://ffmpeg.org).

```sh
brew install ffmpeg
git clone https://github.com/david-mogbeyi/compressor.git
cd compressor
npm install
npm start
```

Your browser opens with the page ready. Press <kbd>Ctrl</kbd>+<kbd>C</kbd> in the terminal when you're done.

## What it does

- **Fits videos under 64 MB**, or any size you type in. If the first result is too big, it tries again.
- **Shrinks images** to the width or height you want. iPhone HEIC photos come out as JPEG.
- **Works from your phone** on the same Wi-Fi.
- **Handles phone video properly.** Sideways clips come out upright, and HDR is converted to normal colour.
- **Warns you first** when a video is too long to look good at the size you chose.
- **Removes location data** from everything it converts.
- **Never changes your originals.** Working copies are deleted after an hour, or when you stop the app.

## Use it from your phone

<img src="docs/images/phone.png" width="240" align="right" alt="Compressor on a phone screen">

1. Click **Use on phone** on your Mac.
2. Scan the code with your phone's camera.
3. Choose a video, wait for it to finish, and tap **Save**.

Your Mac does the work, so your phone stays cool.

Phone access is off until you ask for it. The link holds a random key that changes each time you start the app, and phones without it are turned away. The connection isn't encrypted, so only use it on Wi-Fi you trust.

<br clear="right">

## What quality to expect

Longer videos have to share the same 64 MB, so the picture gets smaller as they get longer. For a typical 1080p video at 30 frames a second:

| Length | Result |
|---|---|
| Up to 2½ minutes | 1080p |
| Up to 6 minutes | 720p |
| Up to 17 minutes | 480p |
| Up to 47 minutes | 480p and blurry, so it asks you first |
| Longer | Needs a larger size |

For long videos, attaching the original in WhatsApp as a **Document** allows up to 2 GB.

> [!NOTE]
> WhatsApp's help pages give both 64 MB and 100 MB as the video limit. Compressor uses 64 MB because it's the safer of the two.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/stack-dark.png">
    <img src="docs/images/stack.png" alt="Stack diagram. On your Mac, the browser talks to a Fastify server running on Node 24 and TypeScript. A phone on the same Wi-Fi can connect with a key. A job queue sends videos to ffmpeg and images to sharp, with macOS sips reading HEIC photos. Files are kept in a temporary folder for an hour.">
  </picture>
</p>

Every file goes through the same few steps:

```mermaid
flowchart TD
    A[Your file] --> B{Video or image?}
    B -->|Video| C[Read length<br>and format]
    C --> D[Choose resolution<br>and quality]
    D --> E[ffmpeg<br>two passes]
    E --> F{Under<br>the limit?}
    F -->|No| E
    F -->|Yes| G[Save]
    B -->|Image| H[sharp<br>resizes it]
    H --> G
```

The first ffmpeg pass studies the video, and the second spends the available space where it matters most. That is how the result lands close to the limit without going over.

Node only runs the page and the queue. ffmpeg does the heavy lifting as a separate program, using all your processor cores.

<details>
<summary><b>Where things live</b></summary>

| File | Job |
|---|---|
| [`src/plan.ts`](src/plan.ts) | Turns a video's length and a size limit into resolution and quality |
| [`src/video.ts`](src/video.ts) | Runs ffmpeg and checks the result |
| [`src/image.ts`](src/image.ts) | Resizes images |
| [`src/jobs.ts`](src/jobs.ts) | Queue, progress, cancelling and clean-up |
| [`src/phone.ts`](src/phone.ts) | Phone access and its key |
| [`src/server.ts`](src/server.ts) | Local web server |
| [`public/`](public) | The page, in plain HTML, CSS and JavaScript |

The [design](docs/superpowers/specs/2026-12-30-compressor-design.md) explains the choices behind it.

</details>

## Development

```sh
npm test           # runs real ffmpeg on small generated clips
npm run typecheck
```

Set `PORT` to use a port other than 4747, and run `npm start -- --no-open` to start without opening a browser.

## License

[MIT](LICENSE)
