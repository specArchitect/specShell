# Legal information

## Copyright and licensing

Copyright (c) 2026 [alter.daemon (specArchitect)](https://github.com/alterdaemon)

The [Apache License 2.0](LICENSE) covers alter.daemon's source contributions from v1.1.0 onward.

The original specShell logo and application icons are reserved separately from the source license.
See [Branding and artwork](BRANDING.md) for use of the name, logo and icons.

## Third-party sources and notices

In the Flatpak, open `/app/share/licenses/io.github.specarchitect.specshell/` to read the included notices offline.
The `electron/LICENSES.chromium.html` collection includes Chromium, Node.js and their dependencies.

| Component | Pinned source and notices |
| --- | --- |
| Original wrapper v1.0.0 | [Source](https://github.com/specArchitect/specShell/tree/cd9ba51f22f4d9d5d7f38523c81674e6e1a416ee) · [MIT notice](NOTICE) |
| Electron 45.5.0 | [Source](https://github.com/electron/electron/tree/v45.5.0) · [MIT license](https://github.com/electron/electron/blob/v45.5.0/LICENSE) · [Linux archive with runtime notices](https://github.com/electron/electron/releases/download/v45.5.0/electron-v45.5.0-linux-x64.zip) |
| Zypak | [Source](https://github.com/refi64/zypak/tree/693a71c5ffa80ec9c9ce2ae03b1ccc493c698e53) · [License](https://github.com/refi64/zypak/blob/693a71c5ffa80ec9c9ce2ae03b1ccc493c698e53/LICENSE) |

The [notice manifest](packaging/flatpak/notices/manifest.json) lists the remaining components, source pins and notice checksums.
The [Flatpak manifest](packaging/flatpak/release/io.github.specarchitect.specshell.yml) identifies the BaseApp bundled with the application and the Freedesktop Platform installed separately.
The [npm lockfile](package-lock.json) also lists development and test tools.

## Third-party rights and affiliation

specShell is an unofficial desktop client. It is not affiliated with, endorsed by, or sponsored by OpenAI.
OpenAI and ChatGPT are trademarks of OpenAI. The app opens the remote ChatGPT service, which remains subject to OpenAI's terms and policies.

Third-party components retain their own licenses. Other names, trademarks, logos and content belong to their respective owners.
