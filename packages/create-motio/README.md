# create-motio

Creates a new [Motio](https://github.com/essedev/motio#readme) project: React components rendered to video.

```bash
pnpm create motio my-video
npm create motio@latest my-video
yarn create motio my-video
bun create motio my-video
```

It runs `motio init` with the same arguments, so every flag of `motio init` works here: `--template basic|blank|captions`, `--pm pnpm|npm|yarn|bun`, `--no-install`, `--yes`, `--force`, `--name`, `--json`. On a terminal it asks for what the flags leave out. The [getting started guide](https://motio.esse.dev/guide/getting-started/) walks through the generated project.
