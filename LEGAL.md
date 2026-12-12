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
| FFmpeg (Electron 45.5.0) | [Source](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f/) · [LGPL 2.1](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f/COPYING.LGPLv2.1) · [Licensing notes](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f/LICENSE.md) · [Electron patches](https://github.com/electron/electron/tree/v45.5.0/patches/ffmpeg) · [Build options](https://github.com/electron/electron/blob/v45.5.0/build/args/release.gn) · [Codec settings](https://github.com/electron/electron/blob/v45.5.0/build/args/all.gn) |
| Zypak | [Source](https://github.com/refi64/zypak/tree/693a71c5ffa80ec9c9ce2ae03b1ccc493c698e53) · [License](https://github.com/refi64/zypak/blob/693a71c5ffa80ec9c9ce2ae03b1ccc493c698e53/LICENSE) |
| dbus-glib 0.114 | [Source](https://dbus.freedesktop.org/releases/dbus-glib/dbus-glib-0.114.tar.gz) · [AFL 2.1](https://gitlab.freedesktop.org/dbus/dbus-glib/-/raw/dbus-glib-0.114/LICENSES/AFL-2.1.txt) or [GPL 2.0 or later](https://gitlab.freedesktop.org/dbus/dbus-glib/-/raw/dbus-glib-0.114/LICENSES/GPL-2.0-or-later.txt) · [Exceptions](https://gitlab.freedesktop.org/dbus/dbus-glib/-/blob/dbus-glib-0.114/COPYING) |
| libappindicator 12.10.0 | [Source](https://launchpad.net/libappindicator/12.10/12.10.0/+download/libappindicator-12.10.0.tar.gz) · [LGPL 2.1](https://opensource.org/license/lgpl-2-1) · [LGPL 3.0](https://opensource.org/license/lgpl-3-0) · [Flatpak patches](https://github.com/flathub/shared-modules/tree/cb9ec602a1ece1c76d5a4f8aa1d87c4a6bf99c3e/libappindicator/patches) |
| libdbusmenu 16.04.0 | [Source](https://launchpad.net/libdbusmenu/16.04/16.04.0/+download/libdbusmenu-16.04.0.tar.gz) · [LGPL 2.1](https://opensource.org/license/lgpl-2-1) · [LGPL 3.0](https://opensource.org/license/lgpl-3-0) · [GPL 3.0](https://opensource.org/license/gpl-3-0) |
| libindicator 12.10.1 | [Source](https://launchpad.net/libindicator/12.10/12.10.1/+download/libindicator-12.10.1.tar.gz) · [GPL 3.0](https://opensource.org/license/gpl-3-0) · [Flatpak build and fixes](https://github.com/flathub/shared-modules/blob/cb9ec602a1ece1c76d5a4f8aa1d87c4a6bf99c3e/libappindicator/libappindicator-gtk3-12.10.json) |
| libsecret 0.21.7 | [Source](https://download.gnome.org/sources/libsecret/0.21/libsecret-0.21.7.tar.xz) · [LGPL 2.1](https://github.com/GNOME/libsecret/blob/0.21.7/COPYING) |
| libspeechd 0.12.1 | [Speech Dispatcher source](https://github.com/brailcom/speechd/releases/download/0.12.1/speech-dispatcher-0.12.1.tar.gz) · [LGPL 2.1](https://github.com/brailcom/speechd/blob/0.12.1/COPYING.LGPL) |

The [notice manifest](packaging/flatpak/notices/manifest.json) lists the remaining components, source pins and notice checksums.
The [Flatpak manifest](packaging/flatpak/release/io.github.specarchitect.specshell.yml) identifies the BaseApp bundled with the application and the Freedesktop Platform installed separately.
The [npm lockfile](package-lock.json) also lists development and test tools.

## Third-party rights and affiliation

specShell is an unofficial desktop client. It is not affiliated with, endorsed by, or sponsored by OpenAI.
OpenAI and ChatGPT are trademarks of OpenAI. The app opens the remote ChatGPT service, which remains subject to OpenAI's terms and policies.

Third-party components retain their own licenses. Other names, trademarks, logos and content belong to their respective owners.
