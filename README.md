![Motio: make videos with React. Rendered frame by frame in headless Chrome, Apache-2.0.](brand/motio-readme-banner.png)

# Motio

Make videos with React. Motio renders a React tree frame by frame in a real headless Chrome and encodes it with FFmpeg. Its public API is compatible with Remotion's documented API, so existing projects can move over by changing imports, or with no change through the bundler alias. Apache-2.0, free for any use.

Motio's teaser, made with Motio itself from the [`promo/`](promo/) project (turn the sound on for the music):

https://github.com/user-attachments/assets/70a28c6e-986a-4945-8890-c1e9e84419c5

> Status: pre-alpha, under active development. Version 0.1 is on npm; the API can still change between 0.x versions.

[Leggi in italiano](README.it.md)

## Why

- **Open source**: Apache-2.0, no per-render or per-seat fees, including distributed rendering and embedding the Player.
- **Chrome pixels**: no reimplementation of CSS or layout; if it looks right in Chrome, it renders right.
- **Deterministic by test**: the same project, props and frame give the same pixels in any order, checked on decoded frame hashes.
- **Agent-first**: every command has `--json` output, errors with stable codes, stills, contact sheets, and checks for flicker, determinism and text that is cut off. `motio agents` writes the notes a coding agent needs into a project.

## Getting started

```bash
pnpm create motio my-video     # or: npm create motio@latest my-video
cd my-video
pnpm dev                       # preview in the browser
pnpm render                    # render out/intro.mp4
```

### Unreleased changes from a clone

To try changes that are not released yet, the repository creates the same project with the packages packed from the clone (pnpm, Node 22.18 or later):

```bash
pnpm install
make try DIR=../my-video       # or TEMPLATE=blank, TEMPLATE=captions
cd ../my-video
pnpm dev
```

`make try-update DIR=../my-video` refreshes the project's packages after a pull. Details in [Getting started](docs/guide/getting-started.md#unreleased-changes-from-a-clone).

`motio init` (the same command inside the CLI) creates a project from one of Motio's starters: `basic`, `blank` or `captions`. The [guide](docs/guide/README.md) starts from there: project structure, frames and time, compositions, sequences, animation, media (animated images, preloading for the Player), fonts and text backgrounds, readiness, rendering from the CLI and from Node (media functions, one browser for many renders), FFmpeg, testing renders in CI, and coming from Remotion.

## Requirements

- Node 22.12 or later, pnpm.
- FFmpeg 5.1 or later with libx264 on `PATH` (`motio doctor` checks it).
- The pinned `chrome-headless-shell` is downloaded on first use (`motio browser ensure`).

## Pinned FFmpeg

`@motiojs/ffmpeg` gives every render the same FFmpeg 8.1.4 build, with every encoder Motio uses (H.264, H.265, AV1, VP8, VP9, ProRes, AAC, MP3, Opus), downloaded on first use and checked against a SHA-256 committed in the package. Without it, Motio uses the FFmpeg on `PATH`, and `MOTIO_FFMPEG` points it at another one.

The binaries are GPL-licensed FFmpeg builds (GPL-3.0-or-later), published in [a GitHub release](https://github.com/essedev/motio/releases/tag/ffmpeg-8.1.4-1) with their exact sources, the build scripts ([`tools/ffmpeg-build/`](tools/ffmpeg-build/)) and the licence texts. Motio runs FFmpeg as a separate program, so using them does not change the licence of Motio, of your project or of your videos. Details in [the package README](packages/ffmpeg/README.md) and D-065.

## Documentation

Online at [motio.esse.dev](https://motio.esse.dev). In the repository:

- [Guide](docs/guide/README.md): for people making videos with Motio
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Decisions](docs/DECISIONS.md)
- [Conventions](docs/CONVENTIONS.md)

## Development

```bash
pnpm install
make check              # format, lint, build, site build, tests
make test-integration   # real Chrome and FFmpeg
```

How releases are published (a version tag, npm trusted publishing): [CONTRIBUTING.md](CONTRIBUTING.md#releases).

## Website

`website/` holds the landing page and the docs (Astro and Starlight) of [motio.esse.dev](https://motio.esse.dev). The docs are built from `docs/guide/` and from the CLI and package READMEs, with no copies. `make site` starts it on http://localhost:4321, `make site-build` builds it and checks every link. The brand kit (logo, palette, type, motion) is in [`brand/`](brand/README.md). The promotional material (this banner, the Open Graph card, the teaser videos) is a Motio project, [`promo/`](promo/README.md), rendered with `make promo`.

## Licence

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Remotion is a trademark of its owner; Motio is an independent project, not affiliated with or endorsed by Remotion.
