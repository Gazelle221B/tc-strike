# ECHO PIER · Credits

An original browser game and free technical demo by [Gazelle221B](https://github.com/Gazelle221B/tc-strike). The repository retains the original `tc-strike` name.

## Audio

**Built with [Fish Audio](https://fish.audio)**. The military radio and match commentator are synthetic voices created for this game. **[ACE Music](https://acemusic.ai)** provided the model used to generate the showmatch score. The game ships finished recordings. It does not distribute or run the generation models.

| Recording | Origin | In the game |
| --- | --- | --- |
| [Undertow](public/media/undertow.mp3) | [OpenAI Sound](https://deploymentsafety.openai.com/sound) | Optional lobby score |
| [Breakwater](public/media/breakwater.mp3) | [ACE Music](https://acemusic.ai) v1 Flash, generated locally on Linux | Showmatch score |
| [English](public/media/radio-en.mp3) and [Japanese](public/media/radio-ja.mp3) radio | Fish Audio Drama 3, generated locally on Linux | 11 calls per language, including match point and last player standing |
| [Arena commentary](public/media/caster.mp3) | Fish Audio Drama 3, generated locally on Linux | 11 English calls, selected from match events and team state |
| [Report](public/media/report.wav), [Latch](public/media/latch.wav), [Breach](public/media/breach.wav) | OpenAI Sound | Gunfire, mechanisms and collapsing shutters |
| [Tag](public/media/tag.wav), [Crystal](public/media/crystal.wav), [Surge](public/media/surge.wav), [Victory](public/media/victory.wav) | OpenAI Sound | Hit confirmation, headshots, streaks and wins |

The [Web Audio mixer](src/audio/sfx.ts) combines recordings with synthesized transients, spatial attenuation, filtering and priority-based mixing. The [Sound stage](https://gazelle221b.github.io/tc-strike/#sound) plays the same twelve recordings and measures audio locally. The mix does not use microphone input.

Model terms are available in the [Fish Audio Community License](https://huggingface.co/fishaudio/drama-3/blob/main/LICENSE) and the [ACE Music v1 Flash Community License](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE).

## Art and rendering

- The [lobby illustration](public/media/strike.webp) was AI-generated for ECHO PIER with OpenAI Image. The [harbor illustration](public/media/port.webp) was AI-generated with [MiniMax-H3-Image](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE). The [link preview](public/media/echo-pier.jpg) is a screenshot of the lobby.
- The port, operators, equipment, lighting, animated sky, markings and effects are rendered from [in-project geometry, textures and shaders](src/render). The in-game camera runs in the browser.
- [evroon / bevy-volumetric-clouds](https://github.com/evroon/bevy-volumetric-clouds) was a reference for cloud lighting. ECHO PIER uses its own worker-based sky bake and Three.js renderer.

## Technology and design references

- [Tik-Choco](https://github.com/tik-choco) and [Tik-Choco Lab](https://github.com/tik-choco-lab) · MistLib, shared signaling conventions and the tc-space visual system.
- [Metaverse GDM](https://github.com/metaverse-gdm) · community technology showcase reference.
- [KAMUI – Ashes of the Gods](https://github.com/Gazelle221B/kamui-ashes-of-the-gods), [PARADOX RALLY 88](https://github.com/Gazelle221B/paradox-rally-88), [YOIBI](https://github.com/Gazelle221B/yoibi) and [Spectrogram Audio Lab](https://github.com/Gazelle221B/spectrogram-audio-lab) · project references for in-browser simulation, performance measurement, networking and sound visualization.
- [sakurai-skill](https://github.com/kociden/sakurai-skill) and [Awesome Gamedev Agent Skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills) · game design and production references.
- [Three.js](https://threejs.org/), [Preact](https://preactjs.com/), [Lucide](https://lucide.dev/), [Vite](https://vite.dev/), [Rust](https://www.rust-lang.org/), [wasm-bindgen](https://wasm-bindgen.github.io/wasm-bindgen/), [Tauri](https://tauri.app/) and [Playwright](https://playwright.dev/) · runtime, build and verification tools. Exact dependencies are recorded in [pnpm-lock.yaml](pnpm-lock.yaml) and [Cargo.lock](Cargo.lock).
