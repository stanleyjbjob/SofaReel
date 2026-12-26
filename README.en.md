<img src="docs/icon.png" width="96" alt="">

# SofaReel

**English** | [繁體中文](README.md)

Pick a video on your Windows PC, load subtitles, and watch it on your TV through Chromecast or Google TV.

![SofaReel screenshot](docs/screenshot.en.png)

## Features

- **Cast to TV**: works with Google Cast devices, and keeps playing after you close the window
- **Subtitles**: SRT, VTT, ASS/SSA and text tracks embedded in MKV, with automatic detection of UTF-8, Big5, GB18030, EUC-KR and Shift_JIS
- **Subtitle downloads**: search OpenSubtitles, or fetch the best match automatically when a video has none
- **Posters and details**: matched from the file name through TMDB, and shown on the TV when casting
- **Audio languages**: switch tracks at any time; choices are remembered, and you can set preferred languages
- **Dual subtitles**: show two tracks at once, each with its own timing offset
- **Plays almost anything**: compatible files are sent as is, MKV is remuxed without quality loss, and the rest is transcoded on the fly with full seeking (NVIDIA, Intel and AMD encoders are used when available)
- **Favorite folders**: star the folders you use most and open them in one click
- **History**: resume where you left off, and delete single entries or everything; stored only on your PC
- **English and Traditional Chinese**: follows your system language, or choose one in Settings
- **Locked folders and kids mode**: protect chosen folders with a PIN, or show kids only the folders you pick
- **One-click updates**: downloads are checked against a SHA-256 hash before installing

## Install

1. Download and run `SofaReel-Setup.exe` from [Releases](https://github.com/stanleyjbjob/SofaReel/releases/latest).
2. If Windows SmartScreen appears, choose "More info", then "Run anyway". The installer is not code-signed yet.

Requires 64-bit Windows 10 or later and Chrome or Edge. The PC and the TV must be on the same local network.

## Subtitle downloads and movie details

Both use external services and need your own free API key, entered in Settings: [OpenSubtitles.com](https://www.opensubtitles.com/en/consumers) for subtitles and [TMDB](https://www.themoviedb.org/settings/api) for posters and details. Everything else works without them.

## Known limitations

- Image-based subtitles (PGS, VobSub) are not supported
- HDR videos look washed out when they have to be transcoded

## Privacy and security

- Videos stay on your local network. Nothing is uploaded and there is no telemetry.
- The app contacts Google (for the Cast component) and GitHub (for update checks, which can be turned off). Only after you enter an API key does it contact OpenSubtitles (sends titles and a file hash) and TMDB (sends titles).
- Locked folders and kids mode only apply inside SofaReel. They are not encryption: File Explorer and other players can still open the files. If you forget the PIN, quit SofaReel and delete `%LOCALAPPDATA%\SofaReel\lock.json`.
- API keys are stored only on your PC, unencrypted, in `%LOCALAPPDATA%\SofaReel\settings.json`.
- The file browser only accepts connections from the PC itself. Devices on the network can only read the video and subtitles being cast, through random URLs.

## Development

```bash
node server.js   # Node 18.15+, with ffmpeg and ffprobe on PATH
npm test
```

To build the installer on Linux: `apt install nsis gcc-mingw-w64-x86-64 unzip`, then `npm ci && npm run build`. The output is in `build/`.

To release: bump `version` in `package.json`, add a matching section to `CHANGELOG.md` (Chinese first, then `### English`), push to `main`, then run the Build workflow with "Publish a release" checked, or push a `vX.Y.Z` tag.

## Translating

1. Copy `public/lang/en.js` to a new file such as `public/lang/ja.js` and translate the values. Keep the keys and the `{placeholders}`.
2. Register the language in `public/i18n.js` (`DICT`, `NAMES` and `resolve`), `public/index.html`, `STATIC` in `server.js`, and `installer/build.mjs`.
3. Run `npm test`. It reports missing or leftover strings.

The tray menu (`installer/launcher.c`) and the installer (`installer/setup.nsi`) have their own strings and fall back to English.

## License

[MIT](LICENSE). The installer also bundles FFmpeg (GPL v3), Node.js and hls.js; see [installer/licenses/README.txt](installer/licenses/README.txt).

This product uses the TMDB API but is not endorsed or certified by TMDB.

Chromecast, Google Cast and Google TV are trademarks of Google LLC. This project is not affiliated with Google.
