![Motio: video fatti con React, resi fotogramma per fotogramma in Chrome headless, Apache-2.0.](brand/motio-readme-banner.png)

# Motio

Video fatti con React. Motio rende un albero React fotogramma per fotogramma in un vero Chrome headless e lo codifica con FFmpeg. La sua API pubblica è compatibile con quella documentata di Remotion: un progetto esistente si porta cambiando gli import, oppure senza toccare niente grazie all'alias del bundler. Licenza Apache-2.0, gratuito per qualsiasi uso.

![L'apertura del teaser di Motio, fatto con Motio: il marchio, "Make videos with React. Open source.", poi il codice di un componente accanto al video che produce.](brand/motio-readme-loop.gif)

> Stato: pre-alpha, in sviluppo. La versione 0.1 è su npm; l'API può ancora cambiare fra le versioni 0.x.

[Read in English](README.md)

## Perché

- **Open source**: Apache-2.0, nessun costo per render o per postazione, anche per il render distribuito e per incorporare il Player.
- **Pixel di Chrome**: CSS e layout non vengono reimplementati; se in Chrome si vede bene, il render è uguale.
- **Determinismo verificato**: stesso progetto, stesse props e stesso fotogramma danno gli stessi pixel in qualsiasi ordine, controllato sugli hash dei fotogrammi decodificati.
- **Pensato per gli agent**: ogni comando ha l'output `--json`, errori con codici stabili, still, contact sheet, controlli di sfarfallio e di determinismo.

Il teaser completo, con la musica, fatto con Motio dal progetto [`promo/`](promo/):

https://github.com/user-attachments/assets/70a28c6e-986a-4945-8890-c1e9e84419c5

## Per iniziare

```bash
pnpm create motio my-video     # oppure: npm create motio@latest my-video
cd my-video
pnpm dev                       # anteprima nel browser
pnpm render                    # render in out/intro.mp4
```

### Modifiche non ancora rilasciate, da un clone

Per provare modifiche non ancora rilasciate, il repository crea lo stesso progetto con i pacchetti impacchettati dal clone (servono pnpm e Node 22.18 o successivo):

```bash
pnpm install
make try DIR=../my-video       # oppure TEMPLATE=blank, TEMPLATE=captions
cd ../my-video
pnpm dev
```

Dopo un pull, `make try-update DIR=../my-video` aggiorna i pacchetti del progetto. I dettagli sono in [Getting started](docs/guide/getting-started.md#unreleased-changes-from-a-clone).

`motio init` (lo stesso comando dentro la CLI) crea un progetto da uno degli starter di Motio: `basic`, `blank` o `captions`. La [guida](docs/guide/README.md), in inglese, parte da lì: struttura del progetto, fotogrammi e tempo, composizioni, sequenze, animazione, media (immagini animate, precaricamento per il Player), font e sfondi per il testo, attesa dei dati, render da CLI e da Node (funzioni sui file media, un solo browser per molti render), FFmpeg, test dei render in CI e migrazione da Remotion.

## Requisiti

- Node 22 o successivo, pnpm.
- FFmpeg 5.1 o successivo con libx264 nel `PATH` (lo controlla `motio doctor`).
- Il `chrome-headless-shell` a versione fissa viene scaricato al primo uso (`motio browser ensure`).

## FFmpeg a versione fissa

`@motiojs/ffmpeg` dà a ogni render la stessa build di FFmpeg 8.1.3, con tutti gli encoder che servono a Motio (H.264, H.265, AV1, VP8, VP9, ProRes, AAC, MP3, Opus), scaricata al primo uso e verificata con uno SHA-256 scritto nel pacchetto. Senza il pacchetto, Motio usa l'FFmpeg nel `PATH`, e `MOTIO_FFMPEG` gliene indica un altro.

I binari sono build di FFmpeg con licenza GPL (GPL-3.0 o successiva), pubblicate in [una release su GitHub](https://github.com/essedev/motio/releases/tag/ffmpeg-8.1.3-1) con i sorgenti esatti, gli script di build ([`tools/ffmpeg-build/`](tools/ffmpeg-build/)) e i testi delle licenze. Motio esegue FFmpeg come programma separato, quindi usarli non cambia la licenza di Motio, del tuo progetto o dei tuoi video. I dettagli sono nel [README del pacchetto](packages/ffmpeg/README.md) e in D-065.

## Documentazione

La documentazione è in inglese:

- [Guida](docs/guide/README.md): per chi fa video con Motio
- [Architettura](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Decisioni](docs/DECISIONS.md)
- [Convenzioni](docs/CONVENTIONS.md)

## Sviluppo

```bash
pnpm install
make check              # format, lint, build, build del sito, test
make test-integration   # Chrome e FFmpeg reali
```

Come si pubblica una release (un tag di versione, trusted publishing di npm): [CONTRIBUTING.md](CONTRIBUTING.md#releases).

## Sito

`website/` contiene la landing page e la documentazione (Astro e Starlight), non ancora pubblicate. La documentazione si costruisce da `docs/guide/` e dai README della CLI e dei pacchetti, senza copie. `make site` la avvia su http://localhost:4321, `make site-build` la costruisce e controlla ogni link. Il brand kit (logo, palette, caratteri, movimento) è in [`brand/`](brand/README.md). Il materiale promozionale (questo banner, la card Open Graph, i video teaser) è un progetto Motio, [`promo/`](promo/README.md), reso con `make promo`.

## Licenza

Apache-2.0, vedi [LICENSE](LICENSE) e [NOTICE](NOTICE). Remotion è un marchio del rispettivo proprietario; Motio è un progetto indipendente, non affiliato a Remotion né approvato da Remotion.
