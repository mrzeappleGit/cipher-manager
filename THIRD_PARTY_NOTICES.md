# Third-party components

The MIT license in this repository applies to the project's own code. Dependencies retain their own licenses and notices; consult `package-lock.json`, `src-tauri/Cargo.lock` and each dependency's distributed license.

The Windows application uses Tauri, React, TypeScript, Vite, Tailwind CSS, Lucide, xterm.js and Rust crates listed in the manifests. Microsoft WebView2 is a separate runtime covered by Microsoft's terms.

Agent CLIs, FFmpeg, Ollama models, WhisperX, LanguageTool/Scribe servers, Porcupine engine/keyword files, Docker, SSH and Tailscale are optional external installations. They are not bundled in this beta. Check their respective licenses and service terms before redistributing them or their models.

The schedule tool ships an original neutral SVG placeholder. Custom artwork stays in the user's browser storage; users are responsible for their own uploaded artwork. Previously embedded personal character artwork is excluded from the public distribution.

The app bundles four font files under `src/assets/fonts`: Geist (from `@fontsource-variable/geist`) and JetBrains Mono (from Google Fonts). Both are under the SIL Open Font License, included there as `OFL.txt`.

CipherMonitor bundles the CipherMeter provider engine and native controls under `src-tauri/vendor/cipher-monitor`. Its Share Tech Mono font includes the SIL Open Font License in `public/fonts/ShareTechMono-OFL.txt` within that directory. Additional Rust dependencies are listed in the vendored manifest and the shared Cargo lockfile.

## CipherMeter's sources

The provider readers in `src-tauri/vendor/cipher-monitor/src-tauri/src` follow the record formats, replay rules and requests of three projects. The comments name the files. All three are under the MIT license:

- [PokeTokenBar](https://github.com/chattymin/PokeTokenBar), Copyright (c) 2026 chattymin
- [claude-usage-tray](https://github.com/ksmaster03/claude-usage-tray), Copyright (c) 2026 ksmaster03
- [ai-token-monitor](https://github.com/soulduse/ai-token-monitor), by soulduse

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
