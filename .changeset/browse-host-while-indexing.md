---
'prism': patch
---

A library on a Prism Host can be browsed while the host is still reading it for the first time. Before, the app kept restoring an old copy of the host's catalog until the host was done. Thumbnails from a host no longer stay blank after scrolling: a thumbnail being made as you scrolled on was given up on and never asked for again.
