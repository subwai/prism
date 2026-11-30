---
'prism': patch
---

Walking the library no longer asks the catalog about each folder it skips, which could take thousands of calls a second away from the window's own reads of the catalog while a full read or the whole-library filmstrip ran.
