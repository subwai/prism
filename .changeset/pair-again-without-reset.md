---
'prism': patch
---

A computer that forgot a Prism Host can pair with it again using a new code, without resetting the host's ownership, and keeps the role it had. The host panel now says when a host no longer accepts this computer, rather than calling it offline, and offers Pair again. Prism Host keeps its files in `Prism Host`, or `Prism Host (dev)` for `dev:host-tray`, which fixes Chromium's "Access is denied" cache errors on Windows.
