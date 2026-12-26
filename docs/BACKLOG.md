# Backlog

Open work that is not in the roadmap, by area and in no order. A milestone picks its items from here.

## Publishing

- **`@motiojs/google-fonts` is 39 MB unpacked** (2.2 MB packed, 7,411 files): one module per family, each with its JavaScript, declarations and two source maps. Dropping the maps of the generated modules would halve the files; measure an install before deciding.
- **Trademark review with a lawyer before promoting the project**: the product name (D-081). The GPL setup of the FFmpeg release was reviewed in D-093.

## Compatibility

- **`motionBlur` on transitions.** The `motionBlur` prop of `<TransitionSeries.Transition>` is accepted with a warning and has no effect. Add it when a real project needs it (D-066).
