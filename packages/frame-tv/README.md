# @prism/frame-tv

Shows a picture on a Samsung Frame TV in art mode, over the home network: it finds the TVs, asks a
TV once for permission, and then sends, shows and deletes pictures on it. It knows nothing of
Prism's libraries, so whatever chooses the photos, now the desktop app, can use it. It runs in Node,
never in the window.

## Best effort

Samsung documents none of this. What the TV expects was learned from the community's
[samsungframetv](https://github.com/NickWaterton/samsung-tv-ws-api) and
[samsungtvws](https://github.com/xchwarze/samsung-tv-ws-api) projects, and a TV update can break it.
The code here is our own, written from how the TV behaves, and copies none of theirs. The tests talk
to a fake TV, so a change to the messages needs a try on a real one.

- **2021 and later Frames** are what it is written for.
- **2017 and 2018 Frames** take pictures another way, which is left out.

## How it talks to a TV

1. **Finding:** a multicast question on the network (SSDP, which TVs and media players answer), and
   then each device that answered is asked over HTTP on port 8001 whether it is a Frame.
2. **Permission:** connecting to the TV's remote-control channel without a token makes the TV ask
   its owner to allow Prism. Allowing it gives a token, which every later connection sends.
3. **Pictures:** requests go over a WebSocket to the TV's art app, on port 8002. The picture itself
   goes over a second connection, to a port the TV names in its answer.

The connections are encrypted, but the TV signs its own certificate, so nothing proves that it is
the TV. That is no worse than the TV's own apps, and all it gets is a picture and its own token.

## Organization

`src/` holds one file for each step above, and one for the errors they share. `src/index.ts` is the
package's entry. `src/__tests__/` has the fake TV the tests talk to.

## Rules

- **Every wait has a time limit.** A TV that is asleep, or an older one that doesn't know a request,
  often answers nothing at all.
- **Errors say what a person can do,** with a `kind` for code to act on.
- **Never take over the TV.** Callers check that it shows art before they show a picture, so a
  picture never replaces what someone is watching.
