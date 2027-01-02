# 7-Zip 26.06

Ruru Chess carries its own 7-Zip. It opens the `.zip` and `.7z` files of the user and unpacks what Ruru downloads.
These are the official files of <https://www.7-zip.org/>, Copyright (C) Igor Pavlov, unchanged, from
<https://github.com/ip7z/7zip/releases/tag/26.06>. The source code is on the same page (`7z2606-src.7z`).
Licence: the `License.txt` next to each file (GNU LGPL, some parts BSD, on Linux and macOS also the unRAR restriction).

| File | From | SHA-256 |
| --- | --- | --- |
| `win-x64/7za.exe` | `7z2606-extra.7z` | `dd3757f31c97e33776f2590317d4fb12f2da075db3dbb1e3f94d0f2a01d84ffa` |
| `linux-x64/7zzs` | `7z2606-linux-x64.tar.xz` | `0b58a64e71ebdf53751cd954cad1cc552c6a11ef51336bee6acafbdc54c28c1f` |
| `linux-arm64/7zzs` | `7z2606-linux-arm64.tar.xz` | `265e45b5847392c0cd97a84acb6b3f9933c3e43d698fb5a2979f5e9a80c05758` |
| `mac-arm64/7zz` | `7z2606-mac.tar.xz` | `56cf8eb2fdc6f9c0ac5d7a3cd238505814ac8ed6b88a7c64a7e3256036252c60` |
| `mac-x64/7zz` | `7z2606-mac-x64.tar.xz` | `d54aa0864244abeef158772fbde3dd9bac2b93a54c564a76c4334c5a8bcaf35a` |

To bring a newer one, take the same five files from a release that is some weeks old (Windows 11 may refuse a program
that nobody knows yet), compare the archives with the digests that GitHub shows, and write the version and the new sums
here and in `licenses/NOTICES.txt`. `tests/sevenZip.test.ts` compares the files with this table.
